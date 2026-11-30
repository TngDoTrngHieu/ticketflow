import type { Pool } from 'pg';

export type BookingNotice = { schemaVersion: 1; bookingId: string; eventId: string };
export type OutboxNotice = {
  id: string;
  payload: Omit<BookingNotice, 'schemaVersion'>;
  attempts: number;
  leaseToken: string;
};

export const claimOutbox = `WITH candidate AS (
    SELECT id FROM outbox_events
    WHERE event_type = 'booking.confirmed.v1' AND published_at IS NULL
      AND available_at <= statement_timestamp() AND (lease_until IS NULL OR lease_until <= statement_timestamp())
    ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE outbox_events event SET lease_token = gen_random_uuid(), lease_until = clock_timestamp() + INTERVAL '30 seconds',
    attempts = attempts + 1 FROM candidate WHERE event.id = candidate.id
  RETURNING event.id, event.payload, event.attempts, event.lease_token AS "leaseToken"`;

export class InvalidBookingNotice extends Error {}

export async function recordNotification(pool: Pool, id: string, event: BookingNotice) {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const dedup = await client.query(`INSERT INTO processed_messages (consumer_name, message_id)
      VALUES ('notifications.v1', $1) ON CONFLICT DO NOTHING`, [id]);
    let created = false;
    let delay: number | undefined;
    if (dedup.rowCount) {
      const inserted = await client.query<{ seconds: number | null }>(`INSERT INTO notifications (user_id, event_id, booking_id, kind)
        SELECT hold.user_id, booking.event_id, booking.id, 'BOOKING_CONFIRMED'
        FROM bookings booking JOIN reservations hold ON hold.id = booking.reservation_id
        WHERE booking.id = $1 AND booking.event_id = $2
        ON CONFLICT (user_id, booking_id, kind) DO NOTHING
        RETURNING (SELECT EXTRACT(EPOCH FROM clock_timestamp() - occurred_at)::float
          FROM outbox_events WHERE id = $3) AS seconds`, [event.bookingId, event.eventId, id]);
      created = Boolean(inserted.rowCount);
      delay = inserted.rows[0]?.seconds ?? undefined;
      if (!created) {
        const existing = await client.query('SELECT id FROM notifications WHERE booking_id = $1 AND event_id = $2',
          [event.bookingId, event.eventId]);
        if (!existing.rowCount) throw new InvalidBookingNotice('Booking does not match a notification');
      }
    }
    await client.query('COMMIT');
    return { created, delay };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
