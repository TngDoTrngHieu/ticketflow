import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  Logger.log('Worker context initialized', 'Worker');
  await app.close();
}

void bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
