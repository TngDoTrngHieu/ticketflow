import { Injectable } from '@nestjs/common';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { DatabaseService } from '../database/database.service';
import { CatalogCache } from '../redis/catalog-cache';
import type { CreateEventInput, CreateSeatsInput, DraftInput, PromotionInput } from './catalog.input';
import type { PoolClient } from 'pg';
import { eventImageLimit, type EventImage, type EventImageUpload } from './event-images';

type Venue = { id: string; name: string };
type VenueSummary = Venue & { seatCount: number };
type VenueSeat = { id: string; section: string; rowLabel: string; seatNumber: string };
type CatalogEvent = {
  id: string; venueId: string; title: string; status: 'DRAFT' | 'PUBLISHED';
  description: string; performers: string; images: EventImage[];
  saleStartsAt: Date; saleEndsAt: Date; salesClosedAt: Date | null; startsAt: Date; priceMinor: string; currency: 'VND';
};
type SeatMapRow = VenueSeat & { status: 'AVAILABLE' | 'HELD' | 'SOLD'; heldUntil: Date | null };

const eventFields = `id, venue_id AS "venueId", title, status, sale_starts_at AS "saleStartsAt",
  sale_ends_at AS "saleEndsAt", sales_closed_at AS "salesClosedAt", starts_at AS "startsAt",
  price_minor::text AS "priceMinor", currency, description, performers,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', image.id) ORDER BY image.position)
    FROM event_images image WHERE image.event_id = events.id), '[]'::jsonb) AS images`;
const seatFields = `id, section, row_label AS "rowLabel", seat_number AS "seatNumber"`;
const inventoryLimit = 2000;

function missing() {
  return new ApiProblem(404, 'NOT_FOUND', 'Catalog resource not found');
}

function alreadyPublished() {
  return new ApiProblem(409, 'EVENT_ALREADY_PUBLISHED', 'Only draft events can be edited');
}

async function lockDraft(client: PoolClient, eventId: string) {
  const { rows: [event] } = await client.query<{ status: CatalogEvent['status'] }>(
    'SELECT status FROM events WHERE id = $1 FOR UPDATE', [eventId],
  );
  if (!event) throw missing();
  if (event.status !== 'DRAFT') throw alreadyPublished();
}

function page<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items[limit - 1].id : null };
}

@Injectable()
export class CatalogService {
  constructor(private readonly database: DatabaseService, private readonly cache: CatalogCache) {}

  async createVenue(name: string): Promise<Venue> {
    const [venue] = await this.database.query<Venue>('INSERT INTO venues (name) VALUES ($1) RETURNING id, name', [name]);
    return venue;
  }

  async listVenues(limit: number, cursor?: string) {
    const rows = await this.database.query<VenueSummary>(`SELECT venue.id, venue.name,
      (SELECT count(*)::int FROM venue_seats WHERE venue_id = venue.id) AS "seatCount"
      FROM venues venue
      WHERE $1::uuid IS NULL OR (venue.name, venue.id) > (SELECT name, id FROM venues WHERE id = $1)
      ORDER BY venue.name, venue.id LIMIT $2`, [cursor ?? null, limit + 1]);
    return page(rows, limit);
  }

  private async requireVenue(venueId: string) {
    const [venue] = await this.database.query<{ id: string }>('SELECT id FROM venues WHERE id = $1', [venueId]);
    if (!venue) throw missing();
  }

  async listVenueSeats(venueId: string, limit: number, cursor?: string) {
    await this.requireVenue(venueId);
    const rows = await this.database.query<VenueSeat>(`SELECT ${seatFields} FROM venue_seats
      WHERE venue_id = $1 AND ($2::uuid IS NULL OR (section, row_label, seat_number, id) >
        (SELECT section, row_label, seat_number, id FROM venue_seats WHERE venue_id = $1 AND id = $2))
      ORDER BY section, row_label, seat_number, id LIMIT $3`, [venueId, cursor ?? null, limit + 1]);
    return page(rows, limit);
  }

