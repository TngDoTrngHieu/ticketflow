import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { RedisModule } from '../redis/redis.module';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';

@Module({ imports: [AuthModule, DatabaseModule, RedisModule], controllers: [CatalogController],
  providers: [CatalogService], exports: [CatalogService] })
export class CatalogModule {}
