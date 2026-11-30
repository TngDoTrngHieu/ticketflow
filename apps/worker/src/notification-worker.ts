import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { connect, type Channel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import {
  assertNotificationTopology, deadLetters, exchange, PublishFailure, publishConfirmed, queue, retryQueues, route,
} from './notification-broker';
import { claimOutbox, InvalidBookingNotice, recordNotification, type BookingNotice, type OutboxNotice } from './notification-store';
import { WorkerMetrics } from './worker-metrics';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function parseMessage(message: ConsumeMessage): { event: BookingNotice; messageId: string; attempt: number } | null {
  const messageId = message.properties.messageId;
  const attempt: unknown = message.properties.headers?.['x-ticketflow-attempt'] ?? 0;
  if (typeof messageId !== 'string' || !uuid.test(messageId) || typeof attempt !== 'number'
    || !Number.isInteger(attempt) || attempt < 0 || attempt > retryQueues.length
    || message.properties.contentType !== 'application/json' || message.content.length > 4096) return null;
  try {
    const body: unknown = JSON.parse(message.content.toString('utf8'));
    if (typeof body !== 'object' || body === null || !('schemaVersion' in body) || body.schemaVersion !== 1
      || !('bookingId' in body) || typeof body.bookingId !== 'string' || !uuid.test(body.bookingId)
      || !('eventId' in body) || typeof body.eventId !== 'string' || !uuid.test(body.eventId)) return null;
    return { event: { schemaVersion: 1, bookingId: body.bookingId, eventId: body.eventId }, messageId, attempt };
  } catch {
    return null;
  }
}

async function pause(ms: number, signal: AbortSignal) {
  await delay(ms, undefined, { signal }).catch(error => {
    if (!signal.aborted) throw error;
  });
}

@Injectable()
export class NotificationWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(NotificationWorker.name);
  private readonly stop = new AbortController();
  private pool?: Pool;
  private task?: Promise<void>;

  constructor(private readonly metrics: WorkerMetrics) {}

  onModuleInit() {
    const url = process.env.AMQP_URL;
    const connectionString = process.env.DATABASE_URL;
    if (!url) return;
    this.metrics.brokerUp.set(0);
    const endpoint = URL.parse(url);
    if (!endpoint || !['amqp:', 'amqps:'].includes(endpoint.protocol) || !connectionString) {
      throw new Error('Notification worker requires a valid AMQP_URL and DATABASE_URL');
    }
    if (!endpoint.searchParams.has('heartbeat')) endpoint.searchParams.set('heartbeat', '5');
    this.pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 3000,
      statement_timeout: 3000, lock_timeout: 500 });
    this.pool.on('error', () => this.logger.warn('Idle notification database connection failed'));
    this.task = this.run(this.pool, endpoint.toString());
  }

  async onApplicationShutdown() {
    this.stop.abort();
    await this.task;
    await this.pool?.end();
  }

  private async run(pool: Pool, endpoint: string) {
    const { signal } = this.stop;
    while (!signal.aborted) {
      try {
        await this.session(pool, endpoint, signal);
      } catch {
        if (!signal.aborted) this.logger.warn('Notification session interrupted, will reconnect');
      }
      await pause(1000, signal);
    }
  }

  private async session(pool: Pool, endpoint: string, stop: AbortSignal) {
    const connection = await connect(endpoint, { timeout: 3000 });
    const disconnected = new AbortController();
    const signal = AbortSignal.any([stop, disconnected.signal]);
    const interrupt = () => disconnected.abort();
    connection.on('error', interrupt);
    connection.once('close', interrupt);
    let consumeTask: Promise<void> | undefined;
    try {
      const relay = await connection.createConfirmChannel();
      relay.on('error', interrupt).once('close', interrupt);
      const retry = await connection.createConfirmChannel();
      retry.on('error', interrupt).once('close', interrupt);
      const consumer = await connection.createChannel();
      consumer.on('error', interrupt).once('close', interrupt);
      await assertNotificationTopology(consumer);
      await consumer.prefetch(1);
      const { consumerTag } = await consumer.consume(queue, message => {
        if (!message) {
          interrupt();
          return;
        }
        if (!signal.aborted) {
          consumeTask = this.consume(pool, consumer, retry, message).catch(interrupt);
        }
      }, { noAck: false });
      this.metrics.brokerUp.set(1);
      this.logger.log('Notification worker connected');
      let nextSample = 0;
      try {
        while (!signal.aborted) {
          const now = Date.now();
          this.metrics.heartbeat.labels('outbox').set(now / 1000);
          if (now >= nextSample && process.env.METRICS_ENABLED === 'true') {
            for (const queueName of [queue, deadLetters]) {
              const depth = await consumer.checkQueue(queueName);
              this.metrics.queueDepth.labels(queueName).set(depth.messageCount);
            }
            nextSample = now + 5000;
          }
          const { rows: [event] } = await pool.query<OutboxNotice>(claimOutbox);
          if (!event) {
            await pause(250, signal);
            continue;
          }
          if (!signal.aborted) await this.publishOutbox(pool, relay, event);
        }
      } finally {
        await consumer.cancel(consumerTag).catch(() => {});
      }
    } finally {
      this.metrics.brokerUp.set(0);
      this.metrics.queueDepth.reset();
      await consumeTask;
      await connection.close().catch(() => {});
    }
  }

  private async publishOutbox(pool: Pool, channel: ConfirmChannel, event: OutboxNotice) {
    const notice: BookingNotice = { schemaVersion: 1, bookingId: event.payload.bookingId, eventId: event.payload.eventId };
    try {
      await publishConfirmed(channel, exchange, route, Buffer.from(JSON.stringify(notice)), {
        messageId: event.id, contentType: 'application/json',
      });
    } catch (error) {
      const code = error instanceof PublishFailure ? error.kind : 'CONFIRM_LOST';
      const backoff = Math.min(300_000, 1000 * 2 ** Math.min(event.attempts, 9) + randomInt(0, 500));
      await pool.query(`UPDATE outbox_events SET lease_token = NULL, lease_until = NULL,
        available_at = clock_timestamp() + $3::int * INTERVAL '1 millisecond', last_error = $4
        WHERE id = $1 AND lease_token = $2`, [event.id, event.leaseToken, backoff, code]);
      this.metrics.outcomes.labels('outbox', 'retry').inc();
      this.logger.warn({ event: 'outbox_publish_failed', code });
      throw error;
    }
    await pool.query(`UPDATE outbox_events SET published_at = clock_timestamp(), lease_token = NULL,
      lease_until = NULL, last_error = NULL WHERE id = $1 AND lease_token = $2`, [event.id, event.leaseToken]);
    this.metrics.outcomes.labels('outbox', 'published').inc();
  }

  private async consume(pool: Pool, consumer: Channel, publisher: ConfirmChannel, message: ConsumeMessage) {
    const input = parseMessage(message);
    let reason: string | undefined;
    let retryQueue: string | undefined;
    if (input) {
      try {
        const result = await recordNotification(pool, input.messageId, input.event);
        this.metrics.outcomes.labels('notification', result.created ? 'stored' : 'duplicate').inc();
        if (result.delay !== undefined) this.metrics.notificationDelay.observe(Math.max(0, result.delay));
      } catch (error) {
        if (error instanceof InvalidBookingNotice) reason = 'BOOKING_MISMATCH';
        else {
          reason = 'DATABASE_FAILURE';
          retryQueue = retryQueues[input.attempt];
        }
      }
      if (!reason) {
        consumer.ack(message);
        return;
      }
    }
    await publishConfirmed(publisher, '', retryQueue ?? deadLetters, message.content, {
      messageId: input?.messageId ?? randomUUID(), contentType: message.properties.contentType,
      headers: {
        'x-ticketflow-attempt': retryQueue && input ? input.attempt + 1 : input?.attempt ?? 0,
        'x-ticketflow-failure': reason ?? 'INVALID_EVENT',
      },
    });
    this.metrics.outcomes.labels('notification', retryQueue ? 'retry' : 'dead_letter').inc();
    consumer.ack(message);
  }
}
