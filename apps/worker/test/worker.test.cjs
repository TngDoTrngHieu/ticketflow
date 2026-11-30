require('reflect-metadata');
const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');
const { ReservationSweeper } = require('../dist/reservation-sweeper');

test('worker refuses to run without a database URL', () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    expect(() => new ReservationSweeper({}).onModuleInit()).toThrow('DATABASE_URL is required');
  } finally {
    if (saved !== undefined) process.env.DATABASE_URL = saved;
  }
});

test('worker validates the polling interval at startup', () => {
  const database = process.env.DATABASE_URL;
  const interval = process.env.RESERVATION_SWEEP_INTERVAL_MS;
  process.env.DATABASE_URL = 'postgres://example.invalid/ticketflow';
  process.env.RESERVATION_SWEEP_INTERVAL_MS = '0';
  try {
    expect(() => new ReservationSweeper({}).onModuleInit()).toThrow('RESERVATION_SWEEP_INTERVAL_MS');
  } finally {
    if (database === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = database;
    if (interval === undefined) delete process.env.RESERVATION_SWEEP_INTERVAL_MS;
    else process.env.RESERVATION_SWEEP_INTERVAL_MS = interval;
  }
});

test('misconfigured demo delivery exits the worker even if the sweeper has started', () => {
  const worker = spawnSync(process.execPath, [resolve(__dirname, '../dist/main.js')], {
    env: {
      ...process.env, DATABASE_URL: 'postgres://127.0.0.1:9/ticketflow',
      DEMO_PAYMENTS_ENABLED: 'true', SIM_WEBHOOK_SECRET: '', RESERVATION_SWEEP_INTERVAL_MS: '50',
    },
    encoding: 'utf8',
    timeout: 5000,
  });
  expect(worker.error).toBeUndefined();
  expect(worker.status).toBe(1);
  expect(worker.stderr).toContain('Demo delivery requires');
});
