import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AccessGuard } from './access.guard';
import { AuthProblemFilter } from './auth-problem';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthStore } from './auth.store';

@Module({
  controllers: [AuthController],
  providers: [AuthService, AuthStore, AccessGuard, { provide: APP_FILTER, useClass: AuthProblemFilter }],
  exports: [AuthService, AccessGuard],
})
export class AuthModule {}
