import { Module } from '@nestjs/common';
import { ReservationSweeper } from './reservation-sweeper';
import { SimulatorDelivery } from './simulator-delivery';

@Module({ providers: [ReservationSweeper, SimulatorDelivery] })
export class WorkerModule {}
