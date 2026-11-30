import { Injectable } from '@nestjs/common';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';

@Injectable()
export class ApiMetrics {
  readonly registry = new Registry();
  readonly http = new Histogram({
    name: 'ticketflow_http_request_duration_seconds', help: 'Request duration by route template',
    labelNames: ['method', 'route', 'status'], buckets: [.005, .02, .05, .1, .25, .5, 1, 3, 8],
    registers: [this.registry],
  });
  readonly poolWait = new Histogram({
    name: 'ticketflow_db_pool_wait_seconds', help: 'Time spent acquiring a PostgreSQL client',
    buckets: [.001, .005, .02, .05, .1, .25, .5, 1, 3], registers: [this.registry],
  });
  readonly operations = new Counter({
    name: 'ticketflow_api_operations_total', help: 'Selected API and infrastructure outcomes',
    labelNames: ['operation', 'outcome'], registers: [this.registry],
  });
  readonly dependencies = new Gauge({
    name: 'ticketflow_dependency_up', help: 'Configured dependency connectivity',
    labelNames: ['dependency'], registers: [this.registry],
  });
  readonly backlog = new Gauge({
    name: 'ticketflow_pending_jobs', help: 'Pending PostgreSQL work by job',
    labelNames: ['job'], registers: [this.registry],
  });
  readonly lag = new Gauge({
    name: 'ticketflow_oldest_pending_job_seconds', help: 'Age of the oldest due job',
    labelNames: ['job'], registers: [this.registry],
  });

  constructor() {
    if (process.env.METRICS_ENABLED === 'true') collectDefaultMetrics({ register: this.registry, prefix: 'ticketflow_' });
  }
}
