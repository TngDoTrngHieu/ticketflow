import { Module } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { HealthModule } from './modules/health/health.module';
import { PaymentModule } from './modules/payments/payment.module';
import { ReservationModule } from './modules/reservations/reservation.module';

@Module({ imports: [HealthModule, AuthModule, CatalogModule, ReservationModule, PaymentModule] })
export class AppModule {}
