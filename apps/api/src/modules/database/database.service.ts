import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool?: Pool;

  constructor() {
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
    const client = await this.connectionPool.connect();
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

  private get connectionPool(): Pool {
    if (!this.pool) throw new ApiProblem(503, 'DEPENDENCY_UNAVAILABLE', 'Database is unavailable');
    return this.pool;
  }
}
