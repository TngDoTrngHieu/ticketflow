import { Module } from '@nestjs/common';
import { CatalogCache } from './catalog-cache';
import { RateLimitService } from './rate-limit.service';
import { RedisService } from './redis.service';

@Module({ providers: [RedisService, RateLimitService, CatalogCache], exports: [RateLimitService, CatalogCache] })
export class RedisModule {}
