import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';

type Delivery = {
  eventId: string;
  providerRef: string;
  status: 'SUCCEEDED' | 'FAILED';
  amountMinor: string;
  currency: 'VND';
  occurredAt: Date;
  leaseToken: string;
  attempts: number;
};

const claim = `WITH candidate AS (
    SELECT provider_ref FROM simulator_results
    WHERE delivered_at IS NULL AND next_delivery_at <= statement_timestamp()
    ORDER BY next_delivery_at, provider_event_id LIMIT 1 FOR UPDATE SKIP LOCKED
  )
  UPDATE simulator_results delivery SET
    next_delivery_at = clock_timestamp() + INTERVAL '30 seconds',
    lease_token = gen_random_uuid(), delivery_attempts = delivery_attempts + 1
  FROM candidate WHERE delivery.provider_ref = candidate.provider_ref
  RETURNING provider_event_id AS "eventId", delivery.provider_ref AS "providerRef",
    result AS status, amount_minor::text AS "amountMinor", currency, occurred_at AS "occurredAt",
    lease_token AS "leaseToken", delivery_attempts AS attempts`;

@Injectable()
export class SimulatorDelivery implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(SimulatorDelivery.name);
  private readonly stop = new AbortController();
  private pool?: Pool;
  private task?: Promise<void>;

  onModuleInit() {
    if (process.env.DEMO_PAYMENTS_ENABLED !== 'true') return;
    const connectionString = process.env.DATABASE_URL;
    const secret = process.env.SIM_WEBHOOK_SECRET;
    const address = process.env.SIM_WEBHOOK_URL;
    if (!connectionString || !secret || secret.length < 32 || !address) {
      throw new Error('Demo delivery requires DATABASE_URL, SIM_WEBHOOK_URL and a SIM_WEBHOOK_SECRET of at least 32 characters');
    }
    const endpoint = URL.parse(address);
    if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol)
      || endpoint.username || endpoint.password || endpoint.hash || endpoint.search) {
      throw new Error('SIM_WEBHOOK_URL must be a valid HTTP(S) URL without credentials, query or fragment');
    }
    this.pool = new Pool({
      connectionString, max: 1, connectionTimeoutMillis: 3000, lock_timeout: 500, statement_timeout: 3000,
    });
    this.pool.on('error', () => this.logger.warn('Idle simulator delivery connection failed'));
    this.task = this.run(this.pool, endpoint, secret);
  }

  async onApplicationShutdown() {
    this.stop.abort();
    await this.task;
    await this.pool?.end();
  }

  private async run(pool: Pool, endpoint: URL, secret: string) {
    const { signal } = this.stop;
    let reconcileAt = 0;
    while (!signal.aborted) {
      try {
        if (Date.now() >= reconcileAt) {
          reconcileAt = Date.now() + 60_000;
          await this.reconcile(pool);
        }
        const { rows: [job] } = await pool.query<Delivery>(claim);
        if (job && !signal.aborted) {
          await this.deliver(pool, endpoint, secret, job);
          continue;
        }
      } catch {
        if (!signal.aborted) this.logger.warn('Simulator delivery database operation failed');
      }
      await delay(1000, undefined, { signal }).catch(error => {
        if (!signal.aborted) throw error;
      });
    }
  }

  private async reconcile(pool: Pool) {
    const { rows: [stale] } = await pool.query<{ count: string }>(
      `SELECT count(*) FROM payments payment
       WHERE payment.provider = 'simulator' AND payment.status = 'PENDING'
         AND payment.created_at <= statement_timestamp() - INTERVAL '10 minutes'
         AND NOT EXISTS (SELECT FROM simulator_results result WHERE result.provider_ref = payment.provider_ref)`,
    );
    if (stale.count !== '0') this.logger.warn(`${stale.count} pending simulator payments have no outcome after 10 minutes`);
  }

  private async deliver(pool: Pool, endpoint: URL, secret: string, job: Delivery) {
    const { eventId, providerRef, status, amountMinor, currency, occurredAt } = job;
    const body = JSON.stringify({ eventId, providerRef, status, amountMinor, currency, occurredAt });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret).update(timestamp).update('.').update(body).digest('hex');
    let accepted = false;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        body,
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          'X-Sim-Timestamp': timestamp,
          'X-Sim-Signature': signature,
        },
        signal: AbortSignal.any([this.stop.signal, AbortSignal.timeout(4000)]),
      });
      accepted = response.ok;
      await response.body?.cancel();
    } catch {
      if (this.stop.signal.aborted) return;
    }

    if (accepted) {
      await pool.query(`UPDATE simulator_results SET delivered_at = clock_timestamp(), lease_token = NULL
        WHERE provider_ref = $1 AND lease_token = $2`, [providerRef, job.leaseToken]);
      return;
    }
    this.logger.warn(`Simulator delivery failed for event ${eventId}; scheduled retry`);
    const seconds = Math.min(300, 2 ** Math.min(job.attempts, 9));
    await pool.query(`UPDATE simulator_results
      SET next_delivery_at = clock_timestamp() + $3::int * INTERVAL '1 second', lease_token = NULL
      WHERE provider_ref = $1 AND lease_token = $2`, [providerRef, job.leaseToken, seconds]);
  }
}
