require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { readApiEnv } = require('../dist/env');

test('GET /health/live returns HTTP 200 with ok status', async () => {
  const app = await NestFactory.create(AppModule, { logger: false });
  try {
    await app.listen(0, '127.0.0.1');
    const response = await fetch(new URL('/health/live', await app.getUrl()));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
  } finally {
    await app.close();
  }
});

test('API env has local defaults and accepts a custom host and port', () => {
  expect(readApiEnv({})).toEqual({ host: '127.0.0.1', port: 3000 });
  expect(readApiEnv({ API_HOST: '0.0.0.0', API_PORT: '4000' })).toEqual({
    host: '0.0.0.0',
    port: 4000,
  });
});

test.each(['', '0', '-1', '65536', '1.5', 'http'])('rejects API_PORT %p', (port) => {
  expect(() => readApiEnv({ API_PORT: port })).toThrow('API_PORT');
});

test('rejects a URL where a host is required', () => {
  expect(() => readApiEnv({ API_HOST: 'http://localhost' })).toThrow('API_HOST');
});
