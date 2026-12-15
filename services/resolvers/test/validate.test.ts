import { describe, expect, it } from 'vitest';
import { clampLimit, cleanDescription, cleanTitle, isStatus, ownerOf } from '../src/validate';
import { toTask } from '../src/tasks';

describe('validate', () => {
  it('trims and accepts a valid title', () => expect(cleanTitle('  hello ')).toBe('hello'));
  it('rejects empty and oversized titles', () => {
    expect(() => cleanTitle('   ')).toThrow();
    expect(() => cleanTitle('x'.repeat(201))).toThrow();
    expect(() => cleanTitle(42)).toThrow();
  });
  it('validates description', () => {
    expect(cleanDescription(undefined)).toBeNull();
    expect(() => cleanDescription('x'.repeat(2001))).toThrow();
  });
  it('validates status', () => {
    expect(isStatus('DONE')).toBe(true);
    expect(isStatus('nope')).toBe(false);
  });
  it('clamps limit', () => {
    expect(clampLimit(undefined)).toBe(50);
    expect(clampLimit(1000)).toBe(100);
    expect(clampLimit(-5)).toBe(1);
  });
  it('requires an identity', () => {
    expect(() => ownerOf({ arguments: {}, info: { fieldName: 'x', parentTypeName: 'Mutation' } })).toThrow('Unauthorized');
    expect(
      ownerOf({ arguments: {}, identity: { username: 'bob' }, info: { fieldName: 'x', parentTypeName: 'Mutation' } }),
    ).toBe('bob');
  });
});

describe('toTask', () => {
  it('maps DB rows to GraphQL shape', () => {
    const t = toTask({
      id: '1',
      title: 't',
      description: null,
      status: 'TODO',
      owner: 'bob',
      created_at: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-01-02T00:00:00Z'),
    });
    expect(t.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(t.updatedAt).toBe('2026-01-02T00:00:00.000Z');
  });
});
