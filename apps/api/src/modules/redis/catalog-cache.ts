import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { RedisService } from './redis.service';

const generationKey = 'tf:catalog:generation';

@Injectable()
export class CatalogCache {
  constructor(private readonly redis: RedisService) {}

  async read(identity: unknown[], load: () => Promise<unknown>): Promise<unknown> {
    if (!this.redis.enabled) return load();
    let key: string;
    try {
      const generation = await this.redis.run(client => client.get(generationKey)) ?? '0';
      const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
      key = `tf:catalog:${generation}:${digest}`;
      const cached = await this.redis.run(client => client.get(key));
      if (cached !== null) return JSON.parse(cached) as unknown;
    } catch {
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
