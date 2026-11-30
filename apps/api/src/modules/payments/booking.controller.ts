import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, RequireRoles } from '../auth/access.guard';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import type { AuthUser } from '../auth/auth.store';
import { BookingService } from './booking.service';

const uuid = z.uuid().transform(value => value.toLowerCase());
const cursorInput = z.strictObject({ id: uuid, createdAt: z.iso.datetime() });
const listInput = z.strictObject({
  limit: z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(100)).optional(),
  cursor: z.string().regex(/^[\w-]{1,180}$/).optional(),
});

function parseCursor(cursor: string | undefined) {
  if (!cursor) return null;
  try {
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor) throw new Error('Invalid cursor encoding');
    return cursorInput.parse(JSON.parse(decoded.toString('utf8')));
  } catch {
    throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid booking cursor');
  }
}

@Controller('api/v1')
@RequireRoles('BUYER')
export class BookingController {
  constructor(private readonly bookings: BookingService) {}

  @Get('me/bookings')
  list(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    const input = listInput.safeParse(query);
    if (!input.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid booking filters');
    return this.bookings.list(user.id, input.data.limit ?? 20, parseCursor(input.data.cursor));
  }

  @Get('bookings/:bookingId')
  get(@CurrentUser() user: AuthUser, @Param('bookingId') id: string) {
    const input = uuid.safeParse(id);
    if (!input.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid booking ID');
    return this.bookings.get(user.id, input.data);
  }
}
