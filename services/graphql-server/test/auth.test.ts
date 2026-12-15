import { describe, expect, it } from 'vitest';
import { keyMatches } from '../src/auth';

describe('keyMatches', () => {
  it('accepts the right key', () => expect(keyMatches('abc', 'abc')).toBe(true));
  it('rejects wrong, missing and different-length keys', () => {
    expect(keyMatches('abd', 'abc')).toBe(false);
    expect(keyMatches(undefined, 'abc')).toBe(false);
    expect(keyMatches('abcd', 'abc')).toBe(false);
    expect(keyMatches('', '')).toBe(false);
  });
});
