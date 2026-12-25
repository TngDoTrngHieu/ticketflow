import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentUser, RequireRoles } from '../auth/access.guard';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import type { AuthUser } from '../auth/auth.store';
import { RateLimitService } from '../redis/rate-limit.service';
import { PaymentService } from './payment.service';
import { paymentMethods } from './sandbox-gateways';

const uuid = z.uuid().transform(value => value.toLowerCase());
const keyInput = z.string().regex(/^[A-Za-z0-9._~-]{1,128}$/);
const checkout = z.strictObject({ provider: z.enum(['simulator', 'momo', 'vnpay']).default('simulator') });
const result = z.strictObject({
  result: z.enum(['SUCCEEDED', 'FAILED']),
  delaySeconds: z.number().int().min(0).max(600).default(0),
});

function parse<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const input = schema.safeParse(value);
  if (!input.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid payment request');
  return input.data;
}

@Controller('api/v1')
@RequireRoles('BUYER')
export class PaymentController {
  constructor(private readonly payments: PaymentService, private readonly limits: RateLimitService) {}

  @Post('reservations/:reservationId/checkout')
  @HttpCode(200)
  async checkout(
    @CurrentUser() user: AuthUser,
    @Param('reservationId') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const { provider } = parse(checkout, body === undefined ? {} : body);
    const reservationId = parse(uuid, id);
    const idempotencyKey = parse(keyInput, key);
    await this.limits.checkout(user.id);
    return this.payments.checkout(user.id, reservationId, idempotencyKey, provider, request.ip);
  }

  @Get('payment-methods')
  methods() {
    return { items: paymentMethods() };
  }

  @Get('payments/:paymentId')
  get(@CurrentUser() user: AuthUser, @Param('paymentId') id: string) {
    return this.payments.get(user.id, parse(uuid, id));
  }

  @Post('demo/payments/:paymentId/result')
  @HttpCode(202)
  setResult(@CurrentUser() user: AuthUser, @Param('paymentId') id: string, @Body() body: unknown) {
    if (process.env.DEMO_PAYMENTS_ENABLED !== 'true') {
      throw new ApiProblem(404, 'NOT_FOUND', 'Payment not found');
    }
    return this.payments.simulate(user.id, parse(uuid, id), parse(result, body));
  }
}
