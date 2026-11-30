require('reflect-metadata');
const { execSync } = require('node:child_process');
const { resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { PostgreSqlContainer } = require('@testcontainers/postgresql');
const { Pool } = require('pg');
const request = require('supertest');
const { AppModule } = require('../../dist/app.module');
const { assertResponse } = require('../integration-support/contract.cjs');

const api = '/api/v1';
const adminInput = { email: 'catalog-admin@example.test', password: 'test catalog admin password' };
const initialEnv = {
  DATABASE_URL: process.env.DATABASE_URL,
  APP_ORIGIN: process.env.APP_ORIGIN,
  AUTH_JWT_SECRET: process.env.AUTH_JWT_SECRET,
};
let pg;
let app;
let pool;
let http;
let auth;

beforeAll(async () => {
  pg = await new PostgreSqlContainer('postgres:17-alpine').start();
  process.env.DATABASE_URL = pg.getConnectionUri();
  process.env.APP_ORIGIN = 'http://127.0.0.1:5173';
  process.env.AUTH_JWT_SECRET = 'test-key-for-catalog-integration-suite';
  execSync('pnpm db:migrate:deploy', {
    cwd: resolve(__dirname, '../../../..'), env: { ...process.env }, stdio: 'pipe', timeout: 30_000,
  });
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  http = request(app.getHttpServer());
  pool = new Pool({ connectionString: pg.getConnectionUri() });
  const registration = await http.post(`${api}/auth/register`).send(adminInput).expect(201);
  await pool.query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [registration.body.id]);
  const login = await http.post(`${api}/auth/login`).send(adminInput).expect(200);
  auth = `Bearer ${login.body.accessToken}`;
}, 120_000);

