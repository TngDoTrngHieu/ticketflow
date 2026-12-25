import { Logger } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service';
import type { PaymentResultService } from './payment-result.service';
import { queryMoMo, queryVnpay, type SandboxProvider } from './sandbox-gateways';

const logger = new Logger('SandboxReconciliation');

export async function reconcileSandbox(database: DatabaseService, results: PaymentResultService, provider: SandboxProvider) {
  const pending = await database.query<{ ref: string; amount: string; created: Date }>(`
    SELECT provider_ref AS ref, amount_minor::text AS amount, created_at AS created FROM payments
    WHERE provider = $1 AND status = 'PENDING' AND NOT review_required
      AND created_at > statement_timestamp() - interval '1 hour'
    ORDER BY created_at DESC`, [provider]);
  for (let i = 0; i < pending.length; i += 4) {
    await Promise.all(pending.slice(i, i + 4).map(async ({ ref, amount, created }) => {
      try {
        const reply = provider === 'momo' ? await queryMoMo(ref, amount) : await queryVnpay(ref, amount, created);
        if (reply) await results.handle(reply.event, reply.hash, provider);
      } catch {
        logger.warn(`${provider} lookup failed. Retrying on the next sweep.`);
      }
    }));
  }
}
