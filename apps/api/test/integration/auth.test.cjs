require('reflect-metadata');
const { execSync } = require('node:child_process');
const { resolve } = require('node:path');
const { createHash } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { PostgreSqlContainer } = require('@testcontainers/postgresql');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const request = require('supertest');
const { AppModule } = require('../../dist/app.module');

const root = resolve(__dirname, '../../../..');
const origin = 'https://ticketflow.example.test';
const signingSecret = 'local-integration-test-key-not-for-deployment';
const password = 'a long local test password';
const prefix = '/api/v1';
const authEndpoint = action => `${prefix}/auth/${action}`;
const initialEnv = {
  DATABASE_URL: process.env.DATABASE_URL,
  APP_ORIGIN: process.env.APP_ORIGIN,
  AUTH_JWT_SECRET: process.env.AUTH_JWT_SECRET,
};
let postgres;
let app;
let pool;
let http;

beforeAll(async () => {
  postgres = await new PostgreSqlContainer('postgres:17-alpine').start();
  const databaseUrl = postgres.getConnectionUri();
  execSync('pnpm db:migrate:deploy', {
    cwd: root,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
    timeout: 25_000,
  });
  process.env.DATABASE_URL = databaseUrl;
  process.env.APP_ORIGIN = origin;
  process.env.AUTH_JWT_SECRET = signingSecret;
  pool = new Pool({ connectionString: databaseUrl });
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  http = request(app.getHttpServer());
}, 120_000);

afterAll(async () => {
  try {
    await app?.close();
    await pool?.end();
  } finally {
    for (const [name, value] of Object.entries(initialEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await postgres?.stop();
  }
}, 30_000);

function credentials(name) {
  return { email: `${name}@example.test`, password };
}

async function logIn(name) {
  const input = credentials(name);
  await http.post(authEndpoint('register')).send(input).expect(201);
  return http.post(authEndpoint('login')).set('Origin', origin).send(input).expect(200);
}

function refreshCookie(response) {
  return response.headers['set-cookie'][0].split(';')[0];
}

function rotate(cookie, requestOrigin = origin) {
  return http.post(authEndpoint('refresh')).set('Origin', requestOrigin).set('Cookie', cookie);
}

function expectProblem(response, code) {
  expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(response.body).toMatchObject({ code, status: response.status, requestId: response.headers['x-request-id'] });
  expect(response.body.requestId).toBeTruthy();
}

test('register normalizes email, rejects extra fields and stores only an Argon2id hash', async () => {
  const input = credentials('Buyer');
  await http.post(authEndpoint('register')).send({ ...input, role: 'ADMIN' }).expect(400)
    .expect(response => expectProblem(response, 'VALIDATION_ERROR'));
  const result = await http.post(authEndpoint('register')).send({ ...input, email: ` ${input.email} ` }).expect(201);
  expect(result.body).toEqual({ id: expect.any(String), email: 'buyer@example.test', role: 'BUYER' });
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [result.body.id]);
  expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
  expect(rows[0].password_hash).not.toContain(password);
  await http.post(authEndpoint('register')).send(input).expect(409)
    .expect(response => expectProblem(response, 'EMAIL_IN_USE'));
});

test('login sets bounded secure cookie, /me enforces JWT claims, token is stored hashed', async () => {
  const login = await logIn('jwt');
  const setCookie = login.headers['set-cookie'][0];
  expect(setCookie).toMatch(/; Path=\/api\/v1\/auth/);
  expect(setCookie).toContain('; HttpOnly');
  expect(setCookie).toContain('; Secure');
  expect(setCookie).toContain('; SameSite=Lax');
  expect(login.headers['cache-control']).toBe('no-store');
  expect(login.body).toEqual({ accessToken: expect.any(String), expiresIn: 900, user: { id: expect.any(String), email: 'jwt@example.test', role: 'BUYER' } });
  const rawToken = refreshCookie(login).split('=')[1];
  const { rows } = await pool.query('SELECT token_hash FROM refresh_sessions WHERE user_id = $1', [login.body.user.id]);
  expect(rows[0].token_hash).toBe(createHash('sha256').update(rawToken).digest('hex'));
  await http.get(`${prefix}/me`).set('Authorization', `Bearer ${login.body.accessToken}`).expect(200, login.body.user);
  await http.get(`${prefix}/me`).expect(401).expect(response => expectProblem(response, 'UNAUTHENTICATED'));
  const options = { issuer: 'ticketflow', audience: 'ticketflow-api', subject: login.body.user.id };
  const invalidOptions = [
    { ...options, algorithm: 'HS384', expiresIn: 900 },
    { ...options, issuer: 'other', expiresIn: 900 },
    { ...options, audience: 'other', expiresIn: 900 },
    { ...options, expiresIn: -1 },
    options,
  ];
  for (const invalid of invalidOptions) {
    const token = jwt.sign({}, signingSecret, invalid);
    await http.get(`${prefix}/me`).set('Authorization', `Bearer ${token}`).expect(401);
  }
}, 20_000);

test('incorrect password and missing user return the same problem code', async () => {
  await logIn('wrong-password');
  for (const email of ['wrong-password@example.test', 'not-a-user@example.test']) {
    await http.post(authEndpoint('login')).send({ email, password: 'wrong' }).expect(401)
      .expect(response => expectProblem(response, 'INVALID_CREDENTIALS'));
  }
});

test('refresh rotates and a replay revokes the replacement token', async () => {
  const original = refreshCookie(await logIn('replay'));
  const next = refreshCookie(await rotate(original).expect(200));
  expect(next).not.toBe(original);
  await rotate(original).expect(401).expect(response => expectProblem(response, 'SESSION_INVALID'));
  await rotate(next).expect(401);
});

test('two concurrent refresh requests issue one replacement and revoke its family on replay', async () => {
  const original = refreshCookie(await logIn('race'));
  const results = await Promise.all([rotate(original), rotate(original)]);
  expect(results.map(response => response.status).sort()).toEqual([200, 401]);
  const replacement = refreshCookie(results.find(response => response.status === 200));
  await rotate(replacement).expect(401);
});

test('Origin is required and logout revokes the session and clears the cookie', async () => {
  const session = refreshCookie(await logIn('logout'));
  await rotate(session, 'https://untrusted.example.test').expect(403)
    .expect(response => expectProblem(response, 'FORBIDDEN'));
  await http.post(authEndpoint('refresh')).set('Cookie', session).expect(403);
  await http.post(authEndpoint('logout')).set('Cookie', session).expect(403);
  const logout = await http.post(authEndpoint('logout')).set('Origin', origin).set('Cookie', session).expect(204);
  const cleared = logout.headers['set-cookie'][0];
  expect(cleared).toMatch(/^ticketflow_refresh=;/);
  expect(cleared).toContain('; Path=/api/v1/auth');
  await rotate(session).expect(401);
  await http.post(authEndpoint('logout')).set('Origin', origin).expect(204);
});

test('an expired refresh session is rejected', async () => {
  const login = await logIn('expired');
  await pool.query("UPDATE refresh_sessions SET expires_at = clock_timestamp() - INTERVAL '1 second' WHERE user_id = $1", [login.body.user.id]);
  await rotate(refreshCookie(login)).expect(401)
    .expect(response => expectProblem(response, 'SESSION_INVALID'));
});
