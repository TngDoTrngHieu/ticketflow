import { Body, Controller, Headers, HttpCode, Post, Req, type RawBodyRequest } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { PaymentResultService, type PaymentResult } from './payment-result.service';

const uuid = z.uuid().transform(value => value.toLowerCase());
const eventInput = z.strictObject({
  eventId: uuid,
  providerRef: uuid,
  status: z.enum(['SUCCEEDED', 'FAILED']),
  amountMinor: z.string().regex(/^[1-9][0-9]{0,18}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  occurredAt: z.iso.datetime(),
}) satisfies z.ZodType<PaymentResult & { occurredAt: string }>;

function validSignature(secret: string, rawBody: Buffer | undefined, timestamp?: string, signature?: string) {
  if (!rawBody || !timestamp || !/^\d{10}$/.test(timestamp) || !signature || !/^[0-9a-f]{64}$/.test(signature)) {
    return false;
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;
  const digest = createHmac('sha256', secret).update(timestamp).update('.').update(rawBody).digest();
  return timingSafeEqual(digest, Buffer.from(signature, 'hex'));
}

@Controller('api/v1/payments/webhooks')
export class SimulatorWebhookController {
  constructor(private readonly webhook: PaymentResultService) {}

  @Post('simulator')
  @HttpCode(200)
  ingest(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-sim-timestamp') timestamp: string | undefined,
    @Headers('x-sim-signature') signature: string | undefined,
    @Body() body: unknown,
  ) {
    const secret = process.env.SIM_WEBHOOK_SECRET;
    if (!secret || secret.length < 32) throw new ApiProblem(503, 'DEPENDENCY_UNAVAILABLE', 'Simulator signing is unavailable');
    const rawBody = request.rawBody;
    if (!rawBody || !validSignature(secret, rawBody, timestamp, signature)) {
      throw new ApiProblem(401, 'INVALID_SIGNATURE', 'Invalid simulator signature');
    }
    const event = eventInput.safeParse(body);
    if (!event.success) throw new ApiProblem(400, 'INVALID_PAYLOAD', 'Invalid simulator event');
    return this.webhook.handle(event.data, createHash('sha256').update(rawBody).digest('hex'));
  }
}
