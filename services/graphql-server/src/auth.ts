import { timingSafeEqual } from 'node:crypto';

/** Constant-time comparison of the caller's shared key against the expected one. */
export function keyMatches(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
