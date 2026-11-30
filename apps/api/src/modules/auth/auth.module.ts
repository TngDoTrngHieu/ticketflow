import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthStore } from './auth.store';

@Module({ controllers: [AuthController], providers: [AuthService, AuthStore] })
export class AuthModule {}
