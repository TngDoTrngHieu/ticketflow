import { Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ApiMetrics } from '../telemetry/api-metrics';
import { RedisService } from './redis.service';

const generationKey = 'tf:catalog:generation';

@Injectable()
export class CatalogCache {
  constructor(private readonly redis: RedisService, @Optional() private readonly metrics?: ApiMetrics) {}

  async read(identity: unknown[], load: () => Promise<unknown>): Promise<unknown> {
    if (!this.redis.enabled) return load();
    let key: string;
    try {
      const generation = await this.redis.run(client => client.get(generationKey)) ?? '0';
      const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
      key = `tf:catalog:${generation}:${digest}`;
      const cached = await this.redis.run(client => client.get(key));
      if (cached !== null) {
        const value: unknown = JSON.parse(cached);
        this.metrics?.operations.labels('catalog_cache', 'hit').inc();
        return value;
      }
      this.metrics?.operations.labels('catalog_cache', 'miss').inc();
    } catch {
      this.metrics?.operations.labels('catalog_cache', 'error').inc();
      return load();
    }
    const result = await load();
    await this.redis.run(client => client.set(key, JSON.stringify(result), { expiration: { type: 'EX', value: 15 } }))
      .catch(() => {});
    return result;
  }

  async invalidate() {
    if (this.redis.enabled) await this.redis.run(client => client.incr(generationKey)).catch(() => {});
  }
}
