import { Injectable } from '@nestjs/common';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { DatabaseService } from '../database/database.service';
import { claimRequest, hashRequest, storeResponse } from '../reservations/idempotency';
import { paymentMethods, sandboxCheckout, validateSandboxAmount, type PaymentProvider, type SandboxProvider } from './sandbox-gateways';

type Payment = {
  id: string;
  reservationId: string;
  status: 'PENDING' | 'FAILED' | 'SUCCEEDED' | 'REFUNDED' | 'REFUND_PENDING';
  amountMinor: string;
  currency: 'VND';
  provider?: SandboxProvider;
  reviewRequired?: boolean;
  checkoutUrl?: string;
};
type PaymentRow = Omit<Payment, 'provider' | 'checkoutUrl'> & {
  provider: PaymentProvider;
  providerRef: string;
  checkoutUrl: string | null;
};
type SandboxCheckoutRow = PaymentRow & { eventId: string; expiresAt: Date; createdAt: Date; canRedirect: boolean };
type Result = { result: 'SUCCEEDED' | 'FAILED'; delaySeconds: number };
type CheckoutConflict = 'HOLD_EXPIRED' | 'RESERVATION_FINALIZED' | 'PAYMENT_FAILED';

const paymentColumns = `payment.id, payment.reservation_id AS "reservationId",
  payment.provider_ref AS "providerRef", payment.status, payment.amount_minor::text AS "amountMinor", payment.currency,
  payment.provider, payment.checkout_url AS "checkoutUrl", payment.review_required AS "reviewRequired"`;
const selectPayment = `SELECT ${paymentColumns} FROM payments payment`;
const ownedPayment = `${selectPayment} JOIN reservations hold ON hold.id = payment.reservation_id
  WHERE payment.id = $1 AND hold.user_id = $2`;
const conflicts: Record<CheckoutConflict, string> = {
  HOLD_EXPIRED: 'Reservation hold has expired',
  RESERVATION_FINALIZED: 'Reservation is finalized',
  PAYMENT_FAILED: 'Cancel the reservation and create a new hold to retry payment',
};

function present(row: PaymentRow): Payment {
  const { id, reservationId, status, amountMinor, currency, provider, reviewRequired } = row;
  return {
    id, reservationId, status, amountMinor, currency,
    ...(provider === 'simulator' ? {} : { provider, reviewRequired }),
  };
}

function missing() {
  return new ApiProblem(404, 'NOT_FOUND', 'Reservation or payment not found');
}

@Injectable()
export class PaymentService {
  constructor(private readonly database: DatabaseService) {}

  async checkout(userId: string, reservationId: string, key: string, provider: PaymentProvider = 'simulator', ip = '127.0.0.1'): Promise<Payment> {
    const localQuery = process.env.MOMO_LOCAL_QUERY === 'true' || process.env.VNPAY_LOCAL_QUERY === 'true';
    if ((provider !== 'simulator' || localQuery) && !paymentMethods().includes(provider)) {
      throw new ApiProblem(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'Sandbox payment provider is unavailable');
    }
    const scope = { userId, operation: 'checkout', key };
    const hash = hashRequest(provider === 'simulator' ? { reservationId } : { reservationId, provider });
    const intent = await this.database.retryableTransaction(async client => {
      const previous = await claimRequest<Payment>(client, scope, hash);
      if (previous) return previous.response;

      const { rows: [hold] } = await client.query<{ status: string; amount: string }>(
        'SELECT status, total_minor::text AS amount FROM reservations WHERE id = $1 AND user_id = $2 FOR UPDATE',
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
      if (payment && payment.provider !== provider) {
        throw new ApiProblem(409, 'PAYMENT_PROVIDER_LOCKED', 'A different payment provider was selected for this hold');
      }
      if (payment?.status === 'FAILED') throw new ApiProblem(409, 'PAYMENT_FAILED', conflicts.PAYMENT_FAILED);
      if (payment && payment.status !== 'PENDING') {
        throw new ApiProblem(409, 'RESERVATION_FINALIZED', conflicts.RESERVATION_FINALIZED);
      }
      if (provider !== 'simulator') validateSandboxAmount(provider, hold.amount);

      const row = payment ?? (await client.query<PaymentRow>(`INSERT INTO payments AS payment
        (reservation_id, provider, amount_minor, currency)
        SELECT id, $2, total_minor, currency FROM reservations WHERE id = $1
        RETURNING ${paymentColumns}`, [reservationId, provider])).rows[0];
      const response = present(row);
      await storeResponse(client, scope, 200, response);
      return response;
    });
    return provider === 'simulator' ? intent : this.redirect(userId, intent.id, provider, ip);
  }

  private async redirect(userId: string, paymentId: string, provider: SandboxProvider, ip: string) {
    const [row] = await this.database.query<SandboxCheckoutRow>(`SELECT ${paymentColumns},
      hold.event_id AS "eventId", hold.expires_at AS "expiresAt", payment.created_at AS "createdAt",
      (hold.status = 'HELD' AND hold.expires_at > clock_timestamp() AND payment.status = 'PENDING'
        AND NOT payment.review_required) AS "canRedirect"
      FROM payments payment JOIN reservations hold ON payment.reservation_id = hold.id
      WHERE payment.id = $1 AND hold.user_id = $2`, [paymentId, userId]);
    if (!row) throw missing();
    if (!row.canRedirect) return present(row);
    if (row.checkoutUrl) return { ...present(row), checkoutUrl: row.checkoutUrl };

    const url = await sandboxCheckout(provider, row, ip);
    const [updated] = await this.database.query<PaymentRow>(`UPDATE payments AS payment
      SET checkout_url = COALESCE(payment.checkout_url, $2)
      FROM reservations hold WHERE payment.id = $1 AND hold.id = payment.reservation_id
      AND payment.status = 'PENDING' AND NOT payment.review_required
      AND hold.status = 'HELD' AND hold.expires_at > clock_timestamp()
      RETURNING ${paymentColumns}`, [paymentId, url]);
    if (!updated) return this.get(userId, paymentId);
    return { ...present(updated), checkoutUrl: updated.checkoutUrl ?? undefined };
  }

  async get(userId: string, paymentId: string): Promise<Payment> {
    const [row] = await this.database.query<PaymentRow>(ownedPayment, [paymentId, userId]);
    if (!row) throw missing();
    return present(row);
  }

  simulate(userId: string, paymentId: string, input: Result) {
    return this.database.retryableTransaction(async client => {
      const { rows: [payment] } = await client.query<PaymentRow>(ownedPayment, [paymentId, userId]);
      if (!payment || payment.provider !== 'simulator') throw missing();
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

}
