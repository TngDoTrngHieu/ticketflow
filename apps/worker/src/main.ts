import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule, { abortOnError: false });
  app.enableShutdownHooks();
  Logger.log('Worker context initialized', 'Worker');
}

void bootstrap().catch((error: unknown) => {
  console.error(error);
  // A module may already be polling when another module fails to initialize.
  process.exit(1);
});
