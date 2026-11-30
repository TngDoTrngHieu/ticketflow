import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

export default defineConfig({
  testDir: './test',
  workers: 1,
  timeout: 30_000,
  use: { baseURL: 'http://127.0.0.1:15418', trace: 'retain-on-failure' },
  globalSetup: '../api/test/web-fixture.cjs',
  webServer: {
    command: 'pnpm --filter @ticketflow/web dev --host 127.0.0.1 --port 15418',
    cwd: root, url: 'http://127.0.0.1:15418', env: { API_PORT: '15417' }, timeout: 90_000,
  },
});
