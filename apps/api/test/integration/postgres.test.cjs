require('reflect-metadata');
const { execSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { NestFactory } = require('@nestjs/core');
const { PostgreSqlContainer } = require('@testcontainers/postgresql');
const { Pool } = require('pg');
const { AppModule } = require('../../dist/app.module');

const workspaceRoot = resolve(__dirname, '../../../..');
const originalDatabaseUrl = process.env.DATABASE_URL;
let database;
let application;

beforeAll(async () => {
  database = await new PostgreSqlContainer('postgres:17-alpine').start();
  process.env.DATABASE_URL = database.getConnectionUri();
  application = await NestFactory.create(AppModule, { logger: false });
  await application.listen(0, '127.0.0.1');
}, 120_000);

afterAll(async () => {
  try {
    await application?.close();
  } finally {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    await database?.stop();
  }
});

test('upgrades the previous reservation schema once and reports readiness independently of liveness', async () => {
  const migrate = (command = 'pnpm db:migrate:deploy') =>
    execSync(command, {
      cwd: workspaceRoot,
      env: { ...process.env, DATABASE_URL: database.getConnectionUri() },
      stdio: 'pipe',
      timeout: 20_000,
    });

  migrate('pnpm --filter @ticketflow/database exec prisma migrate resolve --applied 20261130000000_baseline');
  const pool = new Pool({ connectionString: database.getConnectionUri() });
  try {
    for (const previous of ['20261130000100_auth_sessions', '20261130000200_catalog',
      '20261130000300_reservations', '20261130000400_reservation_expiry', '20261130000500_payments',
      '20261130000600_booking_confirmation', '20261130000700_notifications']) {
      const migration = resolve(workspaceRoot, 'packages/database/prisma/migrations', previous, 'migration.sql');
      await pool.query(readFileSync(migration, 'utf8'));
      migrate(`pnpm --filter @ticketflow/database exec prisma migrate resolve --applied ${previous}`);
    }
    const priorBuyer = 'previous-buyer@example.test';
    await pool.query('INSERT INTO users (email_normalized, password_hash) VALUES ($1, $2)', [priorBuyer, 'fixture-only']);
    await pool.query('INSERT INTO venues (name) VALUES ($1)', ['Previous venue']);
    migrate();
    migrate();
    const { rows: customers } = await pool.query('SELECT email_normalized FROM users WHERE email_normalized = $1', [priorBuyer]);
    expect(customers).toEqual([{ email_normalized: priorBuyer }]);
    const { rows: venues } = await pool.query('SELECT name FROM venues');
    expect(venues).toEqual([{ name: 'Previous venue' }]);
    const { rows } = await pool.query(
      'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
    );
    expect(rows).toEqual([
      { migration_name: '20261130000000_baseline' },
      { migration_name: '20261130000100_auth_sessions' },
      { migration_name: '20261130000200_catalog' },
      { migration_name: '20261130000300_reservations' },
      { migration_name: '20261130000400_reservation_expiry' },
      { migration_name: '20261130000500_payments' },
      { migration_name: '20261130000600_booking_confirmation' },
      { migration_name: '20261130000700_notifications' },
      { migration_name: '20261215000900_ticket_check_in' },
      { migration_name: '20261215000950_event_promotion' },
      { migration_name: '20261215001000_sandbox_payment_providers' },
      { migration_name: '20261216000000_ticket_revocations' },
      { migration_name: '20261216010000_event_performers' },
      { migration_name: '20261216020000_event_sales_closure' },
    ]);
  } finally {
    await pool.end();
  }

  const baseUrl = await application.getUrl();
  const ready = await fetch(new URL('/health/ready', baseUrl));
  expect(ready.status).toBe(200);
  await expect(ready.json()).resolves.toEqual({ status: 'ok', database: 'up' });

  await database.stop();
  database = undefined;

  const unavailable = await fetch(new URL('/health/ready', baseUrl));
  expect(unavailable.status).toBe(503);
  await expect(unavailable.json()).resolves.toEqual({
    status: 'unavailable',
    database: 'down',
  });

  const live = await fetch(new URL('/health/live', baseUrl));
  expect(live.status).toBe(200);
  await expect(live.json()).resolves.toEqual({ status: 'ok' });
}, 90_000);
