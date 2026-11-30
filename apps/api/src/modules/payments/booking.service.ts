import { Injectable } from '@nestjs/common';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { DatabaseService } from '../database/database.service';

type Cursor = { id: string; createdAt: string };
type Booking = Cursor & {
  eventId: string;
  reservationId: string;
  tickets: Array<{ id: string; seatId: string; code: string }>;
};

const owned = `SELECT booking.id, booking.event_id AS "eventId", booking.reservation_id AS "reservationId",
    to_char(booking.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
    (SELECT jsonb_agg(jsonb_build_object('id', ticket.id, 'seatId', ticket.seat_id, 'code', ticket.code)
      ORDER BY ticket.seat_id) FROM tickets ticket WHERE ticket.booking_id = booking.id) AS tickets
    FROM bookings booking JOIN reservations hold ON hold.id = booking.reservation_id
    WHERE hold.user_id = $1`;

@Injectable()
export class BookingService {
  constructor(private readonly database: DatabaseService) {}

  async get(userId: string, bookingId: string) {
    const [booking] = await this.database.query<Booking>(`${owned} AND booking.id = $2`, [userId, bookingId]);
    if (!booking) throw new ApiProblem(404, 'NOT_FOUND', 'Booking not found');
    return booking;
  }

  async list(userId: string, limit: number, cursor: Cursor | null) {
    const bookings = await this.database.query<Booking>(`${owned}
      AND ($2::timestamptz IS NULL OR (booking.created_at, booking.id) < ($2, $3::uuid))
      ORDER BY booking.created_at DESC, booking.id DESC LIMIT $4`,
    [userId, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1]);
    const items = bookings.slice(0, limit);
    const last = items.at(-1);
    const nextCursor = bookings.length > limit && last
      ? Buffer.from(JSON.stringify({ id: last.id, createdAt: last.createdAt })).toString('base64url') : null;
    return { items, nextCursor };
  }
}
