import { Injectable } from '@nestjs/common';
import { createdPage, type CreatedCursor } from '../database/created-page';
import { DatabaseService } from '../database/database.service';

type Notification = CreatedCursor & { eventId: string; bookingId: string; kind: 'BOOKING_CONFIRMED' };

@Injectable()
export class NotificationService {
  constructor(private readonly database: DatabaseService) {}

  async list(userId: string, limit: number, cursor: CreatedCursor | null) {
    const rows = await this.database.query<Notification>(`SELECT id, event_id AS "eventId", booking_id AS "bookingId", kind,
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
      FROM notifications WHERE user_id = $1
        AND ($2::timestamptz IS NULL OR (created_at, id) < ($2, $3::uuid))
      ORDER BY created_at DESC, id DESC LIMIT $4`,
    [userId, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1]);
    return createdPage(rows, limit);
  }
}
