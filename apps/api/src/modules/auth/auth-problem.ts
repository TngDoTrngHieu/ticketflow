import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';

export class AuthProblem extends HttpException {
  constructor(status: number, readonly code: string, readonly title: string, readonly retryAfter?: number) {
    super(title, status);
  }
}

@Catch(AuthProblem)
export class AuthProblemFilter implements ExceptionFilter<AuthProblem> {
  catch(problem: AuthProblem, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const requestId = String(response.getHeader('X-Request-Id') ?? randomUUID());
    response.setHeader('X-Request-Id', requestId);
    if (problem.retryAfter !== undefined) response.setHeader('Retry-After', problem.retryAfter);
    response.status(problem.getStatus()).type('application/problem+json').json({
      type: `urn:ticketflow:problem:${problem.code.toLowerCase().replaceAll('_', '-')}`,
      title: problem.title,
      status: problem.getStatus(),
      code: problem.code,
      requestId,
    });
  }
}
