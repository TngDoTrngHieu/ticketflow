import { Controller, Get, Global, Module, NotFoundException, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DatabaseModule } from '../database/database.module';
import { DatabaseService } from '../database/database.service';
import { ApiMetrics } from './api-metrics';

type Snapshot = { kind: 'expiry' | 'outbox'; pending: string; lag: number };

@Controller()
class MetricsController {
  constructor(private readonly metrics: ApiMetrics, private readonly database: DatabaseService) {}

  @Get('metrics')
  async scrape(@Res() response: Response) {
    if (process.env.METRICS_ENABLED !== 'true') throw new NotFoundException();
    try {
      const rows = await this.database.query<Snapshot>(`
        WITH sample_clock AS (SELECT statement_timestamp() AS now)
        SELECT 'expiry' AS kind, count(*)::text AS pending,
               coalesce(extract(epoch FROM max(now - expires_at)), 0)::float AS lag
        FROM reservations CROSS JOIN sample_clock WHERE status='HELD' AND expires_at <= now
        UNION ALL
        SELECT 'outbox', count(*)::text,
               coalesce(extract(epoch FROM max(now - occurred_at)), 0)::float
        FROM outbox_events CROSS JOIN sample_clock WHERE published_at IS NULL`);
      this.metrics.dependencies.set({ dependency: 'postgres' }, 1);
      for (const row of rows) {
        this.metrics.backlog.set({ job: row.kind }, Number(row.pending));
        this.metrics.lag.set({ job: row.kind }, row.lag);
      }
    } catch {
      this.metrics.dependencies.set({ dependency: 'postgres' }, 0);
      this.metrics.backlog.reset();
      this.metrics.lag.reset();
    }
    response.type(this.metrics.registry.contentType).send(await this.metrics.registry.metrics());
  }
}

@Global()
@Module({ imports: [DatabaseModule], providers: [ApiMetrics], controllers: [MetricsController], exports: [ApiMetrics] })
export class TelemetryModule {}
