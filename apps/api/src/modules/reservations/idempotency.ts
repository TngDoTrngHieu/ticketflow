import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';

export type IdempotencyScope = { userId: string; operation: string; key: string };

export function hashRequest(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export async function claimRequest<Response>(
  client: PoolClient,
  scope: IdempotencyScope,
  requestHash: string,
): Promise<{ response: Response; statusCode: number } | undefined> {
  const parameters = [scope.userId, scope.operation, scope.key, requestHash];
  const claimed = await client.query(
    `INSERT INTO idempotency_keys (user_id, operation, key, request_hash, expires_at)
     VALUES ($1, $2, $3, $4, clock_timestamp() + INTERVAL '24 hours')
     ON CONFLICT (user_id, operation, key) DO UPDATE
       SET request_hash = EXCLUDED.request_hash, status_code = NULL, response_json = NULL,
           expires_at = EXCLUDED.expires_at
       WHERE idempotency_keys.expires_at <= clock_timestamp()
     RETURNING key`,
    parameters,
  );
  if (claimed.rowCount === 1) return undefined;

  const { rows: [existing] } = await client.query<{
    request_hash: string; response_json: Response | null; status_code: number | null;
  }>(`SELECT request_hash, response_json, status_code FROM idempotency_keys
       WHERE user_id = $1 AND operation = $2 AND key = $3`, parameters.slice(0, 3));
  if (!existing || existing.status_code === null || existing.response_json === null) {
    throw new ApiProblem(503, 'RETRYABLE_BUSY', 'Previous request is not available yet');
  }
  if (existing.request_hash !== requestHash) {
    throw new ApiProblem(409, 'IDEMPOTENCY_KEY_REUSED', 'The key belongs to a different request');
  }
  return { response: existing.response_json, statusCode: existing.status_code };
}

export async function storeResponse(
  client: PoolClient, scope: IdempotencyScope, statusCode: number, response: unknown,
) {
  await client.query(
    `UPDATE idempotency_keys SET status_code = $4, response_json = $5::jsonb,
                                expires_at = clock_timestamp() + INTERVAL '24 hours'
     WHERE user_id = $1 AND operation = $2 AND key = $3`,
    [scope.userId, scope.operation, scope.key, statusCode, JSON.stringify(response)],
  );
}
