import { z } from 'zod';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';

const cursorInput = z.strictObject({ id: z.uuid(), createdAt: z.iso.datetime() });
const listInput = z.strictObject({
  limit: z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).pipe(z.number().max(100)).optional(),
  cursor: z.string().regex(/^[\w-]{1,180}$/).optional(),
});

export type CreatedCursor = z.output<typeof cursorInput>;

export function parseCreatedPage(query: unknown) {
  const result = listInput.safeParse(query);
  if (!result.success) throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid page filters');
  const { limit = 20, cursor } = result.data;
  if (!cursor) return { limit, after: null };
  try {
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor) throw new Error('Invalid cursor encoding');
    return { limit, after: cursorInput.parse(JSON.parse(decoded.toString('utf8'))) };
  } catch {
    throw new ApiProblem(400, 'VALIDATION_ERROR', 'Invalid page cursor');
  }
}

export function createdPage<Row extends CreatedCursor>(rows: Row[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  const nextCursor = rows.length > limit && last
    ? Buffer.from(JSON.stringify({ id: last.id, createdAt: last.createdAt })).toString('base64url') : null;
  return { items, nextCursor };
}
