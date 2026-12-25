import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { RedisModule } from '../redis/redis.module';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';
import { PaymentController } from './payment.controller';
import { PaymentResultService } from './payment-result.service';
import { PaymentService } from './payment.service';
import { SandboxWebhookController } from './sandbox-webhook.controller';
import { SimulatorWebhookController } from './simulator-webhook.controller';

@Module({
  imports: [AuthModule, DatabaseModule, RedisModule],
  controllers: [PaymentController, BookingController, SimulatorWebhookController, SandboxWebhookController],
  providers: [PaymentService, BookingService, PaymentResultService],
})
export class PaymentModule {}
