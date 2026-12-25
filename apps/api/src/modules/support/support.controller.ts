import { Body, Controller, Get, Header, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthProblem } from '../auth/auth-problem';
import { SupportService } from './support.service';

const turn = z.string().trim().min(1).max(600);
const input = z.strictObject({
  mode: z.enum(['gemini', 'retrieval', 'local']).default('gemini'),
  message: z.string().trim().min(1).max(240),
  history: z.array(z.strictObject({ role: z.enum(['user', 'assistant']), text: turn })).max(4).default([]),
  eventIds: z.array(z.uuid()).max(4).default([]),
});

@Controller('api/v1/support/chat')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  status() {
    return { enabled: this.support.enabled, retrievalEnabled: this.support.retrievalEnabled, localEnabled: this.support.localEnabled };
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  answer(@Body() body: unknown, @Req() request: Request) {
    const parsed = input.safeParse(body);
    if (!parsed.success) throw new AuthProblem(400, 'VALIDATION_ERROR', 'Invalid support message');
    return this.support.answer(parsed.data, request.ip ?? request.socket.remoteAddress ?? 'unknown');
  }
}
