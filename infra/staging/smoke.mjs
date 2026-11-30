import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const origin = new URL(process.env.STAGING_URL);
const adminEmail = process.env.STAGING_SMOKE_ADMIN_EMAIL;
const adminPassword = process.env.STAGING_SMOKE_ADMIN_PASSWORD;
assert.equal(origin.protocol, 'https:');
assert.ok(adminEmail && adminPassword, 'Configure the synthetic staging smoke admin');
const tag = randomUUID().slice(0, 12);
const expiry = ms => new Date(Date.now() + ms).toISOString();

async function request(path, status, { token, body, key } = {}) {
  const response = await fetch(new URL(path, origin), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: origin.origin, ...(token && { Authorization: 'Bearer ' + token }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(key && { 'Idempotency-Key': key }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, status, path.replace(/[a-f0-9-]{36}/gi, ':id'));
  return response;
}

async function json(path, status, options) {
  return (await request('/api/v1' + path, status, options)).json();
}

for (let attempt = 0;; attempt += 1) {
  try {
    await request('/health/live', 200);
    await request('/health/ready', 200);
    break;
  } catch (error) {
    if (attempt >= 23) throw error;
    await delay(5000);
  }
}
const { accessToken: admin } = await json('/auth/login', 200, { body: { email: adminEmail, password: adminPassword } });
const user = { email: `staging-smoke-${tag}@example.test`, password: randomBytes(30).toString('base64url') };
await json('/auth/register', 201, { body: user });
const buyerLogin = await request('/api/v1/auth/login', 200, { body: user });
assert.match(buyerLogin.headers.get('set-cookie') ?? '', /; Secure(?:;|$)/i);
const { accessToken: buyer } = await buyerLogin.json();
const { id: venue } = await json('/admin/venues', 201, { token: admin, body: { name: 'Staging Smoke ' + tag } });
await json(`/admin/venues/${venue}/seats`, 201, { token: admin,
  body: { items: [{ section: 'Smoke', rowLabel: 'A', seatNumber: '1' }] } });
const { id: event } = await json('/admin/events', 201, { token: admin,
  body: { venueId: venue, title: 'Staging Smoke ' + tag, saleStartsAt: expiry(-300_000),
    saleEndsAt: expiry(120_000), startsAt: expiry(240_000), priceMinor: '100000', currency: 'VND' } });
await json(`/admin/events/${event}/publish`, 200, { token: admin, body: {} });
const { items: seats } = await json(`/events/${event}/seats`, 200);
const { id: hold } = await json(`/events/${event}/reservations`, 201, { token: buyer,
  key: tag + '-hold', body: { seatIds: [seats[0].id] } });
const { id: payment } = await json(`/reservations/${hold}/checkout`, 200, { token: buyer, key: tag + '-checkout', body: {} });
await json(`/demo/payments/${payment}/result`, 202, { token: buyer, body: { result: 'SUCCEEDED', delaySeconds: 0 } });
for (let attempt = 0; attempt < 30; attempt += 1) {
  const reservation = await json(`/reservations/${hold}`, 200, { token: buyer });
  if (reservation.status === 'CONFIRMED') {
    const booking = await json(`/bookings/${reservation.bookingId}`, 200, { token: buyer });
    const { items: notifications } = await json('/me/notifications', 200, { token: buyer });
    if (booking.tickets.length === 1 && notifications.some(item => item.bookingId === reservation.bookingId)) {
      console.log('HTTPS, secure cookie, inventory, simulated payment, ticket and notification verified.');
      process.exit(0);
    }
  }
  await delay(1000);
}
throw new Error('The staging fixture did not produce a booking and notification');
