import { spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../', import.meta.url));
const suite = join(root, 'tests/load');
const [scenario = 'smoke', reportPath] = process.argv.slice(2);
const rate = { smoke: null, hot: null, catalog: 30, mixed: 10, spike: '5–20–80–5 it/s' };
if (!Object.hasOwn(rate, scenario)) throw new Error('Use smoke, hot, catalog, mixed or spike');
const report = resolve(root, reportPath ?? `artifacts/load/${scenario}-${Date.now()}`);
const fixtureDirectory = mkdtempSync(join(tmpdir(), 'ticketflow-load-'));
const fixtureFile = join(fixtureDirectory, 'fixture.json');
const project = 'tfbench-' + randomBytes(5).toString('hex');
const secret = randomBytes(48).toString('base64url');
const env = {
  ...process.env,
  POSTGRES_DB: 'ticketflow', POSTGRES_USER: 'ticketflow', POSTGRES_PASSWORD: 'local-bench-postgres',
  DATABASE_URL: 'postgresql://ticketflow:local-bench-postgres@postgres:5432/ticketflow',
  REDIS_URL: 'redis://redis:6379', RABBITMQ_DEFAULT_USER: 'ticketflow',
  RABBITMQ_DEFAULT_PASS: 'local-bench-rabbitmq',
  AMQP_URL: 'amqp://ticketflow:local-bench-rabbitmq@rabbitmq:5672',
  APP_ORIGIN: 'http://web:8080', AUTH_JWT_SECRET: secret,
  DEMO_PAYMENTS_ENABLED: 'true', SIM_WEBHOOK_SECRET: randomBytes(48).toString('base64url'),
  SIM_WEBHOOK_URL: 'http://api:3000/api/v1/payments/webhooks/simulator',
  RESERVATION_SWEEP_INTERVAL_MS: '2000',
};
const compose = ['compose', '--env-file', '.env.example', '-p', project, '-f', 'compose.yaml',
  '-f', 'tests/load/compose.yaml'];
const docker = (args, options = {}) => run('docker', args, options);
const database = (file) => JSON.parse(docker([...compose, 'exec', '-T', 'postgres', 'psql',
  '-XqAt', '-U', 'ticketflow', '-d', 'ticketflow', '-v', 'ON_ERROR_STOP=1'],
{ input: readFileSync(join(suite, file), 'utf8') }));
const save = (name, object) => writeFileSync(join(report, name), JSON.stringify(object, null, 2) + '\n');

function run(command, args, { input, allowFailure = false, inherit = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: root, env, input, encoding: 'utf8',
    stdio: inherit ? 'inherit' : ['pipe', 'pipe', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) throw new Error(`${command} ${args[0]} returned ${result.status}`);
  return inherit ? (result.status ?? 1) : result.stdout.trim();
}

function signedBuyer(id) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: id, iss: 'ticketflow', aud: 'ticketflow-api',
    exp: Math.floor(Date.now() / 1000) + 900 })).toString('base64url');
  return header + '.' + payload + '.' + createHmac('sha256', secret).update(header + '.' + payload).digest('base64url');
}

async function drain() {
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const state = database('verify.sql');
    if (state.notifications === state.bookings && state.pendingOutbox === 0
      && state.pendingSimulator === 0 && state.overdue === 0
      && (scenario !== 'smoke' || state.notifications === 1) && (scenario !== 'mixed' || state.bookings > 0)) return state;
    await delay(1000);
  }
  return database('verify.sql');
}

function removeFixture() {
  try { unlinkSync(fixtureFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  rmdirSync(fixtureDirectory);
}

try {
  mkdirSync(report, { recursive: true });
  docker([...compose, 'up', '--build', '-d', '--wait', '--wait-timeout', '120', 'api', 'worker', 'redis', 'rabbitmq'], { inherit: true });
  const { eventId, seatIds, buyerIds } = database('fixture.sql');
  writeFileSync(fixtureFile, JSON.stringify({ eventId, seatIds, tokens: buyerIds.map(signedBuyer) }), { mode: 0o600 });
  const start = new Date().toISOString();
  const result = docker([...compose, 'run', '--rm', '--no-deps', '-e', `BENCH_SCENARIO=${scenario}`,
    '-v', `${fixtureDirectory}:/run/ticketflow:ro`, '-v', `${suite}:/suite:ro`, '-v', `${report}:/reports`,
    'k6', 'run', '/suite/scenarios.js'], { inherit: true, allowFailure: true });
  const end = new Date().toISOString();
  const state = await drain();
  save('sql-verification.json', state);
  save('setup.json', {
    scenario, start, end, sourceSha: run('git', ['rev-parse', 'HEAD']),
    backendImageId: docker(['image', 'inspect', '--format', '{{.Id}}', 'ticketflow-bench-backend:local']),
    dockerHost: JSON.parse(docker(['info', '--format', '{"cpus":{{.NCPU}},"ramBytes":{{.MemTotal}}}'])),
    data: { events: 1, seats: seatIds.length, seededBuyers: buyerIds.length },
    topology: '1 API, 1 worker, PostgreSQL 17, Redis 7.4, RabbitMQ 4.2, k6 1.5.0 in the same Docker Engine',
    offeredIterationsPerSecond: rate[scenario], postgresApiPoolMax: 10, redisRateLimit: 'enabled, distinct buyer per iteration',
    k6ExitCode: result,
  });
  const invalid = state.soldTicketMismatches || state.inconsistentBookings || state.duplicateNotifications
    || state.overdue || state.pendingOutbox || state.pendingSimulator || state.bookings !== state.notifications
    || (scenario === 'hot' && (state.reservations !== 1 || state.held !== 1))
    || (scenario === 'smoke' && (state.bookings !== 1 || state.tickets !== 1))
    || (scenario === 'mixed' && state.bookings === 0);
  if (result !== 0 || invalid) throw new Error('Benchmark thresholds or PostgreSQL invariants failed');
  console.log('Reports: ' + report);
} finally {
  try {
    const cleanup = docker([...compose, 'down', '--volumes'], { inherit: true, allowFailure: true });
    if (cleanup !== 0) process.exitCode = cleanup;
  } finally {
    removeFixture();
  }
}
