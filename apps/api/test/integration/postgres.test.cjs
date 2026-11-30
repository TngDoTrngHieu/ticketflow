require('reflect-metadata');
const { execSync } = require('node:child_process');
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

test('deploys the baseline once and reports readiness independently of liveness', async () => {
  const migrate = () =>
    execSync('pnpm db:migrate:deploy', {
      cwd: workspaceRoot,
      env: { ...process.env, DATABASE_URL: database.getConnectionUri() },
      stdio: 'pipe',
      timeout: 20_000,
    });

  migrate();
  migrate();
  const pool = new Pool({ connectionString: database.getConnectionUri() });
  try {
    const { rows } = await pool.query(
      'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    );
    expect(rows).toEqual([{ migration_name: '20261130000000_baseline' }]);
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
