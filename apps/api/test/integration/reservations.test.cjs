require('reflect-metadata');
const { execSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { resolve } = require('node:path');
const { createHmac, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { NestFactory } = require('@nestjs/core');
const { PostgreSqlContainer } = require('@testcontainers/postgresql');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const request = require('supertest');
const { AppModule } = require('../../dist/app.module');

const api = '/api/v1';
const secret = 'test-key-for-reservation-integration-suite';
const initialEnv = {
  DATABASE_URL: process.env.DATABASE_URL,
  APP_ORIGIN: process.env.APP_ORIGIN,
  AUTH_JWT_SECRET: process.env.AUTH_JWT_SECRET,
  DEMO_PAYMENTS_ENABLED: process.env.DEMO_PAYMENTS_ENABLED,
};
let pg;
let app;
let pool;
let http;
let admin;
let buyers;

beforeAll(async () => {
  pg = await new PostgreSqlContainer('postgres:17-alpine').start();
  process.env.DATABASE_URL = pg.getConnectionUri();
  process.env.APP_ORIGIN = 'http://127.0.0.1:5173';
  process.env.AUTH_JWT_SECRET = secret;
  process.env.DEMO_PAYMENTS_ENABLED = 'false';
  execSync('pnpm db:migrate:deploy', {
    cwd: resolve(__dirname, '../../../..'), env: { ...process.env }, stdio: 'pipe', timeout: 30_000,
  });
  pool = new Pool({ connectionString: pg.getConnectionUri() });
  const { rows } = await pool.query(`INSERT INTO users (email_normalized, password_hash)
    SELECT 'race-' || buyer || '@example.test', 'fixture-only' FROM generate_series(1, 50) AS users(buyer)
    RETURNING id`);
  buyers = rows.map(({ id }) => ({ id, token: authToken(id) }));
  const { rows: [administrator] } = await pool.query(`INSERT INTO users(email_normalized,password_hash,role)
    VALUES ('hold-admin@example.test','fixture-only','ADMIN') RETURNING id`);
  admin = authToken(administrator.id);
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  app.use((incoming, outgoing, next) => {
    if (incoming.headers['x-ticketflow-test-drop'] === 'yes') {
      outgoing.json = () => {
        incoming.socket.destroy();
        return outgoing;
      };
    }
    next();
  });
  await app.listen(0, '127.0.0.1');
  http = request(app.getHttpServer());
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

function authToken(id) {
  return `Bearer ${jwt.sign({}, secret, { algorithm: 'HS256', issuer: 'ticketflow', audience: 'ticketflow-api', subject: id, expiresIn: 900 })}`;
}

async function fixture(seatCount = 3, { venueId, closed = false } = {}) {
  let seats;
  if (!venueId) {
    const { body: venue } = await http.post(`${api}/admin/venues`).set('Authorization', admin)
      .send({ name: 'Reservation test hall' }).expect(201);
    venueId = venue.id;
    const { body: { items } } = await http.post(`${api}/admin/venues/${venueId}/seats`)
      .set('Authorization', admin).send({
        items: Array.from({ length: seatCount }, (_, index) => ({
          section: 'Main', rowLabel: 'A', seatNumber: String(index + 1),
        })),
      }).expect(201);
    seats = items.map(item => item.id);
  }
  const time = offset => new Date(Date.now() + offset).toISOString();
  const { body: event } = await http.post(`${api}/admin/events`).set('Authorization', admin).send({
    venueId, title: 'Reservation test concert', saleStartsAt: time(-3_600_000),
    saleEndsAt: time(closed ? -1_000 : 3_600_000), startsAt: time(7_200_000),
    priceMinor: '150000', currency: 'VND',
  }).expect(201);
  await http.post(`${api}/admin/events/${event.id}/publish`).set('Authorization', admin).expect(200);
  return { event, seats, venueId };
}

function hold(eventId, seatIds, buyer = buyers[0], key = randomUUID()) {
  return http.post(`${api}/events/${eventId}/reservations`).set('Authorization', buyer.token)
    .set('Idempotency-Key', key).send({ seatIds });
}

function cancel(id, buyer = buyers[0]) {
  return http.post(`${api}/reservations/${id}/cancel`).set('Authorization', buyer.token);
}

function checkout(id, buyer = buyers[0], key = randomUUID()) {
  return http.post(`${api}/reservations/${id}/checkout`).set('Authorization', buyer.token).set('Idempotency-Key', key);
}

function simulate(id, body, buyer = buyers[0]) {
  return http.post(`${api}/demo/payments/${id}/result`).set('Authorization', buyer.token).send(body);
}

test('checkout serializes different keys, scopes reads and retains idempotency response', async () => {
  const { event, seats } = await fixture(2);
  const { body: reservation } = await hold(event.id, seats).expect(201);
  const key = randomUUID();
  await checkout(reservation.id, buyers[1]).expect(404);
  const [{ body: first }, { body: second }] = await Promise.all([
    checkout(reservation.id, buyers[0], key).expect(200),
    checkout(reservation.id).send({}).expect(200),
  ]);
  expect(first).toEqual(second);
  expect(first).toMatchObject({ reservationId: reservation.id, amountMinor: '300000', status: 'PENDING' });
  const { rows } = await pool.query('SELECT id FROM payments WHERE reservation_id = $1', [reservation.id]);
  expect(rows).toEqual([{ id: first.id }]);
  await http.get(`${api}/payments/${first.id}`).set('Authorization', buyers[1].token).expect(404);
  await pool.query("UPDATE payments SET status = 'FAILED' WHERE id = $1", [first.id]);
  await http.get(`${api}/payments/${first.id}`).set('Authorization', buyers[0].token)
    .expect(200, { ...first, status: 'FAILED' });
  await checkout(reservation.id, buyers[0], key).expect(200, first);
  const failed = await checkout(reservation.id).expect(409);
  expect(failed.body.code).toBe('PAYMENT_FAILED');
  const { event: otherEvent, seats: otherSeats } = await fixture(1);
  const { body: otherReservation } = await hold(otherEvent.id, otherSeats).expect(201);
  const mismatch = await checkout(otherReservation.id, buyers[0], key).expect(409);
  expect(mismatch.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  await pool.query('UPDATE reservations SET expires_at = clock_timestamp() WHERE id = $1', [otherReservation.id]);
  const expired = await checkout(otherReservation.id).expect(409);
  expect(expired.body.code).toBe('HOLD_EXPIRED');
});

test('simulator flag, ownership and result replay with canonical delay', async () => {
  const { event, seats } = await fixture(1);
  const { body: reservation } = await hold(event.id, seats).expect(201);
  const { body: payment } = await checkout(reservation.id).expect(200);
  const input = { result: 'FAILED', delaySeconds: 600 };
  await simulate(payment.id, input).expect(404);
  process.env.DEMO_PAYMENTS_ENABLED = 'true';
  try {
    await simulate(payment.id, input, buyers[1]).expect(404);
    await simulate(payment.id, { ...input, delaySeconds: 601 }).expect(400);
    const [{ body: first }, { body: second }] = await Promise.all([
      simulate(payment.id, input).expect(202), simulate(payment.id, input).expect(202),
    ]);
    expect(second).toEqual(first);
    const changed = await simulate(payment.id, { ...input, delaySeconds: 1 }).expect(409);
    expect(changed.body.code).toBe('RESULT_ALREADY_SET');
    const { rows: [scheduled] } = await pool.query(`SELECT
      EXTRACT(EPOCH FROM occurred_at - statement_timestamp())::int AS remaining, result
      FROM simulator_results WHERE provider_event_id = $1`, [first.eventId]);
    expect(scheduled.result).toBe('FAILED');
    expect(scheduled.remaining).toBeGreaterThan(580);
  } finally {
    process.env.DEMO_PAYMENTS_ENABLED = 'false';
  }
});

test('worker retries a signed simulator callback using the same event and raw body', async () => {
  const { event, seats } = await fixture(1);
  const { body: reservation } = await hold(event.id, seats).expect(201);
  const { body: payment } = await checkout(reservation.id).expect(200);
  const callbackSecret = 'a-fixture-only-simulator-signing-key';
  const deliveries = [];
  const receiver = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    deliveries.push({ headers: incoming.headers, body: Buffer.concat(chunks), url: incoming.url });
    outgoing.writeHead(deliveries.length === 1 ? 503 : 200).end();
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  let worker;
  let exited;
  process.env.DEMO_PAYMENTS_ENABLED = 'true';
  try {
    const { body: result } = await simulate(payment.id, { result: 'SUCCEEDED' }).expect(202);
    await simulate(payment.id, { result: 'SUCCEEDED', delaySeconds: 0 }).expect(202, result);
    worker = spawn(process.execPath, [resolve(__dirname, '../../../worker/dist/main.js')], {
      env: {
        ...process.env, SIM_WEBHOOK_SECRET: callbackSecret,
        SIM_WEBHOOK_URL: `http://127.0.0.1:${receiver.address().port}/api/v1/payments/webhooks/simulator`,
      },
      stdio: 'ignore',
    });
    exited = once(worker, 'close');
    let delivered;
    for (let i = 0; i < 120; i += 1) {
      const { rows: [row] } = await pool.query(
        'SELECT delivered_at, delivery_attempts FROM simulator_results WHERE provider_event_id = $1', [result.eventId],
      );
      if (row.delivered_at) {
        delivered = row;
        break;
      }
      await delay(100);
    }
    expect(delivered?.delivery_attempts).toBe(2);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0].body.equals(deliveries[1].body)).toBe(true);
    expect(deliveries[0].headers['x-sim-timestamp']).not.toBe(deliveries[1].headers['x-sim-timestamp']);
    for (const call of deliveries) {
      expect(call.url).toBe('/api/v1/payments/webhooks/simulator');
      const timestamp = call.headers['x-sim-timestamp'];
      const expected = createHmac('sha256', callbackSecret).update(`${timestamp}.`).update(call.body).digest('hex');
      expect(call.headers['x-sim-signature']).toBe(expected);
      expect(JSON.parse(call.body)).toMatchObject({
        eventId: result.eventId, status: 'SUCCEEDED', amountMinor: payment.amountMinor, currency: payment.currency,
      });
    }
  } finally {
    process.env.DEMO_PAYMENTS_ENABLED = 'false';
    worker?.kill();
    await exited;
    await new Promise((resolve, reject) => receiver.close(error => error ? reject(error) : resolve()));
  }
}, 20_000);

test('only the owner cancels a hold, and repeated cancellation preserves a new hold', async () => {
  const { event, seats } = await fixture(2);
  const { body: original } = await hold(event.id, seats).expect(201);
  await cancel(original.id, buyers[1]).expect(404);
  const { body: cancelled } = await cancel(original.id).expect(200);
  expect(cancelled).toMatchObject({ id: original.id, status: 'CANCELLED', seatIds: [...seats].sort() });
  const { body: next } = await hold(event.id, seats, buyers[1]).expect(201);
  await cancel(original.id).expect(200);
  const { rows } = await pool.query('SELECT DISTINCT status, reservation_id FROM event_seats WHERE event_id = $1', [event.id]);
  expect(rows).toEqual([{ status: 'HELD', reservation_id: next.id }]);
});

test('cancelling at or after expiry commits the release and returns HOLD_EXPIRED', async () => {
  const { event, seats } = await fixture(1);
  const { body } = await hold(event.id, seats).expect(201);
  await pool.query('UPDATE reservations SET expires_at = clock_timestamp() WHERE id = $1', [body.id]);
  const expired = await cancel(body.id).expect(409).expect('Content-Type', /problem\+json/);
  expect(expired.body.code).toBe('HOLD_EXPIRED');
  const replay = await cancel(body.id).expect(409);
  expect(replay.body.code).toBe('HOLD_EXPIRED');
  await hold(event.id, seats, buyers[1]).expect(201);
});

test('sweep includes an exact deadline and competing sweeps recover the claim from a terminated session', async () => {
  const { event, seats } = await fixture(2);
  const { body: first } = await hold(event.id, [seats[0]]).expect(201);
  const { body: second } = await hold(event.id, [seats[1]]).expect(201);
  const claimant = await pool.connect();
  let disconnected = false;
  claimant.on('error', () => {});
  try {
    await claimant.query('BEGIN');
    await claimant.query("SELECT set_config('ticketflow.test_reservation', $1, true)", [first.id]);
    // The cutoff and expires_at are exactly equal within this top-level statement.
    await claimant.query(`DO $$
      DECLARE target uuid := current_setting('ticketflow.test_reservation')::uuid;
      BEGIN
        UPDATE reservations SET expires_at = statement_timestamp() WHERE id = target;
        IF expire_next_reservation() IS DISTINCT FROM target THEN
            RAISE EXCEPTION 'Expected the exact deadline to be eligible';
        END IF;
      END $$`);
    await pool.query('UPDATE reservations SET expires_at = clock_timestamp() WHERE id = $1', [second.id]);
    const { rows: [independent] } = await pool.query('SELECT expire_next_reservation() AS id');
    expect(independent.id).toBe(second.id);
    const { rows: [stillHeld] } = await pool.query('SELECT status FROM event_seats WHERE event_id = $1 AND seat_id = $2', [event.id, seats[0]]);
    expect(stillHeld.status).toBe('HELD');
    const { rows: [{ pid }] } = await claimant.query('SELECT pg_backend_pid() AS pid');
    const { rows: [{ terminated }] } = await pool.query('SELECT pg_terminate_backend($1, 5000) AS terminated', [pid]);
    disconnected = true;
    expect(terminated).toBe(true);
  } finally {
    if (!disconnected) await claimant.query('ROLLBACK');
    claimant.release(disconnected);
  }
  await pool.query('UPDATE reservations SET expires_at = clock_timestamp() WHERE id = $1', [first.id]);
  const attempts = await Promise.all(Array.from({ length: 2 }, () => pool.query('SELECT expire_next_reservation() AS id')));
  expect(attempts.flatMap(result => result.rows.map(row => row.id)).filter(Boolean)).toEqual([first.id]);
  await hold(event.id, seats, buyers[2]).expect(201);
});

test('sweeper catches backlog after restart and retries inventory lock contention', async () => {
  const { event, seats } = await fixture(1);
  const { body } = await hold(event.id, seats).expect(201);
  const blocker = await pool.connect();
  let worker;
  let exited;
  let output = '';
  try {
    await pool.query('UPDATE reservations SET expires_at = clock_timestamp() WHERE id = $1', [body.id]);
    await blocker.query('BEGIN');
    await blocker.query('SELECT seat_id FROM event_seats WHERE event_id = $1 FOR UPDATE', [event.id]);
    worker = spawn(process.execPath, [resolve(__dirname, '../../../worker/dist/main.js')], {
      env: { ...process.env, RESERVATION_SWEEP_INTERVAL_MS: '50' },
    });
    exited = once(worker, 'close');
    worker.stdout.on('data', data => { output += String(data); });
    worker.stderr.on('data', data => { output += String(data); });
    for (let i = 0; !output.includes('Reservation sweep failed') && i < 250; i += 1) await delay(20);
    expect(output).toContain('Reservation sweep failed');
    await blocker.query('ROLLBACK');
    let status;
    for (let i = 0; i < 250; i += 1) {
      const { rows: [reservation] } = await pool.query('SELECT status FROM reservations WHERE id = $1', [body.id]);
      status = reservation.status;
      if (status === 'EXPIRED') break;
      await delay(20);
    }
    expect(status).toBe('EXPIRED');
    await hold(event.id, seats, buyers[1]).expect(201);
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    worker?.kill();
    await exited;
  }
}, 20_000);

test('only one of fifty buyers holds the same seat and it has a matching item', async () => {
  const { event, seats } = await fixture(1);
  const results = await Promise.all(buyers.map(buyer => hold(event.id, seats, buyer)));
  expect(results.filter(result => result.status === 201)).toHaveLength(1);
  expect(results.filter(result => result.status === 409 && result.body.code === 'SEAT_UNAVAILABLE')).toHaveLength(49);
  const winner = results.find(result => result.status === 201);
  expect(winner.headers.location).toBe(`${api}/reservations/${winner.body.id}`);
  const { rows } = await pool.query(`SELECT inventory.status, inventory.reservation_id, item.seat_id
    FROM event_seats inventory
    JOIN reservation_items item ON (item.reservation_id, item.seat_id) = (inventory.reservation_id, inventory.seat_id)
    WHERE inventory.event_id = $1`, [event.id]);
  expect(rows).toEqual([{ status: 'HELD', reservation_id: winner.body.id, seat_id: seats[0] }]);
  expect(Date.parse(winner.body.expiresAt) - Date.parse(winner.body.serverTime)).toBe(300_000);
}, 25_000);

test('overlapping multi-seat requests are atomic and do not affect another event', async () => {
  const { event, seats, venueId } = await fixture(3);
  const results = await Promise.all([hold(event.id, seats.slice(0, 2)), hold(event.id, seats.slice(1), buyers[1])]);
  expect(results.map(result => result.status).sort()).toEqual([201, 409]);
  const { rows } = await pool.query('SELECT status FROM event_seats WHERE event_id = $1', [event.id]);
  expect(rows.map(row => row.status).sort()).toEqual(['AVAILABLE', 'HELD', 'HELD']);
  const winner = results.find(result => result.status === 201);
  const freeSeat = seats.find(seat => !winner.body.seatIds.includes(seat));
  await expect(pool.query(
    "UPDATE event_seats SET status = 'HELD', reservation_id = $3 WHERE event_id = $1 AND seat_id = $2",
    [event.id, freeSeat, winner.body.id],
  )).rejects.toMatchObject({ code: '23503', constraint: 'event_seats_held_item_fkey' });
  const { event: other } = await fixture(3, { venueId });
  const created = await hold(other.id, seats.slice(0, 2), buyers[1]).expect(201);
  expect(created.body.totalMinor).toBe('300000');
  const detail = await http.get(`${api}/reservations/${created.body.id}`).set('Authorization', buyers[1].token).expect(200);
  expect(detail.body.seatIds).toEqual(seats.slice(0, 2).sort());
  await http.get(`${api}/reservations/${created.body.id}`).set('Authorization', buyers[0].token).expect(404);
});

test('an idempotency key normalizes seat order, replays the snapshot, and rejects changed input', async () => {
  const { event, seats } = await fixture(3);
  const key = randomUUID();
  const results = await Promise.all([
    hold(event.id, seats.slice(0, 2), buyers[0], key),
    hold(event.id, [seats[1], seats[0].toUpperCase()], buyers[0], key),
  ]);
  expect(results.map(result => result.status)).toEqual([201, 201]);
  expect(results[0].body).toEqual(results[1].body);
  const changed = await hold(event.id, [seats[2]], buyers[0], key).expect(409);
  expect(changed.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
  await hold(event.id, [seats[2]], buyers[1], key).expect(201);
});

test('a dropped response after commit can be retried without creating another hold', async () => {
  const { event, seats } = await fixture(1);
  const key = randomUUID();
  await expect(hold(event.id, seats, buyers[0], key).set('x-ticketflow-test-drop', 'yes')).rejects.toThrow();
  const { rows } = await pool.query('SELECT id FROM reservations WHERE event_id = $1', [event.id]);
  expect(rows).toHaveLength(1);
  const retry = await hold(event.id, seats, buyers[0], key).expect(201);
  expect(retry.body.id).toBe(rows[0].id);
});

test('an expired idempotency key may be reused without changing its original reservation', async () => {
  const { event, seats } = await fixture(2);
  const key = randomUUID();
  const original = await hold(event.id, [seats[0]], buyers[0], key).expect(201);
  await pool.query("UPDATE idempotency_keys SET expires_at = clock_timestamp() - INTERVAL '1 second' WHERE user_id = $1 AND key = $2",
    [buyers[0].id, key]);
  const newer = await hold(event.id, [seats[1]], buyers[0], key).expect(201);
  expect(newer.body.id).not.toBe(original.body.id);
  const replay = await hold(event.id, [seats[1]], buyers[0], key).expect(201);
  expect(replay.body).toEqual(newer.body);
  const originalRead = await http.get(`${api}/reservations/${original.body.id}`).set('Authorization', buyers[0].token).expect(200);
  expect(originalRead.body.seatIds).toEqual([seats[0]]);
});

test('invalid holds and closed sales leave no idempotency row or reservation', async () => {
  const { event, seats } = await fixture(1, { closed: true });
  const key = randomUUID();
  await hold(event.id, [seats[0], seats[0].toUpperCase()], buyers[0], key).expect(400);
  await hold(event.id, Array.from({ length: 5 }, () => randomUUID()), buyers[0], key).expect(400);
  await http.post(`${api}/events/${event.id}/reservations`).set('Authorization', buyers[0].token)
    .send({ seatIds: seats }).expect(400);
  const response = await hold(event.id, seats, buyers[0], key).expect(409);
  expect(response.body.code).toBe('SALE_CLOSED');
  const { rows } = await pool.query('SELECT key FROM idempotency_keys WHERE key = $1', [key]);
  expect(rows).toEqual([]);
});
