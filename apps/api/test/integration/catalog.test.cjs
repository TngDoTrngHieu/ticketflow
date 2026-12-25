require('reflect-metadata');
const { execSync } = require('node:child_process');
const { resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { PostgreSqlContainer } = require('@testcontainers/postgresql');
const { Pool } = require('pg');
const request = require('supertest');
const { AppModule } = require('../../dist/app.module');
const { CatalogService } = require('../../dist/modules/catalog/catalog.service');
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

beforeEach(async () => {
  // Keep the admin session but isolate each test's public catalog in the disposable database.
  await pool.query('TRUNCATE venues CASCADE');
});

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

test('RAG ranks published events beyond the first twelve and excludes draft context', async () => {
  const catalog = app.get(CatalogService);
  const { body: venue } = await createVenue();
  await addSeats(venue.id, ['1', '2']).expect(201);
  for (let i = 0; i < 12; i++) {
    const { body } = await createEvent(venue.id, { title: `Show ${i}` }).expect(201);
    await publish(body.id).expect(200);
  }
  const input = { title: 'Đêm Ánh Trăng', performers: 'Nguyễn Hồng', startsAt: '2031-05-01T12:00:00Z' };
  const { body: draft } = await createEvent(venue.id, input).expect(201);
  const { body: live } = await createEvent(venue.id, input).expect(201);
  await publish(live.id).expect(200);
  expect(await catalog.supportEvents([], [], true)).toHaveLength(4);
  const events = await catalog.supportEvents([draft.id], ['dem', 'anh', 'trang'], false);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ title: input.title, availableSeats: 2, priceMinor: '180000' });
  expect(events[0].startsAt).toBeInstanceOf(Date);
  expect(await catalog.supportEvents([], ['nguyen', 'hong'], false)).toEqual(events);
  expect(await catalog.supportEvents([draft.id], [], false)).toEqual([]);
  expect(await catalog.supportEvents([], [], false, [draft.id])).toEqual([]);
  expect(await catalog.supportEvents([], [], false, [live.id])).toEqual(events);
  expect((await catalog.supportDocuments()).some(doc => doc.id === draft.id)).toBe(false);
  expect(await catalog.supportEvents([live.id], [], false)).toEqual(events);
  expect(await catalog.supportEvents([], ['unknown'], false)).toEqual([]);
});

test('admin removes unused seats and publish serializes with seat deletion', async () => {
  const { body: venue } = await createVenue();
  const { body: { items: [removed, racing, retained] } } = await addSeats(venue.id, ['1', '2', '3']).expect(201);
  const path = seat => `${api}/admin/venues/${venue.id}/seats/${seat.id}`;
  const remove = seat => http.delete(path(seat)).set('Authorization', auth);
  await http.delete(path(removed)).expect(401);
  await remove(removed).expect(204, '');
  await remove(removed).expect(404);

  const { body: event } = await createEvent(venue.id).expect(201);
  const [deletion] = await Promise.all([remove(racing), publish(event.id).expect(200)]);
  expect([204, 409]).toContain(deletion.status);
  const { body: seatMap } = await http.get(`${api}/events/${event.id}/seats`).expect(200);
  expect(seatMap.items.map(item => item.id)).toEqual(deletion.status === 204 ? [retained.id] : [racing.id, retained.id]);
  const blocked = await remove(retained).expect(409).expect(({ body }) => expect(body.code).toBe('SEAT_IN_USE'));
  await assertResponse('catalog.openapi.json', '/admin/venues/{venueId}/seats/{seatId}', 'delete', blocked);
});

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

