import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, StreamableFile, UploadedFiles,
  UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { CurrentUser, RequireRoles } from '../auth/access.guard';
import type { AuthUser } from '../auth/auth.store';
import { CatalogCache } from '../redis/catalog-cache';
import { catalogPageInput, draftInput, eventInput, parseCatalogInput, parseEventList, promotionInput, seatsInput, uuidInput, venueInput } from './catalog.input';
import { CatalogService } from './catalog.service';
import { eventImageLimit, eventImageMaxBytes, eventImageUploads } from './event-images';

@Controller('api/v1')
export class CatalogController {
  constructor(private readonly catalog: CatalogService, private readonly cache: CatalogCache) {}

  @Get('admin/venues')
  @RequireRoles('ADMIN')
  listVenues(@Query() query: unknown) {
    const { limit, cursor } = parseCatalogInput(catalogPageInput, query);
    return this.catalog.listVenues(limit, cursor);
  }

  @Post('admin/venues')
  @RequireRoles('ADMIN')
  createVenue(@Body() body: unknown) {
    return this.catalog.createVenue(parseCatalogInput(venueInput, body).name);
  }

  @Get('admin/venues/:venueId/seats')
  @RequireRoles('ADMIN')
  venueSeats(@Param('venueId') id: string, @Query() query: unknown) {
    const { limit, cursor } = parseCatalogInput(catalogPageInput, query);
    return this.catalog.listVenueSeats(parseCatalogInput(uuidInput, id), limit, cursor);
  }

  @Get('admin/venues/:venueId/events')
  @RequireRoles('ADMIN')
  venueEvents(@Param('venueId') id: string, @Query() query: unknown) {
    const { limit, cursor } = parseCatalogInput(catalogPageInput, query);
    return this.catalog.listVenueEvents(parseCatalogInput(uuidInput, id), limit, cursor);
  }

  @Post('admin/venues/:venueId/seats')
  @RequireRoles('ADMIN')
  addSeats(@Param('venueId') id: string, @Body() body: unknown) {
    return this.catalog.addSeats(parseCatalogInput(uuidInput, id), parseCatalogInput(seatsInput, body).items);
  }

  @Delete('admin/venues/:venueId/seats/:seatId')
  @RequireRoles('ADMIN')
  @HttpCode(204)
  removeSeat(@Param('venueId') venueId: string, @Param('seatId') seatId: string) {
    return this.catalog.removeSeat(parseCatalogInput(uuidInput, venueId), parseCatalogInput(uuidInput, seatId));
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

  @Put('admin/events/:eventId')
  @RequireRoles('ADMIN')
  updateDraft(@Param('eventId') id: string, @Body() body: unknown) {
    return this.catalog.updateDraft(parseCatalogInput(uuidInput, id), parseCatalogInput(draftInput, body));
  }

  @Put('admin/events/:eventId/promotion')
  @RequireRoles('ADMIN')
  updatePromotion(@Param('eventId') id: string, @Body() body: unknown) {
    return this.catalog.updatePromotion(parseCatalogInput(uuidInput, id), parseCatalogInput(promotionInput, body));
  }

  @Post('admin/events/:eventId/images')
  @RequireRoles('ADMIN')
  @UseInterceptors(FilesInterceptor('images', eventImageLimit, {
    limits: { fileSize: eventImageMaxBytes, files: eventImageLimit, fields: 0, parts: eventImageLimit + 1 },
  }))
  async addEventImages(@Param('eventId') id: string, @UploadedFiles() files: Parameters<typeof eventImageUploads>[0]) {
    return this.catalog.addEventImages(parseCatalogInput(uuidInput, id), await eventImageUploads(files));
  }

  @Delete('admin/events/:eventId/images/:imageId')
  @RequireRoles('ADMIN')
  @HttpCode(204)
  removeEventImage(@Param('eventId') id: string, @Param('imageId') imageId: string) {
    return this.catalog.removeEventImage(parseCatalogInput(uuidInput, id), parseCatalogInput(uuidInput, imageId));
  }

  @Get('admin/events/:eventId/images/:imageId')
  @RequireRoles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  adminImage(@Param('eventId') id: string, @Param('imageId') imageId: string) {
    return this.readImage(id, imageId, true);
  }

  @Get('events/:eventId/images/:imageId')
  @Header('X-Content-Type-Options', 'nosniff')
  publicImage(@Param('eventId') id: string, @Param('imageId') imageId: string) {
    return this.readImage(id, imageId, false);
  }

  private async readImage(id: string, imageId: string, includeDraft: boolean) {
    const image = await this.catalog.getEventImage(parseCatalogInput(uuidInput, id), parseCatalogInput(uuidInput, imageId), includeDraft);
    return new StreamableFile(image.content, { type: image.mimeType });
  }

  @Post('admin/events/:eventId/publish')
  @RequireRoles('ADMIN')
  @HttpCode(200)
  publish(@Param('eventId') id: string) {
    return this.catalog.publish(parseCatalogInput(uuidInput, id));
  }

  @Post('admin/events/:eventId/close-sales')
  @RequireRoles('ADMIN')
  @HttpCode(200)
  closeSales(@Param('eventId') id: string) {
    return this.catalog.closeSales(parseCatalogInput(uuidInput, id));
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
