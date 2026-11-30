import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { WorkerMetrics } from './worker-metrics';

@Injectable()
export class ReservationSweeper implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(ReservationSweeper.name);
  private readonly stop = new AbortController();
  private pool?: Pool;
  private task?: Promise<void>;

  constructor(private readonly metrics: WorkerMetrics) {}

  onModuleInit() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is required by the worker');
    const interval = Number(process.env.RESERVATION_SWEEP_INTERVAL_MS ?? '2000');
    if (!Number.isInteger(interval) || interval < 50 || interval > 60_000) {
      throw new Error('RESERVATION_SWEEP_INTERVAL_MS must be an integer between 50 and 60000');
    }
    this.pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 3000,
      lock_timeout: 500, statement_timeout: 3000 });
    this.pool.on('error', () => this.logger.warn('Idle reservation sweep connection failed'));
    this.task = this.run(this.pool, interval);
  }

  async onApplicationShutdown() {
    this.stop.abort();
    await this.task;
    await this.pool?.end();
  }

  private async run(pool: Pool, interval: number) {
    const { signal } = this.stop;
    while (!signal.aborted) {
      this.metrics.heartbeat.labels('expiry').set(Date.now() / 1000);
      try {
        for (let count = 0; count < 50 && !signal.aborted; count += 1) {
          const { rows: [row] } = await pool.query<{ id: string | null }>(
            'SELECT expire_next_reservation() AS id',
          );
          if (!row.id) break;
          this.metrics.outcomes.labels('expiry', 'released').inc();
        }
      } catch {
        this.metrics.outcomes.labels('expiry', 'error').inc();
        if (!signal.aborted) this.logger.warn('Reservation sweep failed, will retry on next poll');
      }
      await delay(interval, undefined, { signal }).catch(error => {
        if (!signal.aborted) throw error;
      });
    }
  }
}
