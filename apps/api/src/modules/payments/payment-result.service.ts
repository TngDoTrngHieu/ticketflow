import { Injectable, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { DatabaseService } from '../database/database.service';
import { ApiMetrics } from '../telemetry/api-metrics';
import type { PaymentProvider } from './sandbox-gateways';

export type PaymentResult = {
  eventId: string;
  providerRef: string;
  status: 'SUCCEEDED' | 'FAILED';
  amountMinor: string;
  currency: string;
};
type Disposition = 'CONFIRMED' | 'REFUNDED' | 'FAILED_RECORDED' | 'NOOP' | 'REVIEW';
type Payment = {
  id: string;
  status: 'PENDING' | 'FAILED' | 'SUCCEEDED' | 'REFUNDED' | 'REFUND_PENDING';
  amount_minor: string;
  currency: string;
};
type Hold = { id: string; event_id: string; status: 'HELD' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED' };

@Injectable()
export class PaymentResultService {
  private readonly logger = new Logger(PaymentResultService.name);

  constructor(private readonly database: DatabaseService, private readonly metrics: ApiMetrics) {}

  async handle(event: PaymentResult, hash: string, provider: PaymentProvider = 'simulator') {
    const { disposition, duplicate } = await this.database.retryableTransaction(async client => {
      const inserted = await client.query(`INSERT INTO payment_webhook_events AS event
        (provider, provider_event_id, payload_hash, disposition) VALUES ($3, $1, $2, 'REVIEW')
        ON CONFLICT (provider, provider_event_id) DO NOTHING`, [event.eventId, hash, provider]);
      if (!inserted.rowCount) {
        const { rows: [previous] } = await client.query<{ payload_hash: string; disposition: Disposition }>(
          'SELECT payload_hash, disposition FROM payment_webhook_events WHERE provider = $2 AND provider_event_id = $1',
          [event.eventId, provider],
        );
        return { disposition: previous.payload_hash === hash ? previous.disposition : 'COLLISION', duplicate: true };
      }

      const { rows: [hold] } = await client.query<Hold>(`SELECT hold.id, hold.event_id, hold.status
        FROM reservations hold JOIN payments payment ON payment.reservation_id = hold.id
        WHERE payment.provider = $2 AND payment.provider_ref = $1 FOR UPDATE OF hold`, [event.providerRef, provider]);
      if (!hold) {
        if (provider !== 'simulator') throw new ApiProblem(404, 'NOT_FOUND', 'Sandbox payment not found');
        return { disposition: 'REVIEW', duplicate: false };
      }

      await client.query('SELECT lock_reservation_inventory($1)', [hold.id]);
      const { rows: [payment] } = await client.query<Payment>(
        'SELECT id, status, amount_minor::text, currency FROM payments WHERE reservation_id = $1 FOR UPDATE', [hold.id],
      );
      if (provider !== 'simulator' && (payment.amount_minor !== event.amountMinor || payment.currency !== event.currency)) {
        throw new ApiProblem(400, 'INVALID_AMOUNT', 'Sandbox payment amount does not match the order');
      }
      const outcome = await this.apply(client, hold, payment, event, provider);
      await client.query(`UPDATE payment_webhook_events SET payment_id = $2, disposition = $3
        WHERE provider = $4 AND provider_event_id = $1`, [event.eventId, payment.id, outcome, provider]);
      return { disposition: outcome, duplicate: false };
    });

    this.metrics.operations.labels(`${provider}_webhook`, duplicate && disposition !== 'COLLISION' ? 'duplicate' : disposition.toLowerCase()).inc();
    if (disposition === 'COLLISION') {
      this.logger.warn({ event: `${provider}_event_id_collision` });
      throw new ApiProblem(409, 'EVENT_ID_COLLISION', 'Event ID already exists with different content');
    }
    return { disposition };
  }

  private async apply(client: PoolClient, hold: Hold, payment: Payment, event: PaymentResult, provider: PaymentProvider): Promise<Disposition> {
    if (payment.amount_minor !== event.amountMinor || payment.currency !== event.currency) {
      return this.review(client, payment.id);
    }
    if (event.status === 'FAILED') {
      if (payment.status === 'FAILED') return 'NOOP';
      if (payment.status !== 'PENDING') return this.review(client, payment.id);
      await client.query("UPDATE payments SET status = 'FAILED' WHERE id = $1", [payment.id]);
      return 'FAILED_RECORDED';
    }
    if (payment.status === 'SUCCEEDED' || payment.status === 'REFUNDED' || payment.status === 'REFUND_PENDING') return 'NOOP';
    if (payment.status === 'FAILED' || hold.status === 'CONFIRMED') return this.review(client, payment.id);

    const { rows: [deadline] } = await client.query<{ expired: boolean }>(
      'SELECT clock_timestamp() >= expires_at AS expired FROM reservations WHERE id = $1', [hold.id],
    );
    if (deadline.expired || hold.status !== 'HELD') {
      if (hold.status === 'HELD') await client.query("SELECT release_reservation($1, 'EXPIRED')", [hold.id]);
      if (provider !== 'simulator') {
        await client.query("UPDATE payments SET status = 'REFUND_PENDING', review_required = true WHERE id = $1", [payment.id]);
        return 'REVIEW';
      }
      const reason = hold.status === 'CANCELLED' ? 'HOLD_CANCELLED' : 'HOLD_EXPIRED';
      await client.query(`INSERT INTO payment_refunds (payment_id, amount_minor, reason, status)
        VALUES ($1, $2, $3, 'SIMULATED')`, [payment.id, payment.amount_minor, reason]);
      await client.query("UPDATE payments SET status = 'REFUNDED' WHERE id = $1", [payment.id]);
      return 'REFUNDED';
    }

    await this.confirm(client, hold, payment.id);
    return 'CONFIRMED';
  }

  private async review(client: PoolClient, paymentId: string): Promise<Disposition> {
    await client.query('UPDATE payments SET review_required = true WHERE id = $1', [paymentId]);
    return 'REVIEW';
  }

  private async confirm(client: PoolClient, hold: Hold, paymentId: string) {
    const { rows: [booking] } = await client.query<{ id: string }>(
      'INSERT INTO bookings (reservation_id, payment_id, event_id) VALUES ($1, $2, $3) RETURNING id',
      [hold.id, paymentId, hold.event_id],
    );
    const ticket = await client.query(`INSERT INTO tickets (booking_id, event_id, reservation_id, seat_id)
      SELECT $2, event_id, reservation_id, seat_id FROM reservation_items WHERE reservation_id = $1`,
    [hold.id, booking.id]);
    const inventory = await client.query(`UPDATE event_seats SET status = 'SOLD', reservation_id = NULL
      WHERE reservation_id = $1 AND event_id = $2 AND status = 'HELD'`, [hold.id, hold.event_id]);
    if (!ticket.rowCount || ticket.rowCount !== inventory.rowCount) {
      throw new Error('Inventory does not match reservation items');
    }
    await client.query("UPDATE reservations SET status = 'CONFIRMED' WHERE id = $1", [hold.id]);
    await client.query("UPDATE payments SET status = 'SUCCEEDED' WHERE id = $1", [paymentId]);
    await client.query(`INSERT INTO outbox_events (event_type, schema_version, aggregate_id, payload)
      VALUES ('booking.confirmed.v1', 1, $1, jsonb_build_object('bookingId', $1::uuid, 'eventId', $2::uuid))`,
    [booking.id, hold.event_id]);
  }
}
