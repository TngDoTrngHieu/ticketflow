import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AuthProblem as ApiProblem } from '../auth/auth-problem';
import { RedisService } from './redis.service';

const consume = `local blocked = 0
  for index, key in ipairs(KEYS) do
    local count = redis.call('INCR', key)
    local ttl = redis.call('PTTL', key)
    if ttl < 0 then
      redis.call('PEXPIRE', key, ARGV[1])
      ttl = tonumber(ARGV[1])
    end
    if count > tonumber(ARGV[index + 1]) then blocked = math.max(blocked, math.max(1, ttl)) end
  end
  return blocked`;

function key(scope: string, value: string) {
  return `tf:limit:${scope}:${createHash('sha256').update(value).digest('hex')}`;
}

@Injectable()
export class RateLimitService {
  constructor(private readonly redis: RedisService) {}

  login(ip: string, email: string) {
    return this.check([key('login-ip', ip), key('login-account', email)], ['60000', '30', '5']);
  }

  hold(userId: string) {
    return this.check([key('hold', userId)], ['10000', '12']);
  }

  checkout(userId: string) {
    return this.check([key('checkout', userId)], ['10000', '10']);
  }

  get enabled() {
    return this.redis.enabled;
  }

  supportChat(ip: string) {
    return this.check([key('support-ip', ip), key('support', 'global')], ['60000', '8', '60']);
  }

  private async check(keys: string[], limits: string[]) {
    if (!this.redis.enabled) return;
    let retryAfter: number;
    try {
      const milliseconds = await this.redis.run(client => client.eval(consume, { keys, arguments: limits }));
      if (typeof milliseconds !== 'number' || milliseconds < 0) throw new Error('Invalid limiter reply');
      retryAfter = Math.ceil(milliseconds / 1000);
    } catch {
      throw new ApiProblem(503, 'DEPENDENCY_UNAVAILABLE', 'Rate limiter is unavailable');
    }
    if (retryAfter > 0) {
      throw new ApiProblem(429, 'RATE_LIMITED', 'Too many requests', retryAfter);
    }
  }
}