test('admin can reopen a venue, page its seats and events, and edit only drafts', async () => {
  const { body: venue } = await createVenue();
  await addSeats(venue.id, ['1', '2']).expect(201);
  const get = path => http.get(`${api}${path}`).set('Authorization', auth);
  const { body: venues } = await get('/admin/venues').expect(200);
  expect(venues.items).toContainEqual({ ...venue, seatCount: 2 });
  const seatPath = `/admin/venues/${venue.id}/seats`;
  const seats = await get(`${seatPath}?limit=1`).expect(200);
  await assertResponse('catalog.openapi.json', '/admin/venues/{venueId}/seats', 'get', seats);
  expect(seats.body.items[0].seatNumber).toBe('1');
  const next = await get(`${seatPath}?limit=1&cursor=${seats.body.nextCursor}`).expect(200);
  expect(next.body.items[0].seatNumber).toBe('2');
  expect(next.body.nextCursor).toBeNull();
  await get(`${seatPath}?limit=101`).expect(400);

  const { body: draft } = await createEvent(venue.id).expect(201);
  const layout = await get(`/admin/venues/${venue.id}/events`).expect(200);
  expect(layout.body.items).toEqual([draft]);
  const { id, title, status, venueId, saleStartsAt, saleEndsAt, startsAt, priceMinor, currency } = draft;
  const details = { saleStartsAt, saleEndsAt, startsAt, priceMinor, currency };
  const update = fields => http.put(`${api}/admin/events/${id}`).set('Authorization', auth).send(fields);
  await update({ ...details, title, venueId }).expect(400);
  const edited = await update({ ...details, title: 'Revised concert', priceMinor: '210000' }).expect(200);
  await assertResponse('catalog.openapi.json', '/admin/events/{eventId}', 'put', edited);
  expect(edited.body).toMatchObject({ id, status, venueId, title: 'Revised concert', priceMinor: '210000' });
  const race = await Promise.all([update({ ...details, title: 'Final concert' }), publish(id)]);
  expect([200, 409]).toContain(race[0].status);
  expect(race[1].status).toBe(200);
  expect(race[1].body.title).toBe(race[0].status === 200 ? 'Final concert' : 'Revised concert');
  await update({ ...details, title: 'Unpublished change' }).expect(409)
    .expect(({ body }) => expect(body.code).toBe('EVENT_ALREADY_PUBLISHED'));
  await http.get(`${api}/admin/venues/${venue.id}/events`).expect(401);
  const buyer = { ...adminInput, email: 'catalog-management-buyer@example.test' };
  await http.post(`${api}/auth/register`).send(buyer).expect(201);
  const login = await http.post(`${api}/auth/login`).send(buyer).expect(200);
  await http.put(`${api}/admin/events/${id}`).set('Authorization', `Bearer ${login.body.accessToken}`)
    .send({ ...details, title }).expect(403);
});

test('keyset pagination is stable for events with the same start time', async () => {
  const { body: venue } = await createVenue();
  await addSeats(venue.id, ['1']).expect(201);
  const { body: event } = await createEvent(venue.id).expect(201);
  await publish(event.id).expect(200);
  const { body: other } = await createEvent(venue.id).expect(201);
  await publish(other.id).expect(200);
  const first = await http.get(`${api}/events`).query({ limit: 1 }).expect(200);
  const second = await http.get(`${api}/events`).query({ limit: 1, cursor: first.body.nextCursor }).expect(200);
  expect(first.body.items).toHaveLength(1);
  expect(second.body.items).toHaveLength(1);
  expect([first.body.items[0].id, second.body.items[0].id]).toEqual(
    [event.id, other.id].sort(),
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

test('admin publishes performer introductions and updates them without changing published sale settings', async () => {
  const { body: venue } = await createVenue();
  await addSeats(venue.id, ['1']).expect(201);
  const { body: event } = await createEvent(venue.id, {
    description: 'Giới thiệu bản nháp', performers: 'Ca sĩ A · Khách mời của chương trình',
  }).expect(201);
  expect(event.performers).toContain('Ca sĩ A');
  const moneyAndDates = { priceMinor: event.priceMinor, saleStartsAt: event.saleStartsAt,
    saleEndsAt: event.saleEndsAt, startsAt: event.startsAt };
  const path = `${api}/admin/events/${event.id}/promotion`;
  await http.put(path).send({ description: '', performers: '' }).expect(401);
  const buyerInput = { email: 'event-promotion-buyer@example.test', password: adminInput.password };
  await http.post(`${api}/auth/register`).send(buyerInput).expect(201);
  const buyer = await http.post(`${api}/auth/login`).send(buyerInput).expect(200);
  await http.put(path).set('Authorization', `Bearer ${buyer.body.accessToken}`)
    .send({ description: '', performers: '' }).expect(403);
  await publish(event.id).expect(200);
  await http.get(`${api}/events/${event.id}`).expect(200)
    .expect(({ body }) => expect(body.performers).toBe(event.performers));
  const promotion = { description: 'Đêm nhạc có phần trình diễn acoustic.',
    performers: 'Ca sĩ A · Hát acoustic\nCa sĩ B · Khách mời' };
  await http.put(path).set('Authorization', auth).send({ ...promotion, priceMinor: '1' }).expect(400);
  await http.put(path).set('Authorization', auth).send({ ...promotion, performers: 'a'.repeat(1201) }).expect(400);
  const saved = await http.put(path).set('Authorization', auth).send(promotion).expect(200);
  await assertResponse('catalog.openapi.json', '/admin/events/{eventId}/promotion', 'put', saved);
  await http.get(`${api}/events/${event.id}`).expect(200)
    .expect(({ body }) => expect(body).toMatchObject({ ...moneyAndDates, ...promotion, status: 'PUBLISHED' }));
  await http.put(path).set('Authorization', auth).send({ ...promotion, performers: '' }).expect(200);
  await http.get(`${api}/events/${event.id}`).expect(200)
    .expect(({ body }) => expect(body.performers).toBe(''));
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
