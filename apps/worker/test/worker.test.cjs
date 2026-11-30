require('reflect-metadata');
const { ReservationSweeper } = require('../dist/reservation-sweeper');

test('worker refuses to run without a database URL', () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    expect(() => new ReservationSweeper().onModuleInit()).toThrow('DATABASE_URL is required');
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
    expect(() => new ReservationSweeper().onModuleInit()).toThrow('RESERVATION_SWEEP_INTERVAL_MS');
  } finally {
    if (database === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = database;
    if (interval === undefined) delete process.env.RESERVATION_SWEEP_INTERVAL_MS;
    else process.env.RESERVATION_SWEEP_INTERVAL_MS = interval;
  }
});
