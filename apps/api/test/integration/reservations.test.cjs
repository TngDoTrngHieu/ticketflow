require('reflect-metadata');
const { execSync, spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { resolve } = require('node:path');
const { createHash, createHmac, randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { createServer: createTcpServer, connect: connectTcp } = require('node:net');
const { NestFactory } = require('@nestjs/core');
const { PostgreSqlContainer } = require('@testcontainers/postgresql');
const { GenericContainer, Wait } = require('testcontainers');
const { connect: connectAmqp } = require('amqplib');
const { createClient: createRedisClient } = require('@redis/client');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const request = require('supertest');
const { AppModule } = require('../../dist/app.module');
const { assertResponse } = require('../integration-support/contract.cjs');
const brokerTools = require('../../../worker/dist/notification-broker');
const { recordNotification } = require('../../../worker/dist/notification-store');

const api = '/api/v1';
const secret = 'test-key-for-reservation-integration-suite';
const signingKey = 'fixture-key-for-booking-integration';
const initialEnv = {
  DATABASE_URL: process.env.DATABASE_URL,
  APP_ORIGIN: process.env.APP_ORIGIN,
  AUTH_JWT_SECRET: process.env.AUTH_JWT_SECRET,
  DEMO_PAYMENTS_ENABLED: process.env.DEMO_PAYMENTS_ENABLED,
  SIM_WEBHOOK_SECRET: process.env.SIM_WEBHOOK_SECRET,
  AMQP_URL: process.env.AMQP_URL,
  REDIS_URL: process.env.REDIS_URL,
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
  process.env.SIM_WEBHOOK_SECRET = signingKey;
  delete process.env.AMQP_URL;
  delete process.env.REDIS_URL;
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
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false, rawBody: true });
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
    if (pool) {
      const check = readFileSync(resolve(__dirname, '../../../../packages/database/queries/booking-invariants.sql'), 'utf8');
      const { rows } = await pool.query(check);
      expect(rows).toEqual([]);
    }
  } finally {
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
  }
}, 30_000);

function authToken(id) {
  return `Bearer ${jwt.sign({}, secret, { algorithm: 'HS256', issuer: 'ticketflow', audience: 'ticketflow-api', subject: id, expiresIn: 900 })}`;
}

