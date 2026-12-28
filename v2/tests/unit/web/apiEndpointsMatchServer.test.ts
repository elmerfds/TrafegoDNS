import { describe, it, expect } from 'vitest';
import { routeAccess } from '../../helpers/routeAccess';
import { apiGroups } from '../../../web/src/next/apiEndpoints';
import { entries, keyAccess } from '../../../web/src/next/apiDocs';

const server = routeAccess('src/api/routes/index.ts');
const docs = entries(apiGroups);

describe('API reference matches the server routes', () => {
  it('reads the routes file', () => {
    expect(server.size).toBeGreaterThan(90);
  });

  it('documents every route, and only real ones', () => {
    const documented = new Set(docs.map((d) => d.key));
    expect([...server.keys()].filter((k) => !documented.has(k))).toEqual([]);
    expect(docs.map((d) => d.key).filter((k) => !server.has(k))).toEqual([]);
  });

  it('lists the permission, scopes and key rules each route checks', () => {
    const wrong = docs.flatMap((d) => {
      const s = server.get(d.key)!;
      const e = d.endpoint;
      const doc = { auth: e.auth ?? 'required', permission: e.permission, scopes: e.scopes, keys: e.keys };
      const want = { auth: s.auth, permission: s.permission, scopes: s.scopes, keys: s.keys };
      return JSON.stringify(doc) === JSON.stringify(want) ? [] : [`${d.key}: ${JSON.stringify(doc)} should be ${JSON.stringify(want)}`];
    });
    expect(wrong).toEqual([]);
  });

  it('describes key access in plain words', () => {
    const at = (k: string) => docs.find((d) => d.key === k)!;
    const say = (k: string) => keyAccess(at(k).group, at(k).endpoint);
    expect(say('POST /api/v1/auth/api-keys')).toBe('API keys cannot call this; sign in instead');
    expect(say('GET /api/v1/auth/me')).toBe('Any key not limited to specific scopes');
    expect(say('GET /api/v1/users')).toBe('A key made by an admin, with read permission');
    expect(say('POST /api/v1/providers/:id/test')).toBe('write');
    expect(say('POST /api/v1/dns/records/sync')).toBe('write or sync:write');
  });
});
