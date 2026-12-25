require('reflect-metadata');
const { execSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { resolve } = require('node:path');
const { NestFactory } = require('@nestjs/core');
const { PostgreSqlContainer } = require('@testcontainers/postgresql');
const { GenericContainer, Wait } = require('testcontainers');
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const { AppModule } = require('../dist/app.module');
const { hashPassword } = require('../dist/modules/auth/auth-credentials');

const root = resolve(__dirname, '../../..');
const host = '127.0.0.1';
const api = `http://${host}:15417`;
const secret = 'ticketflow-test-only-jwt-signing-secret';
const password = 'browser-fixture-password';
const accounts = [
  ['web-admin@example.test', 'ADMIN'],
  ['web-buyer@example.test', 'BUYER'],
  ['web-other@example.test', 'BUYER'],
];

let database;
let rabbit;
let pool;
let app;
let worker;
let workerExit;
let closing;
const originalFetch = globalThis.fetch;

function close() {
  closing ??= (async () => {
    globalThis.fetch = originalFetch;
    if (worker && worker.exitCode === null) worker.kill();
    await workerExit;
    await Promise.allSettled([app?.close(), pool?.end()]);
    await Promise.allSettled([rabbit?.stop(), database?.stop()]);
  })();
  return closing;
}

async function run() {
  database = await new PostgreSqlContainer('postgres:17-alpine').start();
  rabbit = await new GenericContainer('rabbitmq:4.2-management-alpine')
    .withEnvironment({ RABBITMQ_DEFAULT_USER: 'fixture', RABBITMQ_DEFAULT_PASS: 'fixture-only' })
    .withExposedPorts(5672).withWaitStrategy(Wait.forLogMessage(/Server startup complete/)).start();
  const rabbitUrl = `amqp://fixture:fixture-only@${rabbit.getHost()}:${rabbit.getMappedPort(5672)}`;
  Object.assign(process.env, {
    DATABASE_URL: database.getConnectionUri(),
    APP_ORIGIN: `http://${host}:15418`,
    AUTH_JWT_SECRET: secret,
    SIM_WEBHOOK_SECRET: 'ticketflow-test-only-duplicate-signing-secret',
    DEMO_PAYMENTS_ENABLED: 'true',
    SIM_WEBHOOK_URL: `${api}/api/v1/payments/webhooks/simulator`,
    VNPAY_TMN_CODE: 'TFWEBNCB',
    MOMO_PARTNER_CODE: 'TFWEBMOMO',
    MOMO_ACCESS_KEY: 'browser-access',
    MOMO_SECRET_KEY: 'browser-fixture-momo-key',
    VNPAY_HASH_SECRET: 'ticketflow-browser-test-vnpay-key',
    PAYMENT_SANDBOX_CALLBACK_ORIGIN: 'https://ticketflow-browser-fixture.example.test',
    RESERVATION_SWEEP_INTERVAL_MS: '250',
    AMQP_URL: rabbitUrl,
  });
  delete process.env.REDIS_URL;
  // Intercept only the outbound create call. Checkout and IPN still go through Nest and PostgreSQL.
  globalThis.fetch = async (url, options) => {
    if (String(url) !== 'https://test-payment.momo.vn/v2/gateway/api/create') return originalFetch(url, options);
    const { partnerCode, orderId, requestId, amount, redirectUrl } = JSON.parse(options.body);
    const params = new URLSearchParams({ orderId, redirectUrl, amount: String(amount) });
    return Response.json({ partnerCode, orderId, requestId, amount, responseTime: Date.now(),
      message: 'OK', resultCode: 0, payUrl: `https://test-payment.momo.vn/v2/gateway/pay?${params}` });
  };
  execSync('pnpm db:migrate:deploy', { cwd: root, stdio: 'inherit', timeout: 60_000 });
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const hash = await hashPassword(password);
  const users = [];
  for (const [email, role] of accounts) {
    const { rows: [user] } = await pool.query(
      'INSERT INTO users(email_normalized,password_hash,role) VALUES ($1,$2,$3) RETURNING id', [email, hash, role],
    );
    users.push(user.id);
  }
  const auth = jwt.sign({}, secret, { algorithm: 'HS256', issuer: 'ticketflow', audience: 'ticketflow-api',
    subject: users[0], expiresIn: 900 });

  app = await NestFactory.create(AppModule, { rawBody: true, logger: ['error', 'warn'] });
  const express = app.getHttpAdapter().getInstance();
  express.post('/__web_test/expire/:eventId', async (request, response) => {
    const { rowCount } = await pool.query(
      "UPDATE reservations SET expires_at = clock_timestamp() WHERE event_id = $1 AND status = 'HELD'",
      [request.params.eventId],
    );
    response.json({ rowCount });
  });
  await app.listen(15417, host);

  async function create(path, input) {
    const response = await fetch(`${api}/api/v1${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth}` },
      body: input && JSON.stringify(input),
    });
    if (!response.ok) throw new Error(`Seed failed at ${path} with HTTP ${response.status}`);
    return response.json();
  }

  const fixtures = [
    ['Booking Browser Fixture', 2], ['Race Browser Fixture', 1],
    ['Expiry Browser Fixture', 1], ['VNPAY Browser Fixture', 1], ['Refund Browser Fixture', 1], ['Support Browser Fixture', 2],
    ['Close Sales Browser Fixture', 2], ['MoMo Browser Fixture', 2],
  ];
  for (const [title, seats] of fixtures) {
    const venue = await create('/admin/venues', { name: title });
    await create(`/admin/venues/${venue.id}/seats`, {
      items: Array.from({ length: seats }, (_, index) => ({ section: 'Main', rowLabel: 'A', seatNumber: String(index + 1) })),
    });
    const time = ms => new Date(Date.now() + ms).toISOString();
    const event = await create('/admin/events', {
      venueId: venue.id, title, saleStartsAt: time(-3_600_000), saleEndsAt: time(3_600_000),
      startsAt: time(7_200_000), priceMinor: '150000', currency: 'VND',
    });
    await create(`/admin/events/${event.id}/publish`);
  }

  worker = spawn(process.execPath, [resolve(root, 'apps/worker/dist/main.js')], { stdio: 'inherit' });
  workerExit = once(worker, 'exit');
  workerExit.then(() => { if (!closing) void close().then(() => { process.exitCode = 1; }); });
}

module.exports = async function setupWebFixture() {
  try {
    await run();
    return close;
  } catch (error) {
    await close();
    throw error;
  }
};
