import { Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { DatabaseService } from '../database/database.service';
import { ApiMetrics } from '../telemetry/api-metrics';
import { claimRequest, hashRequest, storeResponse } from './idempotency';

export type Reservation = {
  id: string; eventId: string; status: 'HELD' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
  seatIds: string[]; expiresAt: string; serverTime: string; totalMinor: string; currency: 'VND';
  bookingId: string | null;
};
type ReservationRow = Omit<Reservation, 'expiresAt' | 'serverTime'> & { expiresAt: Date; serverTime: Date };

const ownedReservation = `SELECT id, event_id AS "eventId", status, expires_at AS "expiresAt",
       clock_timestamp() AS "serverTime", total_minor::text AS "totalMinor", currency,
       (SELECT id FROM bookings WHERE reservation_id = reservations.id) AS "bookingId",
       ARRAY(SELECT seat_id FROM reservation_items WHERE reservation_id = reservations.id ORDER BY seat_id) AS "seatIds"
       FROM reservations WHERE id = $1 AND user_id = $2`;

const retryable = new Set(['40001', '40P01', '55P03']);

function isRetryable(error: unknown): error is { code: string } {
  return typeof error === 'object' && error !== null && 'code' in error
    && typeof error.code === 'string' && retryable.has(error.code);
}

function missing() {
  return new ApiProblem(404, 'NOT_FOUND', 'Reservation, event or seat not found');
}

function serialize(row: ReservationRow): Reservation {
  return { ...row, expiresAt: row.expiresAt.toISOString(), serverTime: row.serverTime.toISOString() };
}

@Injectable()
export class ReservationService {
  constructor(private readonly database: DatabaseService, private readonly metrics: ApiMetrics) {}

  async hold(userId: string, eventId: string, selectedSeats: string[], key: string): Promise<Reservation> {
    const seatIds = [...selectedSeats].sort();
    const scope = { userId, operation: 'hold-seats', key };
    const requestHash = hashRequest({ eventId, seatIds });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.database.transaction(async client => {
          await client.query("SET LOCAL lock_timeout = '800ms'");
          const previous = await claimRequest<Reservation>(client, scope, requestHash);
          if (previous) return previous.response;

          const { rows: seats } = await client.query<{ status: string }>(
            'SELECT status FROM event_seats WHERE event_id = $1 AND seat_id = ANY($2::uuid[]) ORDER BY seat_id FOR UPDATE',
            [eventId, seatIds],
          );
          if (seats.length !== seatIds.length) throw missing();

          const event = await client.query("SELECT id FROM events WHERE id = $1 AND status = 'PUBLISHED' FOR SHARE", [eventId]);
          if (event.rowCount === 0) throw missing();
          const { rows: [sale] } = await client.query<{
            sale_open: boolean; expires_at: Date; server_time: Date; price_minor: string; currency: 'VND';
          }>(`WITH tick AS MATERIALIZED (SELECT clock_timestamp() AS now)
              SELECT tick.now AS server_time,
                     sales_closed_at IS NULL AND tick.now >= sale_starts_at AND tick.now < sale_ends_at AS sale_open,
                     LEAST(tick.now + INTERVAL '5 minutes', starts_at) AS expires_at, price_minor, currency
              FROM events CROSS JOIN tick WHERE id = $1`, [eventId]);
          if (!sale.sale_open) throw new ApiProblem(409, 'SALE_CLOSED', 'Ticket sales are closed');
          if (seats.some(seat => seat.status !== 'AVAILABLE')) {
            this.metrics.operations.labels('hold', 'seat_unavailable').inc();
            throw new ApiProblem(409, 'SEAT_UNAVAILABLE', 'At least one selected seat is unavailable');
          }

          const total = BigInt(sale.price_minor) * BigInt(seatIds.length);
          if (total > 9_223_372_036_854_775_807n) {
            throw new ApiProblem(400, 'VALIDATION_ERROR', 'The selected seats exceed the maximum order amount');
          }
          const { rows: [created] } = await client.query<{ id: string }>(
            `INSERT INTO reservations (event_id, user_id, expires_at, total_minor, currency)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [eventId, userId, sale.expires_at, total.toString(), sale.currency],
          );
          await client.query(
            `INSERT INTO reservation_items (reservation_id, event_id, seat_id, price_minor)
             SELECT $1, $2, item.seat_id, $3 FROM unnest($4::uuid[]) AS item(seat_id)`,
            [created.id, eventId, sale.price_minor, seatIds],
          );
          await client.query(
            "UPDATE event_seats SET status = 'HELD', reservation_id = $3 WHERE event_id = $1 AND seat_id = ANY($2::uuid[])",
            [eventId, seatIds, created.id],
          );
          const response = serialize({
            id: created.id, eventId, status: 'HELD', seatIds, expiresAt: sale.expires_at,
            serverTime: sale.server_time, totalMinor: total.toString(), currency: sale.currency,
            bookingId: null,
          });
          await storeResponse(client, scope, 201, response);
          return response;
        });
      } catch (error) {
        if (!isRetryable(error)) throw error;
        this.metrics.operations.labels('database', error.code === '55P03' ? 'lock_timeout' : 'retry').inc();
        if (attempt < 2) await sleep(randomInt(15, 60) + attempt * 20);
      }
    }
    throw new ApiProblem(503, 'RETRYABLE_BUSY', 'Seat inventory is busy, retry with the same key');
  }

  async findOwned(userId: string, reservationId: string): Promise<Reservation> {
    const [row] = await this.database.query<ReservationRow>(
      ownedReservation, [reservationId, userId],
    );
    if (!row) throw missing();
    return serialize(row);
  }

  async cancel(userId: string, reservationId: string): Promise<Reservation> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const row = await this.database.transaction(async client => {
          await client.query("SET LOCAL lock_timeout = '800ms'");
          return this.cancelLocked(client, userId, reservationId);
        });
        if (row.status === 'EXPIRED') throw new ApiProblem(409, 'HOLD_EXPIRED', 'Reservation hold has expired');
        if (row.status === 'CONFIRMED') throw new ApiProblem(409, 'RESERVATION_FINALIZED', 'Reservation has been confirmed');
        return serialize(row);
      } catch (error) {
        if (!isRetryable(error)) throw error;
        this.metrics.operations.labels('database', error.code === '55P03' ? 'lock_timeout' : 'retry').inc();
        if (attempt < 2) await sleep(randomInt(15, 60) + attempt * 20);
      }
    }
    throw new ApiProblem(503, 'RETRYABLE_BUSY', 'Reservation is busy, retry cancellation');
  }

  private async cancelLocked(client: PoolClient, userId: string, reservationId: string): Promise<ReservationRow> {
    const values = [reservationId, userId];
    const { rows: [locked] } = await client.query<ReservationRow>(`${ownedReservation} FOR UPDATE`, values);
    if (!locked) throw missing();
    if (locked.status !== 'HELD') return locked;

    await client.query('SELECT lock_reservation_inventory($1)', [reservationId]);
    await client.query(`SELECT release_reservation(id, CASE WHEN clock_timestamp() >= expires_at
        THEN 'EXPIRED'::reservation_status ELSE 'CANCELLED'::reservation_status END)
        FROM reservations WHERE id = $1`, [reservationId]);
    const { rows: [released] } = await client.query<ReservationRow>(ownedReservation, values);
    return released;
  }
}
