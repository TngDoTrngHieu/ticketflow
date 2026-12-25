import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, RequireRoles } from '../auth/access.guard';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import type { AuthUser } from '../auth/auth.store';
import { parseCreatedPage } from '../database/created-page';
import { BookingService } from './booking.service';

const uuid = z.uuid().transform(value => value.toLowerCase());
const checkInInput = z.strictObject({ code: uuid });
const confirmRefundInput = z.strictObject({ reference: z.string().trim().regex(/^[A-Za-z0-9._-]{1,100}$/) });
const salesQuery = z.strictObject({
  limit: z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(100)).default(20),
  cursor: uuid.optional(),
  search: z.string().trim().max(100).refine(value => !value.includes('\0')).default(''),
});

@Controller('api/v1')
export class BookingController {
  constructor(private readonly bookings: BookingService) {}

  @Get('admin/sales-reports')
  @RequireRoles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  salesReport(@Query() query: unknown) {
    const input = salesQuery.safeParse(query);
    if (!input.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid sales report query');
    return this.bookings.salesReport(input.data);
  }

  @Get('me/bookings')
  @RequireRoles('BUYER')
  list(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    const { limit, after } = parseCreatedPage(query);
    return this.bookings.list(user.id, limit, after);
  }

  @Get('bookings/:bookingId')
  @RequireRoles('BUYER')
  get(@CurrentUser() user: AuthUser, @Param('bookingId') id: string) {
    const input = uuid.safeParse(id);
    if (!input.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid booking ID');
    return this.bookings.get(user.id, input.data);
  }

  @Post('admin/events/:eventId/check-ins')
  @RequireRoles('ADMIN')
  @HttpCode(200)
  checkIn(@CurrentUser() user: AuthUser, @Param('eventId') id: string, @Body() body: unknown) {
    const event = uuid.safeParse(id);
    const input = checkInInput.safeParse(body);
    if (!event.success || !input.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid check-in request');
    return this.bookings.checkIn(event.data, input.data.code, user.id);
  }

  @Delete('admin/events/:eventId/tickets/:code')
  @RequireRoles('ADMIN')
  @HttpCode(204)
  deleteTicket(@CurrentUser() user: AuthUser, @Param('eventId') id: string, @Param('code') code: string) {
    const event = uuid.safeParse(id);
    const ticket = uuid.safeParse(code);
    if (!event.success || !ticket.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid ticket request');
    return this.bookings.refundTicket(event.data, ticket.data, user.id);
  }

  @Get('admin/events/:eventId/tickets/:code/refund')
  @RequireRoles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  refundInfo(@Param('eventId') id: string, @Param('code') code: string) {
    const event = uuid.safeParse(id);
    const ticket = uuid.safeParse(code);
    if (!event.success || !ticket.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid ticket request');
    return this.bookings.getRefundInfo(event.data, ticket.data);
  }

  @Post('admin/events/:eventId/tickets/:code/refund/start')
  @RequireRoles('ADMIN')
  @HttpCode(204)
  startExternalTicketRefund(@Param('eventId') id: string, @Param('code') code: string) {
    return this.setRefundPending(id, code, true);
  }

  @Delete('admin/events/:eventId/tickets/:code/refund')
  @RequireRoles('ADMIN')
  @HttpCode(204)
  cancelExternalTicketRefund(@Param('eventId') id: string, @Param('code') code: string) {
    return this.setRefundPending(id, code, false);
  }

  private setRefundPending(id: string, code: string, pending: boolean) {
    const event = uuid.safeParse(id);
    const ticket = uuid.safeParse(code);
    if (!event.success || !ticket.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid ticket request');
    return this.bookings.setExternalRefundPending(event.data, ticket.data, pending);
  }

  @Post('admin/events/:eventId/tickets/:code/refund')
  @RequireRoles('ADMIN')
  @HttpCode(204)
  confirmTicketRefund(@CurrentUser() user: AuthUser, @Param('eventId') id: string, @Param('code') code: string,
    @Body() body: unknown) {
    const event = uuid.safeParse(id);
    const ticket = uuid.safeParse(code);
    const input = confirmRefundInput.safeParse(body);
    if (!event.success || !ticket.success || !input.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid refund confirmation');
    return this.bookings.refundTicket(event.data, ticket.data, user.id, input.data.reference);
  }
}
