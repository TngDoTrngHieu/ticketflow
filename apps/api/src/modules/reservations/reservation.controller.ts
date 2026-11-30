import { Body, Controller, Get, Headers, HttpCode, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser, RequireRoles } from '../auth/access.guard';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import type { AuthUser } from '../auth/auth.store';
import { ownerScope } from '../auth/ownership';
import { RateLimitService } from '../redis/rate-limit.service';
import { ReservationService } from './reservation.service';

const uuid = z.uuid().transform(value => value.toLowerCase());
const holdInput = z.strictObject({
  seatIds: z.array(uuid).min(1).max(4).refine(values => new Set(values).size === values.length),
});
const keyInput = z.string().regex(/^[A-Za-z0-9._~-]{1,128}$/);

function parse<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid reservation request');
  return result.data;
}

@Controller('api/v1')
@RequireRoles('BUYER')
export class ReservationController {
  constructor(private readonly reservations: ReservationService, private readonly limits: RateLimitService) {}

  @Post('events/:eventId/reservations')
  async hold(
    @CurrentUser() user: AuthUser,
    @Param('eventId') eventId: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const userId = ownerScope(user).userId;
    const scopedEvent = parse(uuid, eventId);
    const { seatIds } = parse(holdInput, body);
    const idempotencyKey = parse(keyInput, key);
    await this.limits.hold(userId);
    const result = await this.reservations.hold(userId, scopedEvent, seatIds, idempotencyKey);
    response.location(`/api/v1/reservations/${result.id}`);
    return result;
  }

  @Get('reservations/:reservationId')
  get(@CurrentUser() user: AuthUser, @Param('reservationId') reservationId: string) {
    return this.reservations.findOwned(ownerScope(user).userId, parse(uuid, reservationId));
  }

  @Post('reservations/:reservationId/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('reservationId') reservationId: string) {
    return this.reservations.cancel(ownerScope(user).userId, parse(uuid, reservationId));
  }
}
