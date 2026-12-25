import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { RedisModule } from '../redis/redis.module';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';
import { LocalRag } from './local-rag';

@Module({ imports: [CatalogModule, RedisModule], controllers: [SupportController], providers: [SupportService, LocalRag] })
export class SupportModule {}
