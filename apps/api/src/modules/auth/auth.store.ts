import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { AuthProblem } from './auth-problem';

export type AuthUser = { id: string; email: string; role: 'BUYER' | 'ADMIN' };
type UserWithPassword = AuthUser & { password_hash: string };
type SessionRow = {
  id: string;
  family_id: string;
  expires_at: Date;
  consumed_at: Date | null;
  revoked_at: Date | null;
  unexpired: boolean;
};

const userColumns = 'id, email_normalized AS email, role';

@Injectable()
export class AuthStore implements OnModuleDestroy {
  private readonly pool?: Pool;

  constructor() {
    if (process.env.DATABASE_URL) {
      this.pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 2000, statement_timeout: 5000 });
      const logger = new Logger(AuthStore.name);
      this.pool.on('error', () => logger.warn('An idle authentication database connection closed unexpectedly.'));
    }
  }

  async register(email: string, passwordHash: string): Promise<AuthUser> {
    const { rows } = await this.database.query<AuthUser>(
      `INSERT INTO users (email_normalized, password_hash) VALUES ($1, $2)
       ON CONFLICT (email_normalized) DO NOTHING RETURNING ${userColumns}`,
      [email, passwordHash],
    );
    if (!rows[0]) throw new AuthProblem(409, 'EMAIL_IN_USE', 'Email is already in use');
    return rows[0];
  }

  async findByEmail(email: string): Promise<UserWithPassword | undefined> {
    const { rows } = await this.database.query<UserWithPassword>(
      `SELECT ${userColumns}, password_hash FROM users WHERE email_normalized = $1`,
      [email],
    );
    return rows[0];
  }

  async provisionAdmin(email: string, passwordHash: string): Promise<boolean> {
    const result = await this.database.query(
      `INSERT INTO users (email_normalized, password_hash, role) VALUES ($1, $2, 'ADMIN')
       ON CONFLICT (email_normalized) DO NOTHING`,
      [email, passwordHash],
    );
    if (result.rowCount === 1) return true;

    const existing = await this.findByEmail(email);
    if (existing?.role === 'ADMIN') return false;
    throw new AuthProblem(409, 'EMAIL_IN_USE', 'Email is already assigned to a non-admin account.');
  }

  async findUser(id: string): Promise<AuthUser | undefined> {
    const { rows } = await this.database.query<AuthUser>(
      `SELECT ${userColumns} FROM users WHERE id = $1`,
      [id],
    );
    return rows[0];
  }

  async startSession(userId: string, familyId: string, tokenHash: string): Promise<Date> {
    const { rows } = await this.database.query<{ expires_at: Date }>(
      `INSERT INTO refresh_sessions (user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, clock_timestamp() + INTERVAL '7 days') RETURNING expires_at`,
      [userId, familyId, tokenHash],
    );
    return rows[0].expires_at;
  }

  async rotate(tokenHash: string, successorHash: string) {
    return this.withSessionLock(tokenHash, async (client, session, user) => {
      if (session.revoked_at) return undefined;
      if (session.consumed_at) {
        await this.revokeFamily(client, session.family_id);
        return undefined;
      }
      if (!session.unexpired) return undefined;

      await client.query(
        'UPDATE refresh_sessions SET consumed_at = clock_timestamp() WHERE id = $1',
        [session.id],
      );
      await client.query(
        `INSERT INTO refresh_sessions (user_id, family_id, token_hash, expires_at)
         SELECT user_id, family_id, $2, expires_at FROM refresh_sessions WHERE id = $1`,
        [session.id, successorHash],
      );
      return { user, expiresAt: session.expires_at };
    });
  }

  async revoke(tokenHash: string): Promise<void> {
    await this.withSessionLock(tokenHash, async (client, session) => {
      await this.revokeFamily(client, session.family_id);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }

  private get database(): Pool {
    if (!this.pool) throw new AuthProblem(503, 'AUTH_UNAVAILABLE', 'Authentication is unavailable');
    return this.pool;
  }

  private async withSessionLock<Result>(
    tokenHash: string,
    operation: (client: PoolClient, session: SessionRow, user: AuthUser) => Promise<Result>,
  ): Promise<Result | undefined> {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const { rows: users } = await client.query<AuthUser>(
        `SELECT users.id, email_normalized AS email, role FROM users
         JOIN refresh_sessions ON refresh_sessions.user_id = users.id
         WHERE token_hash = $1 FOR UPDATE OF users`,
        [tokenHash],
      );
      const user = users[0];
      let result: Result | undefined;
      if (user) {
        const { rows } = await client.query<SessionRow>(
          `SELECT id, family_id, expires_at, consumed_at, revoked_at,
                  expires_at > clock_timestamp() AS unexpired
           FROM refresh_sessions WHERE token_hash = $1 AND user_id = $2`,
          [tokenHash, user.id],
        );
        if (rows[0]) result = await operation(client, rows[0], user);
      }
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async revokeFamily(client: PoolClient, familyId: string): Promise<void> {
    await client.query(
      'UPDATE refresh_sessions SET revoked_at = clock_timestamp() WHERE family_id = $1 AND revoked_at IS NULL',
      [familyId],
    );
  }
}
