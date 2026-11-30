import { Injectable, type OnModuleInit, type OnApplicationShutdown } from '@nestjs/common';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
import { createServer, type Server } from 'node:http';

@Injectable()
export class WorkerMetrics implements OnModuleInit, OnApplicationShutdown {
  private readonly registry = new Registry();
  private server?: Server;
  readonly outcomes = new Counter({
    name: 'ticketflow_worker_operations_total', help: 'Worker operation outcomes',
    labelNames: ['operation', 'outcome'], registers: [this.registry],
  });
  readonly heartbeat = new Gauge({
    name: 'ticketflow_worker_heartbeat_timestamp_seconds', help: 'Unix timestamp of the latest worker loop',
    labelNames: ['loop'], registers: [this.registry],
  });
  readonly brokerUp = new Gauge({
    name: 'ticketflow_worker_broker_up', help: 'RabbitMQ notification session is connected',
    registers: [this.registry],
  });
  readonly queueDepth = new Gauge({
    name: 'ticketflow_queue_depth', help: 'RabbitMQ messages ready for delivery',
    labelNames: ['queue'], registers: [this.registry],
  });
  readonly notificationDelay = new Histogram({
    name: 'ticketflow_notification_delay_seconds', help: 'Time from booking outbox record to notification storage',
    buckets: [.05, .25, 1, 3, 10, 30, 60, 300], registers: [this.registry],
  });

  async onModuleInit() {
    if (process.env.METRICS_ENABLED !== 'true') return;
    collectDefaultMetrics({ register: this.registry, prefix: 'ticketflow_' });
    const server = createServer((request, response) => {
      if (request.method !== 'GET' || request.url !== '/metrics') {
        response.writeHead(404).end();
        return;
      }
      void this.registry.metrics().then(body => {
        response.writeHead(200, { 'Content-Type': this.registry.contentType }).end(body);
      }).catch(() => response.writeHead(500).end());
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(9464, process.env.WORKER_METRICS_HOST ?? '127.0.0.1', resolve);
    });
  }

  async onApplicationShutdown() {
    const server = this.server;
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
