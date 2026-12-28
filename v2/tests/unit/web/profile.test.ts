import { describe, it, expect } from 'vitest';
import { togglePerm, parsePermissions, describePermissions, expiryDate, isExpired, passwordChecks, scopesFor, permissionsFor, avatarProblem, sessionLabel } from '../../../web/src/next/profile';

describe('profile helpers', () => {
  it('full access is exclusive and never leaves nothing ticked', () => {
    expect(togglePerm(['read'], '*')).toEqual(['*']);
    expect(togglePerm(['*'], '*')).toEqual(['read']);
    expect(togglePerm(['*'], 'write')).toEqual(['write']);
    expect(togglePerm(['read'], 'read')).toEqual(['read']);
    expect(togglePerm(['read'], 'sync:write')).toEqual(['read', 'sync:write']);
  });
  it('parses permissions from array or JSON string', () => {
    expect(parsePermissions(['read'])).toEqual(['read']);
    expect(parsePermissions('["read","write"]')).toEqual(['read', 'write']);
    expect(parsePermissions('nope')).toEqual([]);
  });
  it('describes permissions in plain words', () => {
    expect(describePermissions(['sync:write', 'hostnames:read'])).toBe('Start a sync, Read hostnames');
    expect(describePermissions(['custom:x'])).toBe('custom:x');
  });
  it('computes expiry and expired', () => {
    expect(expiryDate('never')).toBeUndefined();
    const now = new Date('2026-01-01T00:00:00Z');
    expect(expiryDate('30', now)).toBe('2026-01-31T00:00:00.000Z');
    expect(isExpired('2025-12-31T00:00:00Z', now)).toBe(true);
    expect(isExpired(undefined, now)).toBe(false);
  });
  it('checks passwords', () => {
    expect(passwordChecks('Abcdefghij1!', 'Abcdefghij1!').every((c) => c.ok)).toBe(true);
    const c = passwordChecks('abc', 'x');
    expect(c.filter((x) => x.ok)).toHaveLength(0);
  });
  it('limits options by role', () => {
    expect(permissionsFor('readonly').map((p) => p.value)).toEqual(['read']);
    expect(permissionsFor('user').map((p) => p.value)).toEqual(['read', 'write']);
    expect(permissionsFor('admin')[0]?.value).toBe('*');
    expect(scopesFor('readonly').every((s) => !s.write)).toBe(true);
    expect(scopesFor('user').some((s) => s.write)).toBe(true);
  });
  it('validates avatars and labels sessions', () => {
    expect(avatarProblem({ type: 'text/plain', size: 1 })).toMatch(/not an image/);
    expect(avatarProblem({ type: 'image/png', size: 600 * 1024 })).toMatch(/500 KB/);
    expect(avatarProblem({ type: 'image/png', size: 1000 })).toBeNull();
    expect(sessionLabel({ deviceInfo: { browser: 'Firefox', os: 'macOS' } })).toBe('Firefox on macOS');
    expect(sessionLabel({ deviceInfo: null })).toBe('Unknown device');
  });
});
