import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { createClient } from '@redis/client';

function connectableClient(url: string) {
  return createClient({
    url, disableOfflineQueue: true, commandsQueueMaxLength: 512,
    socket: { connectTimeout: 1500, reconnectStrategy: retries => Math.min(200 + retries * 100, 1500) },
  });
}

type Client = ReturnType<typeof connectableClient>;

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly address = process.env.REDIS_URL;
  private readonly logger = new Logger(RedisService.name);
  private client?: Client;

  get enabled() {
    return Boolean(this.address);
  }

  onModuleInit() {
    if (!this.address) return;
    const url = URL.parse(this.address);
    if (!url || !['redis:', 'rediss:'].includes(url.protocol)) {
      throw new Error('REDIS_URL must be a redis:// or rediss:// URL');
    }
    const client = connectableClient(this.address);
    let reported = false;
    client.on('error', () => {
      if (!reported) this.logger.warn('Redis is unavailable');
      reported = true;
    });
    client.on('ready', () => { reported = false; });
    this.client = client;
    void client.connect().catch(() => {});
  }

  async run<T>(command: (client: Client) => Promise<T>): Promise<T> {
    const client = this.client;
    if (!client?.isReady) throw new Error('Redis is unavailable');
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        command(client),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Redis command timed out')), 300);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  onModuleDestroy() {
    if (this.client?.isOpen) this.client.destroy();
  }
}
