import { Module } from '@nestjs/common';
import { NotificationWorker } from './notification-worker';
import { ReservationSweeper } from './reservation-sweeper';
import { SimulatorDelivery } from './simulator-delivery';

@Module({ providers: [ReservationSweeper, SimulatorDelivery, NotificationWorker] })
export class WorkerModule {}
