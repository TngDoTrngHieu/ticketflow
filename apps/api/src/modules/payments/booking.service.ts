import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { createdPage, type CreatedCursor } from '../database/created-page';
import { DatabaseService } from '../database/database.service';
import { salesReportSql, type SalesReportQuery, type SalesReportRows } from './sales-report';

type Booking = CreatedCursor & {
  eventId: string;
  reservationId: string;
  event: { title: string; startsAt: string; venueName: string; coverImageId: string | null };
  tickets: Array<{
    id: string; seatId: string; code: string; section: string; rowLabel: string;
    seatNumber: string; checkedInAt: string | null; revokedAt: string | null; refundPending: boolean;
  }>;
};
type CheckIn = { checkedInAt: Date; section: string; rowLabel: string; seatNumber: string };
type RefundInfo = {
  provider: 'simulator' | 'momo' | 'vnpay'; providerRef: string; amountMinor: string;
  refundPending: boolean; revokedAt: Date | null; checkedInAt: Date | null;
};

const refundInfoSql = `SELECT payment.provider, payment.provider_ref AS "providerRef", item.price_minor::text AS "amountMinor",
    ticket.refund_pending AS "refundPending", ticket.revoked_at AS "revokedAt", admission.checked_in_at AS "checkedInAt"
  FROM tickets ticket JOIN bookings booking ON booking.id = ticket.booking_id
  JOIN payments payment ON payment.id = booking.payment_id
  LEFT JOIN ticket_check_ins admission ON admission.ticket_id = ticket.id
  JOIN reservation_items item ON (item.event_id, item.reservation_id, item.seat_id)
    = (ticket.event_id, ticket.reservation_id, ticket.seat_id)
  WHERE ticket.event_id = $1 AND ticket.code = $2`;

const admissionFields = `admission.checked_in_at AS "checkedInAt", seat.section,
  seat.row_label AS "rowLabel", seat.seat_number AS "seatNumber"`;

const owned = `SELECT booking.id, booking.event_id AS "eventId", booking.reservation_id AS "reservationId",
    to_char(booking.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
    jsonb_build_object('title', event.title, 'startsAt', event.starts_at, 'venueName', venue.name,
      'coverImageId', (SELECT image.id FROM event_images image WHERE image.event_id = event.id ORDER BY image.position LIMIT 1)) AS event,
    (SELECT jsonb_agg(jsonb_build_object('id', ticket.id, 'seatId', ticket.seat_id, 'code', ticket.code,
      'section', seat.section, 'rowLabel', seat.row_label, 'seatNumber', seat.seat_number,
      'checkedInAt', admission.checked_in_at, 'revokedAt', ticket.revoked_at, 'refundPending', ticket.refund_pending)
      ORDER BY ticket.seat_id) FROM tickets ticket JOIN venue_seats seat ON seat.id = ticket.seat_id
      LEFT JOIN ticket_check_ins admission ON admission.ticket_id = ticket.id WHERE ticket.booking_id = booking.id) AS tickets
    FROM bookings booking JOIN reservations hold ON hold.id = booking.reservation_id
    JOIN events event ON event.id = booking.event_id JOIN venues venue ON venue.id = event.venue_id
    WHERE hold.user_id = $1`;

async function lockTicket(client: PoolClient, eventId: string, code: string) {
  const { rows: [ticket] } = await client.query<{ id: string; seatId: string; revokedAt: Date | null; refundPending: boolean }>(
    `SELECT id, seat_id AS "seatId", revoked_at AS "revokedAt", refund_pending AS "refundPending"
    FROM tickets WHERE event_id = $1 AND code = $2 FOR UPDATE`, [eventId, code],
  );
  if (!ticket) throw new ApiProblem(404, 'TICKET_NOT_FOUND', 'Ticket not found for this event');
  return ticket;
}

@Injectable()
export class BookingService {
  constructor(private readonly database: DatabaseService) {}

  async get(userId: string, bookingId: string) {
    const [booking] = await this.database.query<Booking>(`${owned} AND booking.id = $2`, [userId, bookingId]);
    if (!booking) throw new ApiProblem(404, 'NOT_FOUND', 'Booking not found');
    return booking;
  }

  async list(userId: string, limit: number, cursor: CreatedCursor | null) {
    const bookings = await this.database.query<Booking>(`${owned}
      AND ($2::timestamptz IS NULL OR (booking.created_at, booking.id) < ($2, $3::uuid))
      ORDER BY booking.created_at DESC, booking.id DESC LIMIT $4`,
    [userId, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1]);
    return createdPage(bookings, limit);
  }

  async salesReport({ search, limit, cursor }: SalesReportQuery) {
    const [report] = await this.database.query<SalesReportRows>(salesReportSql, [search, cursor ?? null, limit + 1]);
    const items = report.items.slice(0, limit);
    return { summary: report.summary, items, nextCursor: report.items.length > limit ? items[limit - 1].id : null };
  }

