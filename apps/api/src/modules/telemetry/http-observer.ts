import type { LoggerService } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { ApiMetrics } from './api-metrics';

const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

export function observeHttp(metrics: ApiMetrics, logger: LoggerService): RequestHandler {
  return (request, response, next) => {
    const start = process.hrtime.bigint();
    const requestId = randomUUID();
    response.setHeader('X-Request-Id', requestId);
    response.once('finish', () => {
      const template = (request.route as { path?: unknown } | undefined)?.path;
      const route = typeof template === 'string' ? template : '/unmatched';
      if (route === '/metrics') return;
      const method = methods.has(request.method) ? request.method : 'OTHER';
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      const status = response.statusCode;
      metrics.http.observe({ method, route, status: String(status) }, seconds);
      if (route === '/api/v1/events/:eventId/reservations' && status === 201) {
        metrics.operations.inc({ operation: 'hold', outcome: 'accepted' });
      }
      logger.log({
        event: 'http_request', request_id: requestId, method, route, status,
        duration_ms: Math.round(seconds * 1e6) / 1000,
      }, 'HTTP');
    });
    next();
  };
}
