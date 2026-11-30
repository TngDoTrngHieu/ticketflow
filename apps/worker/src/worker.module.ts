import { Module } from '@nestjs/common';
import { NotificationWorker } from './notification-worker';
import { ReservationSweeper } from './reservation-sweeper';
import { SimulatorDelivery } from './simulator-delivery';
import { WorkerMetrics } from './worker-metrics';

@Module({ providers: [WorkerMetrics, ReservationSweeper, SimulatorDelivery, NotificationWorker] })
export class WorkerModule {}
