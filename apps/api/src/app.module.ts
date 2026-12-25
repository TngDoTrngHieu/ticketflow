import { Module } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { HealthModule } from './modules/health/health.module';
import { NotificationModule } from './modules/notifications/notification.module';
import { PaymentModule } from './modules/payments/payment.module';
import { ReservationModule } from './modules/reservations/reservation.module';
import { SupportModule } from './modules/support/support.module';
import { TelemetryModule } from './modules/telemetry/telemetry.module';

@Module({ imports: [TelemetryModule, HealthModule, AuthModule, CatalogModule, ReservationModule, PaymentModule, NotificationModule, SupportModule] })
export class AppModule {}