async function fixture(seatCount = 3, { venueId, closed = false, publish = true } = {}) {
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
  if (publish) await http.post(`${api}/admin/events/${event.id}/publish`).set('Authorization', admin).expect(200);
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

async function paymentFixture(seatCount = 2, buyer = buyers[0]) {
  const { event, seats } = await fixture(seatCount);
  const { body: reservation } = await hold(event.id, seats, buyer).expect(201);
  const { body: payment } = await checkout(reservation.id, buyer).expect(200);
  const { rows: [{ provider_ref: providerRef }] } = await pool.query('SELECT provider_ref FROM payments WHERE id = $1', [payment.id]);
  return { event, seats, reservation, payment, payload: {
    eventId: randomUUID(), providerRef, status: 'SUCCEEDED',
    amountMinor: payment.amountMinor, currency: payment.currency, occurredAt: new Date().toISOString(),
  } };
}

function callback(payload, { sent, timestamp = String(Math.floor(Date.now() / 1000)), secret = signingKey } = {}) {
  const raw = JSON.stringify(payload);
  const signature = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex');
  return http.post(`${api}/payments/webhooks/simulator`).type('application/json')
    .set('X-Sim-Timestamp', timestamp).set('X-Sim-Signature', signature).send(sent ?? raw);
}

async function waitFor(probe, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await probe();
    if (result) return result;
    await delay(75);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('Redis catalog TTL and invalidation preserve current inventory, atomic quotas and safe outage behavior', async () => {
  let container = await new GenericContainer('redis:7.4-alpine')
    .withExposedPorts(6379).withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/)).start();
  const url = `redis://${container.getHost()}:${container.getMappedPort(6379)}`;
  const redis = createRedisClient({ url });
  redis.on('error', () => {});
  process.env.REDIS_URL = url;
  let protectedApp;
  try {
    await redis.connect();
    protectedApp = await NestFactory.create(AppModule, { logger: false, abortOnError: false, rawBody: true });
    await protectedApp.listen(0, '127.0.0.1');
    const protectedHttp = request(protectedApp.getHttpServer());
    const { event, seats } = await fixture(1, { publish: false });
    const list = () => protectedHttp.get(`${api}/events?limit=100`).expect(200);
    await waitFor(async () => {
      const response = await list();
      expect(response.body.items.some(item => item.id === event.id)).toBe(false);
      return (await redis.keys('tf:catalog:0:*')).length > 0;
    }, 'catalog cache connection');
    await protectedHttp.post(`${api}/admin/events/${event.id}/publish`).set('Authorization', admin).expect(200);
    const refreshed = await list();
    expect(refreshed.body.items.some(item => item.id === event.id)).toBe(true);
    const detail = () => protectedHttp.get(`${api}/events/${event.id}`).expect(200);
    await detail();
    const version = await redis.get('tf:catalog:generation');
    const digest = createHash('sha256').update(JSON.stringify(['event', event.id])).digest('hex');
    const cacheKey = `tf:catalog:${version}:${digest}`;
    const ttl = await redis.ttl(cacheKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(15);
    await pool.query("UPDATE events SET title = 'New catalog title' WHERE id = $1", [event.id]);
    expect((await detail()).body.title).toBe(event.title);
    await redis.pExpire(cacheKey, 100);
    await waitFor(async () => !(await redis.exists(cacheKey)), 'catalog cache TTL');
    expect((await detail()).body.title).toBe('New catalog title');

    const buyer = buyers[6];
    const holdKey = randomUUID();
    const holdSeat = () => protectedHttp.post(`${api}/events/${event.id}/reservations`)
      .set('Authorization', buyer.token).set('Idempotency-Key', holdKey).send({ seatIds: seats });
    const holds = await Promise.all(Array.from({ length: 13 }, holdSeat));
    expect(holds.filter(response => response.status === 201)).toHaveLength(12);
    const limited = holds.filter(response => response.status === 429);
    expect(limited).toHaveLength(1);
    expect(limited[0].body.code).toBe('RATE_LIMITED');
    expect(Number(limited[0].headers['retry-after'])).toBeGreaterThan(0);
    await assertResponse('reservations.openapi.yaml', '/events/{eventId}/reservations', 'post', limited[0]);
    const [quota] = await redis.keys('tf:limit:hold:*');
    expect(await redis.pTTL(quota)).toBeGreaterThan(0);
    await redis.pExpire(quota, 100);
    await waitFor(async () => !(await redis.exists(quota)), 'hold quota TTL');
    const { body: reservation } = await holdSeat().expect(201);
    const map = await protectedHttp.get(`${api}/events/${event.id}/seats`).expect(200);
    expect(map.body.items[0].status).toBe('HELD');

    const key = randomUUID();
    const pay = () => protectedHttp.post(`${api}/reservations/${reservation.id}/checkout`)
      .set('Authorization', buyer.token).set('Idempotency-Key', key);
    const checkouts = await Promise.all(Array.from({ length: 11 }, pay));
    expect(checkouts.filter(result => result.status === 200)).toHaveLength(10);
    expect(checkouts.filter(result => result.status === 429)).toHaveLength(1);
    const { body: payment } = checkouts.find(result => result.status === 200);
    const { rows: [{ provider_ref: providerRef }] } = await pool.query('SELECT provider_ref FROM payments WHERE id = $1', [payment.id]);
    await callback({
      eventId: randomUUID(), providerRef, status: 'SUCCEEDED', amountMinor: payment.amountMinor,
      currency: payment.currency, occurredAt: new Date().toISOString(),
    }).expect(200, { disposition: 'CONFIRMED' });

    const login = (email = 'rate-login@example.test') => protectedHttp.post(`${api}/auth/login`)
      .send({ email, password: 'fixture-only-password' });
    for (let attempt = 0; attempt < 5; attempt += 1) await login().expect(401);
    const normalizedLimit = await login('RATE-LOGIN@example.test').expect(429);
    expect(normalizedLimit.body.code).toBe('RATE_LIMITED');
    expect(Number(normalizedLimit.headers['retry-after'])).toBeGreaterThan(0);
    expect((await redis.keys('tf:limit:login-account:*'))[0]).not.toContain('rate-login');

    redis.destroy();
    await container.stop();
    container = undefined;
    await waitFor(async () => (await holdSeat()).status === 503, 'failed-closed hold');
    await pay().expect(503);
    await login().expect(503);
    expect((await detail()).body.title).toBe('New catalog title');
    const sold = await protectedHttp.get(`${api}/events/${event.id}/seats`).expect(200);
    expect(sold.body.items[0].status).toBe('SOLD');
    const bookings = await protectedHttp.get(`${api}/me/bookings`).set('Authorization', buyer.token).expect(200);
    expect(bookings.body.items[0].reservationId).toBe(reservation.id);
  } finally {
    delete process.env.REDIS_URL;
    if (redis.isOpen) redis.destroy();
    await protectedApp?.close();
    await container?.stop();
  }
}, 60_000);

async function notifyFixture({ deferred = false } = {}) {
  const { event, reservation, payload } = await paymentFixture(1, buyers[3]);
  if (deferred) {
    await pool.query(`CREATE FUNCTION defer_test_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.available_at := clock_timestamp() + INTERVAL '1 minute'; RETURN NEW; END $$;
      CREATE TRIGGER defer_test_outbox BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION defer_test_outbox()`);
  }
  try {
    await callback(payload).expect(200, { disposition: 'CONFIRMED' });
  } finally {
    if (deferred) await pool.query('DROP TRIGGER defer_test_outbox ON outbox_events; DROP FUNCTION defer_test_outbox()');
  }
  const { rows: [message] } = await pool.query(`SELECT outbox.id, booking.id AS "bookingId"
    FROM bookings booking JOIN outbox_events outbox ON outbox.aggregate_id = booking.id
    WHERE booking.reservation_id = $1`, [reservation.id]);
  return { ...message, eventId: event.id };
}

async function markFailure(table, event, column, id) {
  await pool.query(`CREATE FUNCTION fail_test_messaging() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture messaging failure'; END $$;
    CREATE TRIGGER fail_test_messaging BEFORE ${event} ON ${table} FOR EACH ROW
      WHEN (NEW.${column} = '${id}'::uuid) EXECUTE FUNCTION fail_test_messaging()`);
  return () => pool.query(`DROP TRIGGER fail_test_messaging ON ${table}; DROP FUNCTION fail_test_messaging()`);
}

test('RabbitMQ recovers unpublished claims, deduplicates unacked delivery, and bounds retry with a DLQ', async () => {
  const rabbit = await new GenericContainer('rabbitmq:4.2-management-alpine')
    .withEnvironment({
      RABBITMQ_DEFAULT_USER: 'fixture',
      RABBITMQ_DEFAULT_PASS: 'fixture-only',
      RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS: '-rabbit dead_letter_worker_publisher_confirm_timeout 1000',
    })
    .withExposedPorts(5672).withWaitStrategy(Wait.forLogMessage(/Server startup complete/)).start();
  const port = rabbit.getMappedPort(5672);
  const host = rabbit.getHost();
  const address = actualPort => `amqp://fixture:fixture-only@${host}:${actualPort}`;
  let available = false;
  const proxy = createTcpServer(socket => {
    if (!available) { socket.destroy(); return; }
    const backend = connectTcp(port, host);
    socket.on('error', () => backend.destroy());
    backend.on('error', () => socket.destroy());
    socket.on('close', () => backend.destroy());
    backend.on('close', () => socket.destroy());
    socket.pipe(backend).pipe(socket);
  });
  let connection;
  let worker;
  let exited;
  try {
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    connection = await connectAmqp(address(port));
    const channel = await connection.createConfirmChannel();
    await brokerTools.assertNotificationTopology(channel);
    const first = await notifyFixture();
    const event = { schemaVersion: 1, bookingId: first.bookingId, eventId: first.eventId };
    const payload = Buffer.from(JSON.stringify(event));
    const options = { messageId: first.id, contentType: 'application/json' };
    await expect(brokerTools.publishConfirmed(channel, brokerTools.exchange, 'fixture.unroutable', payload, options))
      .rejects.toMatchObject({ kind: 'UNROUTABLE' });
    await channel.unbindQueue(brokerTools.queue, brokerTools.exchange, brokerTools.route);
    await brokerTools.publishConfirmed(channel, '', brokerTools.retryQueues[0], payload, options);
    await delay(2500);
    await channel.bindQueue(brokerTools.queue, brokerTools.exchange, brokerTools.route);
    const retained = await waitFor(() => channel.get(brokerTools.queue, { noAck: false }), 'retry retained after TTL');
    expect(retained.properties.messageId).toBe(first.id);
    channel.ack(retained);
    await brokerTools.publishConfirmed(channel, brokerTools.exchange, brokerTools.route, payload, options);
    const consumer = await connection.createChannel();
    const delivery = await consumer.get(brokerTools.queue, { noAck: false });
    expect(delivery.properties.messageId).toBe(first.id);
    await recordNotification(pool, first.id, event);
    await pool.query('UPDATE outbox_events SET published_at = clock_timestamp() WHERE id = $1', [first.id]);
    await consumer.close();
    const redelivered = await waitFor(() => channel.get(brokerTools.queue, { noAck: false }), 'redelivery');
    expect(redelivered.fields.redelivered).toBe(true);
    channel.nack(redelivered, false, true);

    let logs = '';
    worker = spawn(process.execPath, [resolve(__dirname, '../../../worker/dist/main.js')], {
      env: { ...process.env, AMQP_URL: `amqp://fixture:fixture-only@127.0.0.1:${proxy.address().port}` },
    });
    exited = once(worker, 'close');
    worker.stdout.on('data', chunk => { logs += String(chunk); });
    worker.stderr.on('data', chunk => { logs += String(chunk); });
    await waitFor(() => logs.includes('Notification session interrupted'), 'broker outage');

    const backlog = await notifyFixture();
    const { rows: [pending] } = await pool.query('SELECT published_at FROM outbox_events WHERE id = $1', [backlog.id]);
    expect(pending.published_at).toBeNull();
    available = true;
    const noticeFor = async bookingId => {
      const { rows } = await pool.query('SELECT id FROM notifications WHERE booking_id = $1', [bookingId]);
      return rows[0];
    };
    await waitFor(() => noticeFor(backlog.bookingId), 'backlog delivery');

    // Fail the mark after broker confirmation, then force lease expiry to mimic a crashed relay.
    const crash = await notifyFixture({ deferred: true });
    let removeFailure = await markFailure('outbox_events', 'UPDATE OF published_at', 'id', crash.id);
    try {
      const interruptions = logs.split('Notification session interrupted').length;
      await pool.query('UPDATE outbox_events SET available_at = clock_timestamp() WHERE id = $1', [crash.id]);
      await waitFor(() => noticeFor(crash.bookingId), 'delivery before relay mark');
      await waitFor(() => logs.split('Notification session interrupted').length > interruptions, 'failed relay mark');
      const { rows: [leased] } = await pool.query('SELECT published_at, lease_token FROM outbox_events WHERE id = $1', [crash.id]);
      expect(leased).toMatchObject({ published_at: null, lease_token: expect.any(String) });
    } finally {
      await removeFailure();
    }
    await pool.query('UPDATE outbox_events SET lease_until = clock_timestamp() WHERE id = $1', [crash.id]);
    const retry = await waitFor(async () => {
      const { rows: [row] } = await pool.query('SELECT attempts, published_at FROM outbox_events WHERE id = $1', [crash.id]);
      return row.published_at && row;
    }, 'lease retry');
    expect(retry.attempts).toBe(2);

    const paging = await http.get(`${api}/me/notifications`).set('Authorization', buyers[3].token).expect(200);
    await assertResponse('notifications.openapi.yaml', '/me/notifications', 'get', paging);
    for (const sent of [first, backlog, crash]) {
      expect(paging.body.items.filter(notice => notice.bookingId === sent.bookingId)).toHaveLength(1);
    }
    await http.get(`${api}/me/notifications`).set('Authorization', buyers[1].token)
      .expect(200, { items: [], nextCursor: null });

    const bad = await notifyFixture({ deferred: true });
    removeFailure = await markFailure('notifications', 'INSERT', 'booking_id', bad.bookingId);
    try {
      await pool.query('UPDATE outbox_events SET available_at = clock_timestamp() WHERE id = $1', [bad.id]);
      const dead = await waitFor(() => channel.get(brokerTools.deadLetters, { noAck: false }), 'bounded retry DLQ', 30_000);
      expect(dead.properties).toMatchObject({
        messageId: bad.id, headers: { 'x-ticketflow-attempt': 3, 'x-ticketflow-failure': 'DATABASE_FAILURE' },
      });
      channel.ack(dead);
      expect(await noticeFor(bad.bookingId)).toBeUndefined();
      const { rows } = await pool.query('SELECT message_id FROM processed_messages WHERE message_id = $1', [bad.id]);
      expect(rows).toEqual([]);
    } finally {
      await removeFailure();
    }
  } finally {
    worker?.kill();
    await exited;
    await connection?.close();
    if (proxy.listening) await new Promise((resolve, reject) => proxy.close(error => error ? reject(error) : resolve()));
    await rabbit.stop();
  }
}, 150_000);

test('signed webhook is atomic and deduplicated, and booking lists enforce ownership and pagination', async () => {
  const { event, seats, reservation, payment, payload } = await paymentFixture();
  const tampered = await callback(payload, { sent: JSON.stringify({ ...payload, amountMinor: '1' }) }).expect(401);
  await assertResponse('payments.openapi.yaml', '/payments/webhooks/simulator', 'post', tampered);
  await callback(payload, { timestamp: String(Math.floor(Date.now() / 1000) - 301) }).expect(401);
  await callback({ ...payload, amountMinor: '0' }).expect(400);
  const [accepted] = await Promise.all(Array.from({ length: 3 }, () => callback(payload).expect(200, { disposition: 'CONFIRMED' })));
  await assertResponse('payments.openapi.yaml', '/payments/webhooks/simulator', 'post', accepted);
  const collision = await callback({ ...payload, occurredAt: '2030-01-01T00:00:00.000Z' }).expect(409);
  expect(collision.body.code).toBe('EVENT_ID_COLLISION');
  await callback({ ...payload, eventId: randomUUID() }).expect(200, { disposition: 'NOOP' });
  const { body: confirmed } = await http.get(`${api}/reservations/${reservation.id}`)
    .set('Authorization', buyers[0].token).expect(200);
  expect(confirmed.status).toBe('CONFIRMED');
  expect(confirmed.bookingId).toEqual(expect.any(String));
  const bookingResponse = await http.get(`${api}/bookings/${confirmed.bookingId}`)
    .set('Authorization', buyers[0].token).expect(200);
  await assertResponse('payments.openapi.yaml', '/bookings/{bookingId}', 'get', bookingResponse);
  const { body: booking } = bookingResponse;
  expect(booking.tickets.map(ticket => ticket.seatId)).toEqual([...seats].sort());
  expect(new Set(booking.tickets.map(ticket => ticket.code)).size).toBe(seats.length);
  await http.get(`${api}/bookings/${confirmed.bookingId}`).set('Authorization', buyers[1].token).expect(404);
  await http.get(`${api}/me/bookings`).set('Authorization', buyers[1].token).expect(200, { items: [], nextCursor: null });
  await http.get(`${api}/payments/${payment.id}`).set('Authorization', buyers[0].token)
    .expect(200, { ...payment, status: 'SUCCEEDED' });
  const { rows: seatStatus } = await pool.query('SELECT DISTINCT status, reservation_id FROM event_seats WHERE event_id = $1', [event.id]);
  expect(seatStatus).toEqual([{ status: 'SOLD', reservation_id: null }]);
  const { rows: outbox } = await pool.query('SELECT event_type, payload FROM outbox_events WHERE aggregate_id = $1', [booking.id]);
  expect(outbox).toEqual([{ event_type: 'booking.confirmed.v1', payload: { eventId: event.id, bookingId: booking.id } }]);

  const another = await paymentFixture(1);
  await callback(another.payload).expect(200, { disposition: 'CONFIRMED' });
  const { body: page } = await http.get(`${api}/me/bookings?limit=1`).set('Authorization', buyers[0].token).expect(200);
  expect(page.items[0].eventId).toBe(another.event.id);
  await http.get(`${api}/me/bookings`).query({ limit: 1, cursor: page.nextCursor })
    .set('Authorization', buyers[0].token).expect(200, { items: [booking], nextCursor: null });
});

test('payment checks the database deadline after a contended seat lock and refunds only once', async () => {
  const { event, seats, reservation, payment, payload } = await paymentFixture(1);
  const blocker = await pool.connect();
  try {
    await blocker.query('BEGIN');
    await blocker.query('SELECT seat_id FROM event_seats WHERE event_id = $1 FOR UPDATE', [event.id]);
    await pool.query("UPDATE reservations SET expires_at = clock_timestamp() + INTERVAL '700 milliseconds' WHERE id = $1", [reservation.id]);
    const delivery = callback(payload).then(response => response);
    let waitingBeforeDeadline = false;
    for (let i = 0; i < 50 && !waitingBeforeDeadline; i += 1) {
      const { rows: [state] } = await pool.query(`SELECT clock_timestamp() < expires_at AND EXISTS (
        SELECT FROM pg_stat_activity WHERE query = 'SELECT lock_reservation_inventory($1)'
          AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()) AS blocked
        FROM reservations WHERE id = $1`, [reservation.id]);
      waitingBeforeDeadline = state.blocked;
      if (!waitingBeforeDeadline) await delay(10);
    }
    await blocker.query('SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM expires_at - clock_timestamp()))) FROM reservations WHERE id = $1', [reservation.id]);
    await blocker.query('COMMIT');
    const response = await delivery;
    expect(waitingBeforeDeadline).toBe(true);
    expect(response.status).toBe(200);
    expect(response.body.disposition).toBe('REFUNDED');
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
  }
  await callback(payload).expect(200, { disposition: 'REFUNDED' });
  await callback({ ...payload, eventId: randomUUID() }).expect(200, { disposition: 'NOOP' });
  const { rows: refunds } = await pool.query('SELECT amount_minor::text, reason FROM payment_refunds WHERE payment_id = $1', [payment.id]);
  expect(refunds).toEqual([{ amount_minor: payment.amountMinor, reason: 'HOLD_EXPIRED' }]);
  await hold(event.id, seats, buyers[1]).expect(201);
});

test('mismatches are reviewed and outbox failure rolls back the booking and webhook claim', async () => {
  const { reservation, payment, payload } = await paymentFixture(1);
  await callback({ ...payload, eventId: randomUUID(), amountMinor: '1' }).expect(200, { disposition: 'REVIEW' });
  await callback({ ...payload, eventId: randomUUID(), providerRef: randomUUID() }).expect(200, { disposition: 'REVIEW' });
  const { rows: [reviewed] } = await pool.query('SELECT review_required FROM payments WHERE id = $1', [payment.id]);
  expect(reviewed.review_required).toBe(true);
  await pool.query(`CREATE FUNCTION reject_test_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture failure' USING ERRCODE = '55P03'; END $$;
    CREATE TRIGGER reject_test_outbox BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION reject_test_outbox()`);
  try {
    await callback(payload).expect(503);
    const { rows: [pending] } = await pool.query(`SELECT hold.status AS hold, payment.status AS payment,
      (SELECT count(*)::int FROM bookings WHERE reservation_id = hold.id) AS bookings,
      (SELECT count(*)::int FROM tickets WHERE reservation_id = hold.id) AS tickets,
      (SELECT count(*)::int FROM payment_webhook_events WHERE provider_event_id = $2) AS webhooks
      FROM reservations hold JOIN payments payment ON payment.reservation_id = hold.id WHERE hold.id = $1`,
    [reservation.id, payload.eventId]);
    expect(pending).toEqual({ hold: 'HELD', payment: 'PENDING', bookings: 0, tickets: 0, webhooks: 0 });
  } finally {
    await pool.query('DROP TRIGGER reject_test_outbox ON outbox_events; DROP FUNCTION reject_test_outbox()');
  }
  await callback(payload).expect(200, { disposition: 'CONFIRMED' });
});

test('real simulator delivery confirms a checkout and recovers the booking by reservation ID', async () => {
  const { reservation, payment } = await paymentFixture(1);
  process.env.DEMO_PAYMENTS_ENABLED = 'true';
  let worker;
  let exited;
  try {
    await simulate(payment.id, { result: 'SUCCEEDED' }).expect(202);
    worker = spawn(process.execPath, [resolve(__dirname, '../../../worker/dist/main.js')], {
      env: { ...process.env, SIM_WEBHOOK_URL: `${await app.getUrl()}${api}/payments/webhooks/simulator` },
      stdio: 'ignore',
    });
    exited = once(worker, 'close');
    let confirmed;
    for (let i = 0; i < 100; i += 1) {
      const response = await http.get(`${api}/reservations/${reservation.id}`).set('Authorization', buyers[0].token).expect(200);
      if (response.body.status === 'CONFIRMED') {
        confirmed = response.body;
        break;
      }
      await delay(70);
    }
    expect(confirmed?.bookingId).toEqual(expect.any(String));
    await http.get(`${api}/bookings/${confirmed.bookingId}`).set('Authorization', buyers[0].token).expect(200);
  } finally {
    process.env.DEMO_PAYMENTS_ENABLED = 'false';
    worker?.kill();
    await exited;
  }
}, 20_000);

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

test('two worker instances catch backlog after restart and retry inventory lock contention', async () => {
  const { event, seats } = await fixture(1);
  const { body } = await hold(event.id, seats).expect(201);
  const blocker = await pool.connect();
  const workers = [];
  const exits = [];
  let output = '';
  try {
    await pool.query('UPDATE reservations SET expires_at = clock_timestamp() WHERE id = $1', [body.id]);
    await blocker.query('BEGIN');
    await blocker.query('SELECT seat_id FROM event_seats WHERE event_id = $1 FOR UPDATE', [event.id]);
    for (let i = 0; i < 2; i += 1) {
      const worker = spawn(process.execPath, [resolve(__dirname, '../../../worker/dist/main.js')], {
        env: { ...process.env, RESERVATION_SWEEP_INTERVAL_MS: '50' },
      });
      workers.push(worker);
      exits.push(once(worker, 'close'));
      worker.stdout.on('data', data => { output += String(data); });
      worker.stderr.on('data', data => { output += String(data); });
    }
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
    for (const worker of workers) worker.kill();
    await Promise.all(exits);
  }
}, 20_000);

test('only one of fifty buyers holds the same seat and it has a matching item', async () => {
  const { event, seats } = await fixture(1);
  const results = await Promise.all(buyers.map(buyer => hold(event.id, seats, buyer)));
  expect(results.filter(result => result.status === 201)).toHaveLength(1);
  expect(results.filter(result => result.status === 409 && result.body.code === 'SEAT_UNAVAILABLE')).toHaveLength(49);
  const winner = results.find(result => result.status === 201);
  await assertResponse('reservations.openapi.yaml', '/events/{eventId}/reservations', 'post', winner);
  const loser = results.find(result => result.status === 409);
  await assertResponse('reservations.openapi.yaml', '/events/{eventId}/reservations', 'post', loser);
  expect(winner.headers.location).toBe(`${api}/reservations/${winner.body.id}`);
  const { rows } = await pool.query(`SELECT inventory.status, inventory.reservation_id, item.seat_id
    FROM event_seats inventory
    JOIN reservation_items item ON (item.reservation_id, item.seat_id) = (inventory.reservation_id, inventory.seat_id)
    WHERE inventory.event_id = $1`, [event.id]);
  expect(rows).toEqual([{ status: 'HELD', reservation_id: winner.body.id, seat_id: seats[0] }]);
  expect(Date.parse(winner.body.expiresAt) - Date.parse(winner.body.serverTime)).toBe(300_000);
}, 25_000);

test('two independent API instances serialize shared inventory and a retry crosses instances', async () => {
  const other = await NestFactory.create(AppModule, { logger: false, abortOnError: false, rawBody: true });
  try {
    await other.listen(0, '127.0.0.1');
    const peer = request(other.getHttpServer());
    const { event, seats } = await fixture(1);
    const route = `${api}/events/${event.id}/reservations`;
    const sameKey = randomUUID();
    const submit = (client, buyer, key) => client.post(route).set('Authorization', buyer.token)
      .set('Idempotency-Key', key).send({ seatIds: seats });
    const results = await Promise.all(buyers.slice(0, 10).map((buyer, index) =>
      submit(index % 2 ? peer : http, buyer, sameKey)));
    const winningIndex = results.findIndex(response => response.status === 201);
    expect(results.filter(response => response.status === 201)).toHaveLength(1);
    expect(results.filter(response => response.status === 409)).toHaveLength(9);
    await submit(winningIndex % 2 ? http : peer, buyers[winningIndex], sameKey)
      .expect(201, results[winningIndex].body);
  } finally {
    await other.close();
  }
}, 20_000);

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
