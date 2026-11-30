import { Algorithm, hash } from '@node-rs/argon2';
import { z } from 'zod';
import { AuthProblem } from './auth-problem';

const hashOptions = { algorithm: Algorithm.Argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 };
const credentialsSchema = z.strictObject({
  email: z.string().trim().max(254).pipe(z.email()).transform(email => email.toLowerCase()),
  password: z.string().min(1).max(128),
});

export function parseCredentials(input: unknown, creatingUser = false) {
  const parsed = credentialsSchema.safeParse(input);
  if (!parsed.success || (creatingUser && parsed.data.password.length < 12)) {
    throw new AuthProblem(400, 'VALIDATION_ERROR', 'Invalid email or password');
  }
  return parsed.data;
}

export function hashPassword(password: string) {
  return hash(password, hashOptions);
}
