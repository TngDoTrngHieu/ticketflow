import type { AuthUser } from './auth.store';

export function ownerScope(user: AuthUser): Readonly<{ userId: string }> {
  return { userId: user.id };
}