  async listVenueEvents(venueId: string, limit: number, cursor?: string) {
    await this.requireVenue(venueId);
    const rows = await this.database.query<CatalogEvent>(`SELECT ${eventFields} FROM events
      WHERE venue_id = $1 AND ($2::uuid IS NULL OR (starts_at, id) <
        (SELECT starts_at, id FROM events WHERE venue_id = $1 AND id = $2))
      ORDER BY starts_at DESC, id DESC LIMIT $3`, [venueId, cursor ?? null, limit + 1]);
    return page(rows, limit);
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
      `INSERT INTO events (venue_id, title, sale_starts_at, sale_ends_at, starts_at, price_minor, currency, created_by, description, performers)
       SELECT id, $2, $3, $4, $5, $6, $7, $8, $9, $10 FROM venues WHERE id = $1 RETURNING ${eventFields}`,
      [input.venueId, input.title, input.saleStartsAt, input.saleEndsAt, input.startsAt, input.priceMinor, input.currency,
        createdBy, input.description ?? '', input.performers ?? ''],
    );
    if (!event) throw missing();
    return event;
  }

  async removeSeat(venueId: string, seatId: string) {
    await this.database.retryableTransaction(async client => {
      const venue = await client.query('SELECT id FROM venues WHERE id = $1 FOR UPDATE', [venueId]);
      if (!venue.rowCount) throw missing();
      const { rows: [seat] } = await client.query<{ inUse: boolean }>(`SELECT EXISTS (
        SELECT 1 FROM event_seats WHERE venue_id = $1 AND seat_id = $2
      ) AS "inUse" FROM venue_seats WHERE venue_id = $1 AND id = $2`, [venueId, seatId]);
      if (!seat) throw missing();
      if (seat.inUse) throw new ApiProblem(409, 'SEAT_IN_USE', 'Seat is part of a published event');
      await client.query('DELETE FROM venue_seats WHERE venue_id = $1 AND id = $2', [venueId, seatId]);
    });
  }

  async getEvent(id: string, includeDraft = false): Promise<CatalogEvent> {
    const [event] = await this.database.query<CatalogEvent>(
      `SELECT ${eventFields} FROM events WHERE id = $1 AND ($2::boolean OR status = 'PUBLISHED')`,
      [id, includeDraft],
    );
    if (!event) throw missing();
    return event;
  }

  async updateDraft(id: string, input: DraftInput): Promise<CatalogEvent> {
    const [event] = await this.database.query<CatalogEvent>(`UPDATE events SET title = $2,
      sale_starts_at = $3, sale_ends_at = $4, starts_at = $5, price_minor = $6, currency = $7,
      description = COALESCE($8, description), performers = COALESCE($9, performers)
      WHERE id = $1 AND status = 'DRAFT' RETURNING ${eventFields}`,
    [id, input.title, input.saleStartsAt, input.saleEndsAt, input.startsAt, input.priceMinor, input.currency,
      input.description ?? null, input.performers ?? null]);
    if (event) return event;
    await this.getEvent(id, true);
    throw alreadyPublished();
  }

  async updatePromotion(id: string, input: PromotionInput) {
    const [event] = await this.database.query<CatalogEvent>(`UPDATE events SET description = $2, performers = $3
      WHERE id = $1 RETURNING ${eventFields}`, [id, input.description, input.performers]);
    if (!event) throw missing();
    if (event.status === 'PUBLISHED') await this.cache.invalidate();
    return event;
  }

  async closeSales(id: string) {
    const event = await this.database.retryableTransaction(async client => {
      const { rows: [closed] } = await client.query<CatalogEvent>(`UPDATE events
        SET sales_closed_at = COALESCE(sales_closed_at, clock_timestamp())
        WHERE id = $1 AND status = 'PUBLISHED' RETURNING ${eventFields}`, [id]);
      return closed;
    });
    if (!event) {
      await this.getEvent(id, true);
      throw new ApiProblem(409, 'EVENT_NOT_PUBLISHED', 'Only published events can be closed for sales');
    }
    await this.cache.invalidate();
    return event;
  }

  addEventImages(eventId: string, uploads: EventImageUpload[]) {
    return this.database.retryableTransaction(async client => {
      await lockDraft(client, eventId);
      const { rows } = await client.query<EventImage & { digest: string; position: number }>(
        'SELECT id, digest, position FROM event_images WHERE event_id = $1 ORDER BY position', [eventId],
      );
      const existing = new Set(rows.map(image => image.digest));
      const pending = uploads.filter(upload => !existing.has(upload.digest));
      if (rows.length + pending.length > eventImageLimit) {
        throw new ApiProblem(409, 'EVENT_IMAGE_LIMIT', 'An event may have at most five images');
      }
      const offset = rows.at(-1)?.position ?? 0;
      const { rows: inserted } = await client.query<EventImage & { position: number }>(`INSERT INTO event_images
        (event_id, position, mime_type, content, digest)
        SELECT $1, ($2::integer + upload.ordinal)::integer, upload.mime, upload.content, upload.digest
        FROM unnest($3::text[], $4::bytea[], $5::text[]) WITH ORDINALITY AS upload(mime, content, digest, ordinal)
        RETURNING id, position`, [eventId, offset, pending.map(file => file.mimeType),
        pending.map(file => file.buffer), pending.map(file => file.digest)]);
      return { items: [...rows, ...inserted.sort((a, b) => a.position - b.position)].map(({ id }) => ({ id })) };
    });
  }

  removeEventImage(eventId: string, imageId: string) {
    return this.database.retryableTransaction(async client => {
      await lockDraft(client, eventId);
      await client.query('DELETE FROM event_images WHERE event_id = $1 AND id = $2', [eventId, imageId]);
    });
  }

  async getEventImage(eventId: string, imageId: string, includeDraft = false) {
    const [image] = await this.database.query<{ mimeType: string; content: Buffer }>(`SELECT image.mime_type AS "mimeType", image.content
      FROM event_images image JOIN events event ON event.id = image.event_id
      WHERE event.id = $1 AND image.id = $2 AND ($3::boolean OR event.status = 'PUBLISHED')`,
    [eventId, imageId, includeDraft]);
    if (!image) throw missing();
    return image;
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
    const event = await this.getEvent(eventId);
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
    return { eventId, serverTime, salesClosedAt: event.salesClosedAt, items };
  }

  supportDocuments() {
    return this.database.query<{ id: string; title: string; venue: string; performers: string; description: string }>(
      `SELECT e.id, e.title, v.name AS venue, e.performers, e.description
       FROM events e JOIN venues v ON v.id = e.venue_id
       WHERE e.status = 'PUBLISHED' AND e.starts_at >= statement_timestamp()
       ORDER BY e.starts_at, e.id LIMIT 500`);
  }

  supportEvents(eventIds: string[], terms: string[], upcoming: boolean, semanticIds: string[] = []) {
    // Only fixed column names enter this expression. Search terms remain query parameters.
    const vector = (column: string) => `to_tsvector('simple',
      translate(lower(regexp_replace(normalize(${column}, NFD), '[\u0300-\u036f]', '', 'g')), 'đĐ', 'dd'))`;
    const query = terms.filter(term => /^[a-z0-9]+$/.test(term)).join(' | ');
    return this.database.query<{
      id: string; title: string; venueName: string; startsAt: Date; saleStartsAt: Date; saleEndsAt: Date;
      priceMinor: string; availableSeats: number; performers: string; description: string; salesClosedAt: Date | null;
    }>(`WITH ranked AS MATERIALIZED (
      SELECT event.id, event.starts_at, event.id = ANY($1::uuid[]) AS selected,
        array_position($4::uuid[], event.id) AS semantic_rank,
        CASE WHEN $2 = '' THEN 0 ELSE ts_rank(
          setweight(${vector('event.title')}, 'A') ||
          setweight(${vector('event.performers')}, 'B') ||
          setweight(${vector('venue.name')}, 'C') ||
          setweight(${vector('event.description')}, 'D'), to_tsquery('simple', $2)) END AS score
      FROM events event JOIN venues venue ON venue.id = event.venue_id
      WHERE event.status = 'PUBLISHED' AND (event.id = ANY($1::uuid[]) OR event.starts_at >= statement_timestamp())
    ), matches AS (
      SELECT *, score + COALESCE(0.1 / semantic_rank, 0) AS relevance
      FROM ranked WHERE selected OR score > 0 OR $3::boolean OR semantic_rank IS NOT NULL
      ORDER BY selected DESC, relevance DESC, starts_at, id LIMIT 4
    )
    SELECT event.id, event.title, venue.name AS "venueName", event.starts_at AS "startsAt",
      event.sale_starts_at AS "saleStartsAt", event.sale_ends_at AS "saleEndsAt",
      event.sales_closed_at AS "salesClosedAt", event.price_minor::text AS "priceMinor",
      event.performers, event.description,
      (SELECT count(*)::int FROM event_seats seat WHERE seat.event_id = event.id AND seat.status = 'AVAILABLE') AS "availableSeats"
      FROM matches JOIN events event ON event.id = matches.id JOIN venues venue ON venue.id = event.venue_id
      ORDER BY matches.selected DESC, matches.relevance DESC, matches.starts_at, matches.id`, [eventIds, query, upcoming, semanticIds]);
  }
}
