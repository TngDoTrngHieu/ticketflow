import 'reflect-metadata';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule, { abortOnError: false, logger: new ConsoleLogger({ json: true }) });
  app.enableShutdownHooks();
  Logger.log('Worker context initialized', 'Worker');
}

void bootstrap().catch((error: unknown) => {
  const message = error instanceof Error && /^(DATABASE_URL is required|RESERVATION_SWEEP_INTERVAL_MS must|Demo delivery requires|Notification worker requires)/.test(error.message)
    ? error.message : 'Worker startup failed';
  console.error(JSON.stringify({ level: 'error', event: 'worker_startup_failed', message }));
  // A module may already be polling when another module fails to initialize.
  process.exit(1);
});
