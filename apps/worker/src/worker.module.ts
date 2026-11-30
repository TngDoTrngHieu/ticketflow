import { Module } from '@nestjs/common';
import { ReservationSweeper } from './reservation-sweeper';

@Module({ providers: [ReservationSweeper] })
export class WorkerModule {}
