import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { readApiEnv, readTrustedProxyHops } from './env';
import { ApiMetrics } from './modules/telemetry/api-metrics';
import { observeHttp } from './modules/telemetry/http-observer';

class ApiLogger extends ConsoleLogger {
  override error(message: unknown) {
    super.error({ event: 'application_error', type: message instanceof Error ? message.constructor.name : 'Error' });
  }
}

const logger = new ApiLogger({ json: true });

async function bootstrap() {
  const { host, port } = readApiEnv(process.env);
  const trustedHops = readTrustedProxyHops(process.env);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, logger });
  app.use(observeHttp(app.get(ApiMetrics), logger));
  app.set('trust proxy', trustedHops);
  app.enableShutdownHooks();
  await app.listen(port, host);
}

void bootstrap().catch((error: unknown) => {
  logger.error(error);
  process.exitCode = 1;
});
