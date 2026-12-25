import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthProblem } from '../auth/auth-problem';
import { momoCallback, vnpayCallback } from './sandbox-gateways';
import { PaymentResultService } from './payment-result.service';

@Controller('api/v1/payments/webhooks')
export class SandboxWebhookController {
  constructor(private readonly payments: PaymentResultService) {}

  @Post('momo')
  @HttpCode(204)
  async momo(@Body() body: unknown) {
    const callback = momoCallback(body);
    if (callback) await this.payments.handle(callback.event, callback.hash, 'momo');
  }

  @Get('vnpay')
  async vnpay(@Req() request: Request) {
    try {
      const callback = vnpayCallback(request.originalUrl.split('?')[1] ?? '');
      if (callback) await this.payments.handle(callback.event, callback.hash, 'vnpay');
      return { RspCode: '00', Message: 'Confirm Success' };
    } catch (error) {
      if (error instanceof AuthProblem) {
        if (error.code === 'INVALID_SIGNATURE') return { RspCode: '97', Message: 'Invalid signature' };
        if (error.code === 'INVALID_AMOUNT') return { RspCode: '04', Message: 'Invalid amount' };
        if (error.code === 'NOT_FOUND') return { RspCode: '01', Message: 'Order not found' };
      }
      return { RspCode: '99', Message: 'Unable to confirm notification' };
    }
  }
}
