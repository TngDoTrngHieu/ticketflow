const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');

test('worker opens and closes its Nest application context', () => {
  const output = execFileSync(process.execPath, [resolve(__dirname, '../dist/main.js')], {
    encoding: 'utf8',
    timeout: 5000,
  });

  expect(output).toContain('Worker context initialized');
});
