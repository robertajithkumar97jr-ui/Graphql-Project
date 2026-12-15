import type { AppSyncEvent, TaskStatus } from './types';

const STATUSES: TaskStatus[] = ['TODO', 'IN_PROGRESS', 'DONE'];

export function isStatus(v: unknown): v is TaskStatus {
  return typeof v === 'string' && (STATUSES as string[]).includes(v);
}

export function cleanTitle(v: unknown): string {
  if (typeof v !== 'string') throw new Error('title must be a string');
  const t = v.trim();
  if (t.length < 1 || t.length > 200) throw new Error('title must be 1-200 characters');
  return t;
}

export function cleanDescription(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v.length > 2000) throw new Error('description must be at most 2000 characters');
  return v;
}

export function clampLimit(v: unknown, def = 50, max = 100): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return def;
  return Math.min(Math.max(Math.trunc(v), 1), max);
}

/** Stable owner identifier for the caller (Cognito username, falling back to sub). */
export function ownerOf(event: AppSyncEvent): string {
  const id = event.identity?.username ?? event.identity?.sub;
  if (!id) throw new Error('Unauthorized');
  return id;
}
