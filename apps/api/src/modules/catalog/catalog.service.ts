import { Injectable } from '@nestjs/common';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { DatabaseService } from '../database/database.service';
import { CatalogCache } from '../redis/catalog-cache';
import type { CreateEventInput, CreateSeatsInput } from './catalog.input';

type Venue = { id: string; name: string };
type VenueSeat = { id: string; section: string; rowLabel: string; seatNumber: string };
type CatalogEvent = {
  id: string; venueId: string; title: string; status: 'DRAFT' | 'PUBLISHED';
  saleStartsAt: Date; saleEndsAt: Date; startsAt: Date; priceMinor: string; currency: 'VND';
};
type SeatMapRow = VenueSeat & { status: 'AVAILABLE' | 'HELD' | 'SOLD'; heldUntil: Date | null };

const eventFields = `id, venue_id AS "venueId", title, status, sale_starts_at AS "saleStartsAt",
  sale_ends_at AS "saleEndsAt", starts_at AS "startsAt", price_minor::text AS "priceMinor", currency`;
const seatFields = `id, section, row_label AS "rowLabel", seat_number AS "seatNumber"`;
const inventoryLimit = 2000;

function missing() {
  return new ApiProblem(404, 'NOT_FOUND', 'Catalog resource not found');
}

@Injectable()
export class CatalogService {
  constructor(private readonly database: DatabaseService, private readonly cache: CatalogCache) {}

  async createVenue(name: string): Promise<Venue> {
    const [venue] = await this.database.query<Venue>('INSERT INTO venues (name) VALUES ($1) RETURNING id, name', [name]);
    return venue;
  }

  async addSeats(venueId: string, items: CreateSeatsInput) {
    return this.database.transaction(async client => {
      const venue = await client.query('SELECT id FROM venues WHERE id = $1 FOR UPDATE', [venueId]);
      if (venue.rowCount === 0) throw missing();
      const { rows } = await client.query<VenueSeat>(
        `INSERT INTO venue_seats (venue_id, section, row_label, seat_number)
         SELECT $1, section, "rowLabel", "seatNumber"
         FROM jsonb_to_recordset($2::jsonb) AS seats(section text, "rowLabel" text, "seatNumber" text)
         ON CONFLICT (venue_id, section, row_label, seat_number) DO NOTHING RETURNING ${seatFields}`,
        [venueId, JSON.stringify(items)],
      );
      if (rows.length !== items.length) throw new ApiProblem(409, 'DUPLICATE_SEAT', 'A venue seat is duplicated');
      return { items: rows };
    });
  }

  async createEvent(input: CreateEventInput, createdBy: string): Promise<CatalogEvent> {
    const [event] = await this.database.query<CatalogEvent>(
      `INSERT INTO events (venue_id, title, sale_starts_at, sale_ends_at, starts_at, price_minor, currency, created_by)
       SELECT id, $2, $3, $4, $5, $6, $7, $8 FROM venues WHERE id = $1 RETURNING ${eventFields}`,
      [input.venueId, input.title, input.saleStartsAt, input.saleEndsAt, input.startsAt, input.priceMinor, input.currency, createdBy],
    );
    if (!event) throw missing();
    return event;
  }

  async getEvent(id: string, includeDraft = false): Promise<CatalogEvent> {
    const [event] = await this.database.query<CatalogEvent>(
      `SELECT ${eventFields} FROM events WHERE id = $1 AND ($2::boolean OR status = 'PUBLISHED')`,
      [id, includeDraft],
    );
    if (!event) throw missing();
    return event;
  }

  async publish(id: string): Promise<CatalogEvent> {
    const event = await this.database.transaction(async client => {
      const { rows: [event] } = await client.query<CatalogEvent>(
        `SELECT ${eventFields} FROM events WHERE id = $1 FOR UPDATE`, [id],
      );
      if (!event) throw missing();
      if (event.status === 'PUBLISHED') return event;

      await client.query('SELECT id FROM venues WHERE id = $1 FOR UPDATE', [event.venueId]);
      const { rows: seats } = await client.query<{ id: string }>(
        'SELECT id FROM venue_seats WHERE venue_id = $1 ORDER BY id LIMIT $2',
        [event.venueId, inventoryLimit + 1],
      );
      if (seats.length === 0 || seats.length > inventoryLimit) {
        throw new ApiProblem(409, 'EVENT_NOT_PUBLISHABLE', 'An event must have between 1 and 2000 seats');
      }
      await client.query(
        `INSERT INTO event_seats (event_id, seat_id, venue_id)
         SELECT $1, seat_id, $2 FROM unnest($3::uuid[]) AS seat(seat_id)`,
        [id, event.venueId, seats.map(seat => seat.id)],
      );
      const { rows: [published] } = await client.query<CatalogEvent>(
        `UPDATE events SET status = 'PUBLISHED' WHERE id = $1 RETURNING ${eventFields}`, [id],
      );
      return published;
    });
    await this.cache.invalidate();
    return event;
  }

  async listEvents(limit: number, after: { startsAt: string; id: string } | null) {
    const rows = await this.database.query<CatalogEvent>(
      `SELECT ${eventFields} FROM events WHERE status = 'PUBLISHED'
       AND ($1::timestamptz IS NULL OR (starts_at, id) > ($1::timestamptz, $2::uuid))
       ORDER BY starts_at, id LIMIT $3`,
      [after?.startsAt ?? null, after?.id ?? null, limit + 1],
    );
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const nextCursor = rows.length > limit && last
      ? Buffer.from(JSON.stringify({ startsAt: last.startsAt.toISOString(), id: last.id })).toString('base64url')
      : null;
    return { items, nextCursor };
  }

  async seatMap(eventId: string) {
    await this.getEvent(eventId);
    const items = await this.database.query<SeatMapRow>(
      `SELECT seats.id, seats.section, seats.row_label AS "rowLabel", seats.seat_number AS "seatNumber",
              inventory.status, reservation.expires_at AS "heldUntil"
       FROM event_seats inventory
       JOIN venue_seats seats ON (seats.venue_id, seats.id) = (inventory.venue_id, inventory.seat_id)
       LEFT JOIN reservations reservation ON (reservation.event_id, reservation.id) = (inventory.event_id, inventory.reservation_id)
       WHERE inventory.event_id = $1 ORDER BY seats.section, seats.row_label, seats.seat_number, seats.id`,
      [eventId],
    );
    const [{ serverTime }] = await this.database.query<{ serverTime: Date }>('SELECT clock_timestamp() AS "serverTime"');
    return { eventId, serverTime, items };
  }
}
