import { Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { DatabaseService } from '../database/database.service';
import { claimRequest, hashRequest, storeResponse } from '../reservations/idempotency';

type Payment = {
  id: string;
  reservationId: string;
  status: 'PENDING' | 'FAILED' | 'SUCCEEDED' | 'REFUNDED';
  amountMinor: string;
  currency: 'VND';
};
type PaymentRow = Payment & { providerRef: string };
type Result = { result: 'SUCCEEDED' | 'FAILED'; delaySeconds: number };
type CheckoutConflict = 'HOLD_EXPIRED' | 'RESERVATION_FINALIZED' | 'PAYMENT_FAILED';

const paymentColumns = `payment.id, payment.reservation_id AS "reservationId",
  payment.provider_ref AS "providerRef", payment.status, payment.amount_minor::text AS "amountMinor", payment.currency`;
const selectPayment = `SELECT ${paymentColumns} FROM payments payment`;
const ownedPayment = `${selectPayment} JOIN reservations hold ON hold.id = payment.reservation_id
  WHERE payment.id = $1 AND hold.user_id = $2`;
const conflicts: Record<CheckoutConflict, string> = {
  HOLD_EXPIRED: 'Reservation hold has expired',
  RESERVATION_FINALIZED: 'Reservation is finalized',
  PAYMENT_FAILED: 'Cancel the reservation and create a new hold to retry payment',
};

function present({ id, reservationId, status, amountMinor, currency }: Payment): Payment {
  return { id, reservationId, status, amountMinor, currency };
}

function missing() {
  return new ApiProblem(404, 'NOT_FOUND', 'Reservation or payment not found');
}

@Injectable()
export class PaymentService {
  constructor(private readonly database: DatabaseService) {}

  async checkout(userId: string, reservationId: string, key: string): Promise<Payment> {
    const scope = { userId, operation: 'checkout', key };
    const hash = hashRequest({ reservationId });
    return this.transaction(async client => {
      const previous = await claimRequest<Payment>(client, scope, hash);
      if (previous) return previous.response;

      const { rows: [hold] } = await client.query<{ status: string }>(
        'SELECT status FROM reservations WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [reservationId, userId],
      );
      if (!hold) throw missing();
      if (hold.status === 'EXPIRED') throw new ApiProblem(409, 'HOLD_EXPIRED', conflicts.HOLD_EXPIRED);
      if (hold.status !== 'HELD') throw new ApiProblem(409, 'RESERVATION_FINALIZED', conflicts.RESERVATION_FINALIZED);

      await client.query('SELECT lock_reservation_inventory($1)', [reservationId]);
      const { rows: [payment] } = await client.query<PaymentRow>(
        `${selectPayment} WHERE payment.reservation_id = $1 FOR UPDATE`, [reservationId],
      );
      const { rows: [deadline] } = await client.query<{ expired: boolean }>(
        'SELECT clock_timestamp() >= expires_at AS expired FROM reservations WHERE id = $1', [reservationId],
      );
      if (deadline.expired) {
        throw new ApiProblem(409, 'HOLD_EXPIRED', conflicts.HOLD_EXPIRED);
      }
      if (payment?.status === 'FAILED') throw new ApiProblem(409, 'PAYMENT_FAILED', conflicts.PAYMENT_FAILED);
      if (payment && payment.status !== 'PENDING') {
        throw new ApiProblem(409, 'RESERVATION_FINALIZED', conflicts.RESERVATION_FINALIZED);
      }

      const row = payment ?? (await client.query<PaymentRow>(`INSERT INTO payments AS payment
        (reservation_id, provider, amount_minor, currency)
        SELECT id, 'simulator', total_minor, currency FROM reservations WHERE id = $1
        RETURNING ${paymentColumns}`, [reservationId])).rows[0];
      const response = present(row);
      await storeResponse(client, scope, 200, response);
      return response;
    });
  }

  async get(userId: string, paymentId: string): Promise<Payment> {
    const [row] = await this.database.query<PaymentRow>(ownedPayment, [paymentId, userId]);
    if (!row) throw missing();
    return present(row);
  }

  simulate(userId: string, paymentId: string, input: Result) {
    return this.transaction(async client => {
      const { rows: [payment] } = await client.query<PaymentRow>(ownedPayment, [paymentId, userId]);
      if (!payment) throw missing();
      const { rows: [created] } = await client.query<{ eventId: string }>(
        `WITH timing AS MATERIALIZED (SELECT clock_timestamp() + $5::int * INTERVAL '1 second' AS occurred)
         INSERT INTO simulator_results
           (provider_ref, result, amount_minor, currency, delay_seconds, occurred_at, next_delivery_at)
         SELECT $1, $2, $3, $4, $5, occurred, occurred FROM timing
         ON CONFLICT (provider_ref) DO NOTHING
         RETURNING provider_event_id AS "eventId"`,
        [payment.providerRef, input.result, payment.amountMinor, payment.currency, input.delaySeconds],
      );
      if (created) return created;
      const { rows: [previous] } = await client.query<Result & { eventId: string }>(
        `SELECT provider_event_id AS "eventId", result, delay_seconds AS "delaySeconds"
         FROM simulator_results WHERE provider_ref = $1`, [payment.providerRef],
      );
      if (previous.result !== input.result || previous.delaySeconds !== input.delaySeconds) {
        throw new ApiProblem(409, 'RESULT_ALREADY_SET', 'A result has already been selected');
      }
      return { eventId: previous.eventId };
    });
  }

  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.database.transaction(async client => {
          await client.query("SET LOCAL lock_timeout = '800ms'");
          return operation(client);
        });
      } catch (error) {
        if (typeof error !== 'object' || error === null || !('code' in error)
          || !['40001', '40P01', '55P03'].includes(String(error.code))) throw error;
        if (attempt < 2) await delay(randomInt(15, 60) + attempt * 20);
      }
    }
    throw new ApiProblem(503, 'RETRYABLE_BUSY', 'Payment is busy, retry the same request');
  }
}
