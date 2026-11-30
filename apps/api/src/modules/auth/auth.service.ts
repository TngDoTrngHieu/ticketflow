import { Injectable } from '@nestjs/common';
import { Algorithm, hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { AuthProblem } from './auth-problem';
import { AuthStore, type AuthUser } from './auth.store';

const accessLifetime = 900;
const issuer = 'ticketflow';
const audience = 'ticketflow-api';
const argonOptions = { algorithm: Algorithm.Argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 };
const credentialsSchema = z.strictObject({
  email: z.string().trim().max(254).pipe(z.email()).transform(email => email.toLowerCase()),
  password: z.string().min(1).max(128),
});
const idSchema = z.uuid();

function parseCredentials(input: unknown, registering = false) {
  const parsed = credentialsSchema.safeParse(input);
  if (!parsed.success || (registering && parsed.data.password.length < 12)) {
    throw new AuthProblem(400, 'VALIDATION_ERROR', 'Invalid email or password');
  }
  return parsed.data;
}

function newRefreshToken() {
  return randomBytes(32).toString('base64url');
}

function tokenHash(refreshToken: string) {
  return createHash('sha256').update(refreshToken).digest('hex');
}

@Injectable()
export class AuthService {
  private readonly secret = process.env.AUTH_JWT_SECRET;
  private readonly origin = process.env.APP_ORIGIN;

  constructor(private readonly store: AuthStore) {}

  async register(input: unknown) {
    this.settings();
    const { email, password } = parseCredentials(input, true);
    return this.store.register(email, await hash(password, argonOptions));
  }

  async login(input: unknown, origin: string | undefined) {
    const settings = this.settings();
    if (origin !== undefined) this.requireOrigin(origin);
    const { email, password } = parseCredentials(input);
    const foundUser = await this.store.findByEmail(email);
    if (!foundUser) await hash(password, argonOptions);
    if (!foundUser || !(await verify(foundUser.password_hash, password))) {
      throw new AuthProblem(401, 'INVALID_CREDENTIALS', 'Invalid credentials');
    }
    const user: AuthUser = { id: foundUser.id, email: foundUser.email, role: foundUser.role };
    const refreshToken = newRefreshToken();
    const expiresAt = await this.store.startSession(user.id, randomUUID(), tokenHash(refreshToken));
    return { body: this.issue(user, settings.secret), refreshToken, expiresAt, secure: settings.secure };
  }

  async refresh(refreshToken: string | undefined, origin: string | undefined) {
    const settings = this.requireOrigin(origin);
    if (refreshToken) {
      const successor = newRefreshToken();
      const result = await this.store.rotate(tokenHash(refreshToken), tokenHash(successor));
      if (result) {
        return {
          body: this.issue(result.user, settings.secret),
          refreshToken: successor,
          expiresAt: result.expiresAt,
          secure: settings.secure,
        };
      }
    }
    throw new AuthProblem(401, 'SESSION_INVALID', 'Refresh session is invalid');
  }

  async logout(refreshToken: string | undefined, origin: string | undefined) {
    const { secure } = this.requireOrigin(origin);
    if (refreshToken) await this.store.revoke(tokenHash(refreshToken));
    return secure;
  }

  async me(authorization: string | undefined) {
    const { secret } = this.settings();
    const token = /^Bearer ([\w.-]+)$/i.exec(authorization ?? '')?.[1];
    let identity: string | undefined;
    if (token && token.length <= 2048) {
      try {
        const claims = jwt.verify(token, secret, { algorithms: ['HS256'], issuer, audience });
        if (typeof claims !== 'string' && typeof claims.exp === 'number' && idSchema.safeParse(claims.sub).success) {
          identity = claims.sub;
        }
      } catch (error) {
        if (!(error instanceof jwt.JsonWebTokenError)) throw error;
      }
    }

    const user = identity ? await this.store.findUser(identity) : undefined;
    if (!user) throw new AuthProblem(401, 'UNAUTHENTICATED', 'Authentication required');
    return user;
  }

  private issue(user: AuthUser, secret: string) {
    const accessToken = jwt.sign({}, secret, {
      algorithm: 'HS256', subject: user.id, jwtid: randomUUID(), expiresIn: accessLifetime, issuer, audience,
    });
    return { accessToken, expiresIn: accessLifetime, user };
  }

  private requireOrigin(origin: string | undefined) {
    const settings = this.settings();
    if (origin !== settings.origin) throw new AuthProblem(403, 'FORBIDDEN', 'Origin is not allowed');
    return settings;
  }

  private settings() {
    const url = URL.parse(this.origin ?? '');
    if (!this.secret || Buffer.byteLength(this.secret) < 32 || !url ||
        url.origin !== this.origin || !['http:', 'https:'].includes(url.protocol)) {
      throw new AuthProblem(503, 'AUTH_UNAVAILABLE', 'Authentication is unavailable');
    }
    return { secret: this.secret, origin: this.origin, secure: url.protocol === 'https:' };
  }
}