  checkIn(eventId: string, code: string, adminId: string) {
    return this.database.retryableTransaction(async client => {
      const { id: ticketId, revokedAt, refundPending } = await lockTicket(client, eventId, code);
      if (revokedAt) throw new ApiProblem(409, 'TICKET_REVOKED', 'Ticket has been revoked');
      if (refundPending) throw new ApiProblem(409, 'TICKET_REFUND_PENDING', 'Ticket refund is pending');
      const { rows: [admitted] } = await client.query<CheckIn>(`WITH admission AS (
        INSERT INTO ticket_check_ins (ticket_id, checked_by) VALUES ($1, $2)
        ON CONFLICT (ticket_id) DO NOTHING RETURNING ticket_id, checked_in_at
      ) SELECT ${admissionFields} FROM admission
        JOIN tickets ticket ON ticket.id = admission.ticket_id
        JOIN venue_seats seat ON seat.id = ticket.seat_id`, [ticketId, adminId]);
      if (admitted) return { status: 'CHECKED_IN' as const, ...admitted };

      const { rows: [existing] } = await client.query<CheckIn>(`SELECT ${admissionFields} FROM tickets ticket
        JOIN ticket_check_ins admission ON admission.ticket_id = ticket.id
        JOIN venue_seats seat ON seat.id = ticket.seat_id
        WHERE ticket.id = $1`, [ticketId]);
      return { status: 'ALREADY_CHECKED_IN' as const, ...existing };
    });
  }

  refundTicket(eventId: string, code: string, adminId: string, reference?: string) {
    return this.database.retryableTransaction(async client => {
      const ticket = await lockTicket(client, eventId, code);
      if (ticket.revokedAt) return;
      const admitted = await client.query('SELECT 1 FROM ticket_check_ins WHERE ticket_id = $1', [ticket.id]);
      if (admitted.rowCount) throw new ApiProblem(409, 'TICKET_ALREADY_CHECKED_IN', 'Ticket has already been admitted');
      const { rows: [payment] } = await client.query<RefundInfo>(refundInfoSql, [eventId, code]);
      if (payment.provider !== 'simulator' && (!reference || !ticket.refundPending)) {
        throw new ApiProblem(409, 'REFUND_CONFIRMATION_REQUIRED', 'Confirm the completed refund with its provider reference');
      }
      const refund = await client.query(`WITH receipt AS (
        INSERT INTO ticket_refunds (ticket_id, refunded_by, amount_minor, provider, provider_reference)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (provider, provider_reference) DO NOTHING RETURNING ticket_id, refunded_at
      ) UPDATE tickets SET revoked_at = receipt.refunded_at, refund_pending = false
        FROM receipt WHERE tickets.id = receipt.ticket_id`,
      [ticket.id, adminId, payment.amountMinor, payment.provider, payment.provider === 'simulator' ? null : reference]);
      if (!refund.rowCount) throw new ApiProblem(409, 'REFUND_REFERENCE_IN_USE', 'Provider refund reference is already recorded');
      const released = await client.query(`UPDATE event_seats SET status = 'AVAILABLE'
        WHERE event_id = $1 AND seat_id = $2 AND status = 'SOLD'`, [eventId, ticket.seatId]);
      if (released.rowCount !== 1) throw new Error('Refunded ticket does not match sold inventory');
    });
  }

  async getRefundInfo(eventId: string, code: string) {
    const [payment] = await this.database.query<RefundInfo>(refundInfoSql, [eventId, code]);
    if (!payment) throw new ApiProblem(404, 'TICKET_NOT_FOUND', 'Ticket not found for this event');
    const { provider, providerRef, amountMinor, refundPending, revokedAt, checkedInAt } = payment;
    if (revokedAt) throw new ApiProblem(409, 'TICKET_REVOKED', 'Ticket has been revoked');
    if (checkedInAt) throw new ApiProblem(409, 'TICKET_ALREADY_CHECKED_IN', 'Ticket has already been admitted');
    return { provider, providerRef: provider === 'vnpay' ? providerRef.replaceAll('-', '') : providerRef, amountMinor, refundPending };
  }

  setExternalRefundPending(eventId: string, code: string, pending: boolean) {
    return this.database.retryableTransaction(async client => {
      const ticket = await lockTicket(client, eventId, code);
      if (ticket.revokedAt && !pending) return;
      const { rows: [payment] } = await client.query<RefundInfo>(refundInfoSql, [eventId, code]);
      if (ticket.revokedAt) throw new ApiProblem(409, 'TICKET_REVOKED', 'Ticket has been revoked');
      if (payment.checkedInAt) throw new ApiProblem(409, 'TICKET_ALREADY_CHECKED_IN', 'Ticket has already been admitted');
      if (payment.provider === 'simulator') throw new ApiProblem(409, 'REFUND_MODE_MISMATCH', 'Use simulator refund for this ticket');
      await client.query('UPDATE tickets SET refund_pending = $2 WHERE id = $1', [ticket.id, pending]);
    });
  }
}