afterAll(async () => {
  try {
    await app?.close();
    await pool?.end();
  } finally {
    for (const [key, value] of Object.entries(initialEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await pg?.stop();
  }
}, 30_000);

function createVenue() {
  return http.post(`${api}/admin/venues`).set('Authorization', auth).send({ name: 'Test hall' }).expect(201);
}

function addSeats(venueId, numbers) {
  const items = numbers.map(seatNumber => ({ section: 'Main', rowLabel: 'A', seatNumber }));
  return http.post(`${api}/admin/venues/${venueId}/seats`).set('Authorization', auth).send({ items });
}

function createEvent(venueId, options = {}) {
  return http.post(`${api}/admin/events`).set('Authorization', auth).send({
    venueId, title: 'Test concert', saleStartsAt: '2030-01-01T10:00:00Z',
    saleEndsAt: '2030-01-01T11:00:00Z', startsAt: '2030-01-01T12:00:00Z',
    priceMinor: '180000', currency: 'VND', ...options,
  });
}

function publish(eventId) {
  return http.post(`${api}/admin/events/${eventId}/publish`).set('Authorization', auth);
}

test('drafts stay hidden and an empty inventory cannot publish', async () => {
  await http.get(`${api}/events`).expect(200, { items: [], nextCursor: null });
  await http.post(`${api}/admin/venues`).send({ name: 'Not authorized' }).expect(401);
  const buyerInput = { ...adminInput, email: 'catalog-buyer@example.test' };
  await http.post(`${api}/auth/register`).send(buyerInput).expect(201);
  const buyer = await http.post(`${api}/auth/login`).send(buyerInput).expect(200);
  await http.post(`${api}/admin/venues`).set('Authorization', `Bearer ${buyer.body.accessToken}`)
    .send({ name: 'Not authorized' }).expect(403);
  const { body: venue } = await createVenue();
  const { body: event } = await createEvent(venue.id).expect(201);
  expect(event.status).toBe('DRAFT');
  await http.get(`${api}/events/${event.id}`).expect(404);
  await http.get(`${api}/events/${event.id}/seats`).expect(404);
  await http.get(`${api}/admin/events/${event.id}`).set('Authorization', auth).expect(200, event);
  const empty = await publish(event.id).expect(409);
  expect(empty.body.code).toBe('EVENT_NOT_PUBLISHABLE');
  await createEvent(venue.id, { priceMinor: '9223372036854775808' }).expect(400);
  await createEvent(venue.id, { saleStartsAt: '2030-01-01T12:00:00Z' }).expect(400);
  await createEvent(randomUUID()).expect(404);
});

test('concurrent publishing writes one immutable snapshot without exposing reservation IDs', async () => {
  const { body: venue } = await createVenue();
  const { body: { items } } = await addSeats(venue.id, ['1', '2']).expect(201);
  const duplicate = await addSeats(venue.id, ['2', '3']).expect(409);
  expect(duplicate.body.code).toBe('DUPLICATE_SEAT');
  const { body: event } = await createEvent(venue.id).expect(201);
  const results = await Promise.all([publish(event.id), publish(event.id)]);
  expect(results.map(response => response.status)).toEqual([200, 200]);
  expect(results[0].body).toEqual(results[1].body);
  expect(results[0].body.status).toBe('PUBLISHED');
  await addSeats(venue.id, ['4']).expect(201);
  const { rows } = await pool.query('SELECT seat_id FROM event_seats WHERE event_id = $1', [event.id]);
  expect(rows.map(row => row.seat_id).sort()).toEqual(items.map(seat => seat.id).sort());
  const { rows: [reservation] } = await pool.query(`INSERT INTO reservations (event_id, user_id, expires_at, total_minor, currency)
    SELECT $1, id, TIMESTAMPTZ '2030-01-01 10:05:00Z', 180000, 'VND' FROM users WHERE email_normalized = $2
    RETURNING id, expires_at`, [event.id, adminInput.email]);
  const reservationId = reservation.id;
  await pool.query('INSERT INTO reservation_items (reservation_id, event_id, seat_id, price_minor) VALUES ($1, $2, $3, $4)',
    [reservationId, event.id, items[0].id, 180000]);
  await pool.query("UPDATE event_seats SET status = 'HELD', reservation_id = $3 WHERE event_id = $1 AND seat_id = $2",
    [event.id, items[0].id, reservationId]);
  const seatMap = await http.get(`${api}/events/${event.id}/seats`).expect(200);
  await assertResponse('catalog.openapi.json', '/events/{eventId}/seats', 'get', seatMap);
  const { body: map } = seatMap;
  expect(map.items).toEqual([
    { ...items[0], status: 'HELD', heldUntil: reservation.expires_at.toISOString() },
    { ...items[1], status: 'AVAILABLE', heldUntil: null },
  ]);
  expect(JSON.stringify(map)).not.toContain(reservationId);
  await http.get(`${api}/events/${event.id}`).expect(200, results[0].body);
});

test('keyset pagination is stable for events with the same start time', async () => {
  const { body: venue } = await createVenue();
  await addSeats(venue.id, ['1']).expect(201);
  const { body: event } = await createEvent(venue.id).expect(201);
  await publish(event.id).expect(200);
  const first = await http.get(`${api}/events`).query({ limit: 1 }).expect(200);
  const second = await http.get(`${api}/events`).query({ limit: 1, cursor: first.body.nextCursor }).expect(200);
  expect(first.body.items).toHaveLength(1);
  expect(second.body.items).toHaveLength(1);
  expect([first.body.items[0].id, second.body.items[0].id]).toEqual(
    [first.body.items[0].id, second.body.items[0].id].sort(),
  );
  expect(first.body.items[0].id).not.toBe(second.body.items[0].id);
  expect(second.body.nextCursor).toBeNull();
  await http.get(`${api}/events`).query({ cursor: 'invalid' }).expect(400);
});

test('a seat from another venue is rejected by the composite foreign keys', async () => {
  const { body: venue } = await createVenue();
  const { body: otherVenue } = await createVenue();
  const { body: { items: [otherSeat] } } = await addSeats(otherVenue.id, ['1']).expect(201);
  const { body: event } = await createEvent(venue.id).expect(201);
  const insert = 'INSERT INTO event_seats (event_id, seat_id, venue_id) VALUES ($1, $2, $3)';
  await expect(pool.query(insert, [event.id, otherSeat.id, venue.id])).rejects.toMatchObject({ code: '23503' });
  await expect(pool.query(insert, [event.id, otherSeat.id, otherVenue.id])).rejects.toMatchObject({ code: '23503' });
});

test('publish rejects an inventory above the configured seat-map limit', async () => {
  const { body: venue } = await createVenue();
  const { body: event } = await createEvent(venue.id).expect(201);
  await pool.query(`INSERT INTO venue_seats (venue_id, section, row_label, seat_number)
    SELECT $1, 'Main', 'A', seat::text FROM generate_series(1, 2001) AS seats(seat)`, [venue.id]);
  const result = await publish(event.id).expect(409);
  expect(result.body.code).toBe('EVENT_NOT_PUBLISHABLE');
  const { rows } = await pool.query('SELECT seat_id FROM event_seats WHERE event_id = $1', [event.id]);
  expect(rows).toEqual([]);
});

test('snapshot insertion failure leaves the event in DRAFT and no inventory committed', async () => {
  const { body: venue } = await createVenue();
  await addSeats(venue.id, ['1', '2']).expect(201);
  const { body: event } = await createEvent(venue.id).expect(201);
  await pool.query(`CREATE SEQUENCE catalog_snapshot_inserts;
    CREATE FUNCTION fail_catalog_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('catalog_snapshot_inserts') > 1 THEN RAISE EXCEPTION 'fixture rejects second seat'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fail_catalog_snapshot BEFORE INSERT ON event_seats
    FOR EACH ROW EXECUTE FUNCTION fail_catalog_snapshot();`);
  try {
    await publish(event.id).expect(500);
    await http.get(`${api}/events/${event.id}`).expect(404);
    const { rows } = await pool.query('SELECT seat_id FROM event_seats WHERE event_id = $1', [event.id]);
    expect(rows).toEqual([]);
  } finally {
    await pool.query('DROP TRIGGER fail_catalog_snapshot ON event_seats; DROP FUNCTION fail_catalog_snapshot(); DROP SEQUENCE catalog_snapshot_inserts');
  }
  await publish(event.id).expect(200);
});
