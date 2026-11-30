import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, RequireRoles } from '../auth/access.guard';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import type { AuthUser } from '../auth/auth.store';
import { parseCreatedPage } from '../database/created-page';
import { BookingService } from './booking.service';

const uuid = z.uuid().transform(value => value.toLowerCase());

@Controller('api/v1')
@RequireRoles('BUYER')
export class BookingController {
  constructor(private readonly bookings: BookingService) {}

  @Get('me/bookings')
  list(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    const { limit, after } = parseCreatedPage(query);
    return this.bookings.list(user.id, limit, after);
  }

  @Get('bookings/:bookingId')
  get(@CurrentUser() user: AuthUser, @Param('bookingId') id: string) {
    const input = uuid.safeParse(id);
    if (!input.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid booking ID');
    return this.bookings.get(user.id, input.data);
  }
}
