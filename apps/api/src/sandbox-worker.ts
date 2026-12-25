import 'reflect-metadata';
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseModule } from './modules/database/database.module';
import { DatabaseService } from './modules/database/database.service';
import { reconcileSandbox } from './modules/payments/sandbox-reconciliation';
import { PaymentResultService } from './modules/payments/payment-result.service';
import { paymentMethods } from './modules/payments/sandbox-gateways';
import { TelemetryModule } from './modules/telemetry/telemetry.module';

@Module({ imports: [DatabaseModule, TelemetryModule], providers: [PaymentResultService] })
class SandboxWorkerModule {}

async function run() {
  const provider = process.argv[2];
  if ((provider !== 'momo' && provider !== 'vnpay') || process.env[`${provider.toUpperCase()}_LOCAL_QUERY`] !== 'true'
    || !paymentMethods().includes(provider)) {
    throw new Error('Missing local sandbox configuration');
  }
  const app = await NestFactory.createApplicationContext(SandboxWorkerModule);
  const stop = new AbortController();
  process.once('SIGTERM', () => stop.abort());
  process.once('SIGINT', () => stop.abort());
  try {
    while (!stop.signal.aborted) {
      try {
        await reconcileSandbox(app.get(DatabaseService), app.get(PaymentResultService), provider);
      } catch {
        Logger.warn('Sandbox database sweep failed. Retrying.', 'SandboxWorker');
      }
      await delay(provider === 'momo' ? 5000 : 15000, undefined, { signal: stop.signal }).catch(() => undefined);
    }
  } finally {
    await app.close();
  }
}

void run();
