import { Injectable } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { AuthProblem } from '../auth/auth-problem';
import { CatalogService } from '../catalog/catalog.service';
import { RateLimitService } from '../redis/rate-limit.service';
import { supportPrompt } from './support.prompt';
import { combine, LocalRag } from './local-rag';

type SupportInput = {
  mode: 'gemini' | 'retrieval' | 'local';
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  eventIds: string[];
};

const answerSchema = z.object({
  candidates: z.array(z.object({
    finishReason: z.string(),
    content: z.object({ parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })) }),
  })),
});

const privateValue = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}|\b(?:\d[ -]?){12,19}\b|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b(?:sk-|AQ\.|AIza)[a-z0-9_-]{12,}|(?:otp|mật khẩu|mat khau|password|token|api key)\s*(?::|=|là|la)\s*\S|^\s*\d{4,8}\s*$/i;
const defaultModel = 'gemini-3.5-flash-lite';

function apiKey() {
  const configured = process.env.GEMINI_API_KEY?.trim();
  if (configured) return configured;
  try {
    return readFileSync('/run/secrets/ticketflow_gemini_api_key', 'utf8').trim();
  } catch {
    return '';
  }
}

function unavailable() {
  return new AuthProblem(503, 'SUPPORT_AI_UNAVAILABLE', 'AI support is unavailable');
}

@Injectable()
export class SupportService {
  constructor(private readonly catalog: CatalogService, private readonly limiter: RateLimitService, private readonly rag: LocalRag) {}

  get localEnabled() {
    return this.limiter.enabled && this.rag.enabled;
  }

  get enabled() {
    return this.limiter.enabled && Boolean(apiKey());
  }

  get retrievalEnabled() {
    return this.limiter.enabled;
  }

  async answer(input: SupportInput, ip: string) {
    const key = input.mode === 'gemini' ? apiKey() : '';
    if (!this.limiter.enabled || (input.mode === 'gemini' && !key) || (input.mode === 'local' && !this.localEnabled)) throw unavailable();
    if (privateValue.test(input.message)) {
      throw new AuthProblem(400, 'PRIVATE_CHAT_CONTENT', 'Remove private data before using AI support');
    }
    await this.limiter.supportChat(ip);
    const history = input.history.filter(turn => !privateValue.test(turn.text));
    const previous = [...history].reverse().find(turn => turn.role === 'user');
    const ranked = await this.rag.search(input.message).catch(() => []);
    const { knowledge, terms, upcoming, semanticIds } = combine(input.message, previous?.text, ranked);
    const events = terms.length || upcoming || input.eventIds.length || semanticIds.length
      ? await this.catalog.supportEvents(input.eventIds, terms, upcoming, semanticIds) : [];
    const now = new Date();
    const passages = new Map<{ kind: 'guide' | 'event'; title: string; detail: string }, string>();
    const sources = [
      ...knowledge.map(({ title, detail }) => ({ kind: 'guide' as const, title, detail })),
      ...events.map(event => {
        const date = event.startsAt.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
        const sale = event.salesClosedAt || now >= event.saleEndsAt ? 'Đã đóng bán'
          : now < event.saleStartsAt ? 'Chưa mở bán' : `${event.availableSeats} ghế trống lúc tra cứu`;
        const price = BigInt(event.priceMinor).toLocaleString('vi-VN');
        const performers = event.performers ? ` · Nghệ sĩ: ${event.performers}` : '';
        const source = { kind: 'event' as const, title: event.title,
          detail: `${event.venueName} · ${date} (giờ Việt Nam) · ${price} VND · ${sale}${performers}${event.description ? ' · ' + event.description : ''}` };
        const passage = ranked.find(match => match.eventId === event.id && match.passage)?.passage;
        // Do not reintroduce text edited since the last embedding refresh.
        if (passage && !source.detail.slice(0, 550).includes(passage) &&
            `${event.performers}\n${event.description}`.includes(passage)) passages.set(source, passage);
        return source;
      }),
    ];
    if (!sources.length) return {
      answer: 'Mình chưa tìm thấy nguồn phù hợp. Bạn cho biết tên sự kiện, nghệ sĩ hoặc vấn đề cần hỗ trợ nhé.', sources,
    };
    // Always quote booking limits and refund rules verbatim, across providers.
    if (knowledge.some(item => item.exact)) {
      const policy = knowledge.map(guide => guide.detail).join('\n');
      return { answer: events.length ? policy + '\nXem thông tin sự kiện trong nguồn tra cứu.' : policy, sources };
    }
    if (input.mode === 'local') {
      const answer = await this.rag.generate(input.message, sources, passages).catch(() => '');
      if (answer && !privateValue.test(answer)) return { answer, sources };
      return { answer: 'AI cục bộ chưa trả lời được. Hãy mở nguồn tra cứu bên dưới để xem thông tin gốc.', sources };
    }
    if (input.mode === 'retrieval') {
      const answer = sources.map(source => source.kind === 'guide' ? source.detail : `${source.title} · ${source.detail}`).join('\n');
      return { answer: answer.length > 1200 ? 'Mở nguồn tra cứu bên dưới để xem đầy đủ từng kết quả.' : answer, sources };
    }
    const context = JSON.stringify({ currentTime: now.toISOString(), publishedEvents: events.map(({ id, ...event }) => {
      void id;
      return event;
    }),
      knowledge, history, question: input.message });

    try {
      const model = process.env.GEMINI_SUPPORT_MODEL?.trim() || defaultModel;
      const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', redirect: 'error',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: supportPrompt }] },
          contents: [{ role: 'user', parts: [{ text: context }] }],
          generationConfig: {
            maxOutputTokens: 350,
            ...(model === defaultModel ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {}),
          },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw unavailable();
      const parsed = answerSchema.parse(await response.json());
      const answer = parsed.candidates.find(candidate => candidate.finishReason === 'STOP')?.content.parts
        .filter(part => !part.thought)
        .map(part => part.text ?? '').join('\n').trim();
      if (answer && !privateValue.test(answer)) return { answer: answer.slice(0, 1200), sources };
    } catch { /* Upstream details can contain sensitive data. */ }
    throw unavailable();
  }
}
