import { useEffect, useSyncExternalStore } from 'react';
import type { components, operations } from './generated/auth';

export type User = components['schemas']['User'];
export type Session = operations['login']['responses'][200]['content']['application/json'];

export class ApiError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}

export async function apiRequest<Result>(path: string, options?: RequestInit, read?: (response: Response) => Promise<Result>): Promise<Result> {
  const headers = new Headers(options?.headers);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  if (typeof options?.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(`/api/v1${path}`, { ...options, headers });
  if (!response.ok) {
    const details = await response.json().catch(() => null) as { code?: string } | null;
    throw new ApiError(details?.code ?? `HTTP_${response.status}`, response.status);
  }
  if (response.status === 204) return undefined as Result;
  return read ? read(response) : response.json() as Promise<Result>;
}

let session: Session | null = null;
let refresh: Promise<Session | null> | undefined;
let revision = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setSession(value: Session | null) {
  revision += 1;
  session = value;
  listeners.forEach(listener => listener());
}

function refreshSession() {
  if (!refresh) {
    const expectedRevision = revision;
    refresh = apiRequest<Session>('/auth/refresh', { method: 'POST' })
      .then(current => { if (expectedRevision === revision) setSession(current); return session; })
      .catch(error => {
        if (error instanceof ApiError && error.status === 401 && expectedRevision === revision) setSession(null);
        return session;
      })
      .finally(() => { refresh = undefined; });
  }
  return refresh;
}

export function useSession() {
  const value = useSyncExternalStore(subscribe, () => session);
  useEffect(() => { void refreshSession(); }, []);
  return value;
}

export async function privateRequest<Result>(path: string, options?: RequestInit, read?: (response: Response) => Promise<Result>): Promise<Result> {
  const execute = (current: Session) => {
    const headers = new Headers(options?.headers);
    headers.set('Authorization', `Bearer ${current.accessToken}`);
    return apiRequest<Result>(path, { ...options, headers }, read);
  };
  const current = session;
  if (!current) throw new ApiError('UNAUTHENTICATED', 401);
  try {
    return await execute(current);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401 || options?.signal?.aborted) throw error;
    const renewed = session === current ? await refreshSession() : session;
    if (!renewed || renewed.user.id !== current.user.id) throw error;
    return execute(renewed);
  }
}
