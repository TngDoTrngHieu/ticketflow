import { Injectable, Logger, Optional, type OnModuleDestroy } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { ApiMetrics } from '../telemetry/api-metrics';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool?: Pool;

  constructor(@Optional() private readonly metrics?: ApiMetrics) {
    if (process.env.DATABASE_URL) {
      this.pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        connectionTimeoutMillis: 2000,
        statement_timeout: 7000,
      });
      const logger = new Logger(DatabaseService.name);
      this.pool.on('error', () => logger.warn('An idle database connection closed unexpectedly.'));
    }
  }

  async query<Row extends QueryResultRow>(sql: string, parameters: unknown[] = []): Promise<Row[]> {
    return (await this.connectionPool.query<Row>(sql, parameters)).rows;
  }

  async transaction<Result>(operation: (client: PoolClient) => Promise<Result>): Promise<Result> {
    const acquired = this.metrics?.poolWait.startTimer();
    let client: PoolClient;
    try {
      client = await this.connectionPool.connect();
    } finally {
      acquired?.();
    }
    let discard = false;
    try {
      await client.query('BEGIN');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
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

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }

  async retryableTransaction<Result>(operation: (client: PoolClient) => Promise<Result>): Promise<Result> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.transaction(async client => {
          await client.query("SET LOCAL lock_timeout = '800ms'");
          return operation(client);
        });
      } catch (error) {
        if (typeof error !== 'object' || error === null || !('code' in error)
          || !['40001', '40P01', '55P03'].includes(String(error.code))) throw error;
        this.metrics?.operations.inc({ operation: 'database', outcome: error.code === '55P03' ? 'lock_timeout' : 'retry' });
        if (attempt < 2) await delay(randomInt(15, 60) + attempt * 20);
      }
    }
    throw new ApiProblem(503, 'RETRYABLE_BUSY', 'Transaction is busy, retry the same request');
  }

  private get connectionPool(): Pool {
    if (!this.pool) throw new ApiProblem(503, 'DEPENDENCY_UNAVAILABLE', 'Database is unavailable');
    return this.pool;
  }
}
