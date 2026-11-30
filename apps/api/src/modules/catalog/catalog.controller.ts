import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentUser, RequireRoles } from '../auth/access.guard';
import type { AuthUser } from '../auth/auth.store';
import { CatalogCache } from '../redis/catalog-cache';
import { eventInput, parseCatalogInput, parseEventList, seatsInput, uuidInput, venueInput } from './catalog.input';
import { CatalogService } from './catalog.service';

@Controller('api/v1')
export class CatalogController {
  constructor(private readonly catalog: CatalogService, private readonly cache: CatalogCache) {}

  @Post('admin/venues')
  @RequireRoles('ADMIN')
  createVenue(@Body() body: unknown) {
    return this.catalog.createVenue(parseCatalogInput(venueInput, body).name);
  }

  @Post('admin/venues/:venueId/seats')
  @RequireRoles('ADMIN')
  addSeats(@Param('venueId') id: string, @Body() body: unknown) {
    return this.catalog.addSeats(parseCatalogInput(uuidInput, id), parseCatalogInput(seatsInput, body).items);
  }

  @Post('admin/events')
  @RequireRoles('ADMIN')
  createEvent(@Body() body: unknown, @CurrentUser() user: AuthUser) {
    return this.catalog.createEvent(parseCatalogInput(eventInput, body), user.id);
  }

  @Get('admin/events/:eventId')
  @RequireRoles('ADMIN')
  adminEvent(@Param('eventId') id: string) {
    return this.catalog.getEvent(parseCatalogInput(uuidInput, id), true);
  }

  @Post('admin/events/:eventId/publish')
  @RequireRoles('ADMIN')
  @HttpCode(200)
  publish(@Param('eventId') id: string) {
    return this.catalog.publish(parseCatalogInput(uuidInput, id));
  }

  @Get('events')
  list(@Query() query: unknown) {
    const { limit, after } = parseEventList(query);
    return this.cache.read(['events', limit, after], () => this.catalog.listEvents(limit, after));
  }

  @Get('events/:eventId')
  event(@Param('eventId') id: string) {
    const eventId = parseCatalogInput(uuidInput, id);
    return this.cache.read(['event', eventId], () => this.catalog.getEvent(eventId));
  }

  @Get('events/:eventId/seats')
  seats(@Param('eventId') id: string) {
    return this.catalog.seatMap(parseCatalogInput(uuidInput, id));
  }
}
