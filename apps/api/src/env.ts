export function readApiEnv(env: NodeJS.ProcessEnv) {
  const host = (env.API_HOST ?? '127.0.0.1').trim();
  const portText = env.API_PORT ?? '3000';
  const port = Number(portText);

  if (!host || /\s|\//.test(host)) {
    throw new Error('API_HOST must be a valid host.');
  }

  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('API_PORT must be an integer between 1 and 65535.');
  }

  return { host, port };
}
