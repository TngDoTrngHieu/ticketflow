import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { RedisModule } from '../redis/redis.module';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';
import { SimulatorWebhookController } from './simulator-webhook.controller';
import { SimulatorWebhookService } from './simulator-webhook.service';

@Module({
  imports: [AuthModule, DatabaseModule, RedisModule],
  controllers: [PaymentController, BookingController, SimulatorWebhookController],
  providers: [PaymentService, BookingService, SimulatorWebhookService],
})
export class PaymentModule {}
