import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser, RequireRoles } from '../auth/access.guard';
import type { AuthUser } from '../auth/auth.store';
import { parseCreatedPage } from '../database/created-page';
import { NotificationService } from './notification.service';

@Controller('api/v1/me/notifications')
@RequireRoles('BUYER')
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: unknown) {
    const { limit, after } = parseCreatedPage(query);
    return this.notifications.list(user.id, limit, after);
  }
}
