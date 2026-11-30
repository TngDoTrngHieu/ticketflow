/* global __ENV, open */
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import http from 'k6/http';
import exec from 'k6/execution';

const fixture = JSON.parse(open('/run/ticketflow/fixture.json'));
const target = 'http://api:3000';
const scenario = __ENV.BENCH_SCENARIO;
const holds = new Counter('holds_accepted');
const conflicts = new Counter('seat_conflicts');
const throttled = new Counter('throttled');
const backpressure = new Counter('backpressure');
const unexpected = new Rate('unexpected_errors');
const holdLatency = new Trend('hold_latency_ms', true);
const scenarios = {
  smoke: { smoke: { executor: 'shared-iterations', vus: 1, iterations: 1 } },
  hot: { hot: { executor: 'per-vu-iterations', vus: 50, iterations: 1, maxDuration: '30s' } },
  catalog: {
    warmup: { exec: 'catalog', executor: 'constant-arrival-rate', rate: 30, timeUnit: '1s', duration: '1m', preAllocatedVUs: 15 },
    baseline: { exec: 'catalog', executor: 'constant-arrival-rate', rate: 30, timeUnit: '1s', duration: '5m',
      startTime: '1m', preAllocatedVUs: 15, maxVUs: 50 },
  },
  mixed: { mixed: { executor: 'constant-arrival-rate', rate: 10, timeUnit: '1s',
    duration: '3m', preAllocatedVUs: 15, maxVUs: 60 } },
  spike: { spike: { executor: 'ramping-arrival-rate', startRate: 5, timeUnit: '1s', preAllocatedVUs: 20,
    maxVUs: 100, stages: [{ target: 20, duration: '15s' }, { target: 80, duration: '15s' },
      { target: 5, duration: '15s' }, { target: 5, duration: '15s' }] } },
};
const thresholds = {
  smoke: { unexpected_errors: ['rate == 0'], holds_accepted: ['count == 1'] },
  hot: { unexpected_errors: ['rate == 0'], holds_accepted: ['count == 1'], seat_conflicts: ['count == 49'] },
  catalog: { 'unexpected_errors{scenario:baseline}': ['rate < 0.01'],
    'http_req_duration{scenario:baseline}': ['p(95)<300'], dropped_iterations: ['count == 0'] },
  mixed: { unexpected_errors: ['rate < 0.01'], hold_latency_ms: ['p(95)<500'], dropped_iterations: ['count == 0'] },
  spike: {},
};

export const options = {
  scenarios: scenarios[scenario], thresholds: thresholds[scenario],
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max', 'count'],
  systemTags: ['status', 'method', 'name', 'scenario', 'expected_response'],
};

function accepted(response, status, allowSeatConflict = false) {
  const conflict = allowSeatConflict && response.status === 409 && response.json('code') === 'SEAT_UNAVAILABLE';
  const ok = response.status === status || conflict;
  unexpected.add(!ok);
  conflicts.add(Number(conflict));
  throttled.add(Number(response.status === 429));
  backpressure.add(Number(response.status === 503));
  check(response, { 'expected API response': () => ok });
  return response.status === status;
}

function post(path, name, payload, index, key, businessConflict = false) {
  return http.post(target + path, JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + fixture.tokens[index % fixture.tokens.length],
      'Idempotency-Key': scenario + '-' + index + '-' + key },
    tags: { name },
    responseCallback: businessConflict ? http.expectedStatuses(201, 409) : http.expectedStatuses(200, 202),
    timeout: '8s',
  });
}

export function catalog() {
  const response = http.get(target + '/api/v1/events?limit=20', { tags: { name: 'list-events' }, timeout: '8s' });
  accepted(response, 200);
}

export default function () {
  const index = exec.scenario.iterationInTest;
  const seatIndex = scenario === 'hot' || scenario === 'smoke' || index % 5 === 0 ? 0 : 1 + index % 1999;
  const hold = post('/api/v1/events/' + fixture.eventId + '/reservations', 'hold',
    { seatIds: [fixture.seatIds[seatIndex]] }, index, 'hold', true);
  holdLatency.add(hold.timings.duration);
  const held = accepted(hold, 201, scenario !== 'smoke');
  holds.add(Number(held));
  if (held && (scenario === 'smoke' || (scenario === 'mixed' && index % 20 === 1))) {
    const payment = post('/api/v1/reservations/' + hold.json('id') + '/checkout', 'checkout', {}, index, 'payment');
    if (accepted(payment, 200)) {
      const delivery = post('/api/v1/demo/payments/' + payment.json('id') + '/result', 'success',
        { result: 'SUCCEEDED', delaySeconds: 0 }, index, 'result');
      accepted(delivery, 202);
    }
  }
}

export function handleSummary(data) {
  return {
    stdout: JSON.stringify({ scenario, thresholds: Object.fromEntries(Object.entries(data.metrics)
      .filter(([, metric]) => metric.thresholds).map(([name, metric]) => [name, metric.thresholds])) }, null, 2) + '\n',
    '/reports/k6-summary.json': JSON.stringify(data, null, 2) + '\n',
  };
}
