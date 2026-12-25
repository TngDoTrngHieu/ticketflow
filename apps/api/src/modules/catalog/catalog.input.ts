import { z } from 'zod';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';

const label = (max: number) => z.string().trim().min(1).max(max);
const timestamp = z.iso.datetime({ offset: true }).transform(value => new Date(value));
export const uuidInput = z.uuid();
export const venueInput = z.strictObject({ name: label(160) });
export const seatsInput = z.strictObject({
  items: z.array(z.strictObject({ section: label(40), rowLabel: label(24), seatNumber: label(24) })).min(1).max(100),
});
export const promotionInput = z.strictObject({
  description: z.string().trim().max(2000).refine(value => !value.includes('\0')),
  performers: z.string().trim().max(1200).refine(value => !value.includes('\0')),
});
const eventDetails = promotionInput.partial().extend({
  title: label(200),
  saleStartsAt: timestamp,
  saleEndsAt: timestamp,
  startsAt: timestamp,
  priceMinor: z.string().regex(/^[1-9][0-9]{0,18}$/)
    .pipe(z.string().refine(value => BigInt(value) <= 9_223_372_036_854_775_807n)),
  currency: z.literal('VND'),
});
function orderedDates(input: { saleStartsAt: Date; saleEndsAt: Date; startsAt: Date }) {
  return input.saleStartsAt < input.saleEndsAt && input.saleEndsAt <= input.startsAt;
}
export const eventInput = eventDetails.extend({ venueId: uuidInput }).refine(orderedDates);
export const draftInput = eventDetails.refine(orderedDates);
const cursorInput = z.strictObject({ startsAt: z.iso.datetime(), id: uuidInput });
const pageLimit = z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(100)).default(20);
export const catalogPageInput = z.strictObject({ limit: pageLimit, cursor: uuidInput.optional() });
const listInput = z.strictObject({
  limit: pageLimit,
  cursor: z.string().regex(/^[\w-]{1,180}$/).optional(),
});

export function parseCatalogInput<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid catalog request');
  return result.data;
}

export function parseEventList(input: unknown) {
  const { limit, cursor } = parseCatalogInput(listInput, input);
  if (!cursor) return { limit, after: null };
  try {
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor) throw new Error('Invalid cursor encoding');
    return { limit, after: cursorInput.parse(JSON.parse(decoded.toString('utf8'))) };
  } catch {
    throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid event cursor');
  }
}

export type CreateEventInput = z.output<typeof eventInput>;
export type DraftInput = z.output<typeof draftInput>;
export type PromotionInput = z.output<typeof promotionInput>;
export type CreateSeatsInput = z.output<typeof seatsInput>['items'];
