import { describe, it, expect } from 'vitest';
import { apiGroups } from '../../../web/src/next/apiEndpoints';
import { entries, filterEntries, keyAccess, whoCanCall, curlExample, exampleBody, answers, fullPath } from '../../../web/src/next/apiDocs';

const all = entries(apiGroups);
const find = (key: string) => all.find((x) => x.key === key)!;

describe('api reference helpers', () => {
  it('builds unique keys and full paths', () => {
    expect(new Set(all.map((x) => x.key)).size).toBe(all.length);
    const providers = apiGroups.find((g) => g.name === 'Providers')!;
    expect(fullPath(providers, { method: 'GET', path: '/', description: '' })).toBe('/api/v1/providers');
  });
  it('filters by words and method', () => {
    expect(filterEntries(all, 'webhook test', 'all').every((x) => /webhook/i.test(x.fullPath + x.group.name))).toBe(true);
    expect(filterEntries(all, '', 'DELETE').every((x) => x.endpoint.method === 'DELETE')).toBe(true);
    expect(filterEntries(all, 'zzzz-nothing', 'all')).toEqual([]);
  });
  it('says who can call and which scope opens it', () => {
    expect(whoCanCall(find('GET /api/v1/health').endpoint)).toMatch(/no sign-in/);
    expect(whoCanCall(find('DELETE /api/v1/users/:id').endpoint)).toBe('Admins only');
    const refresh = find('POST /api/v1/hostnames/refresh');
    expect(keyAccess(refresh.group, refresh.endpoint)).toBe('write or sync:write');
    const ex = find('POST /api/v1/excluded-hostnames');
    expect(keyAccess(ex.group, ex.endpoint)).toBe('write or exclusions:write');
    const hn = find('GET /api/v1/hostnames/:hostname/explain');
    expect(keyAccess(hn.group, hn.endpoint)).toBe('read or hostnames:read');
  });
  it('builds a curl example with required body fields only', () => {
    const x = find('POST /api/v1/excluded-hostnames');
    expect(JSON.parse(exampleBody(x.endpoint)!)).toEqual({ pattern: 'string' });
    const c = curlExample(x, 'https://dns.example.com');
    expect(c).toContain('-X POST');
    expect(c).toContain("'X-API-Key: YOUR_KEY'");
    expect(c).toContain("'https://dns.example.com/api/v1/excluded-hostnames'");
    expect(curlExample(find('GET /api/v1/health'), 'https://dns.example.com')).not.toContain('X-API-Key');
  });
  it('lists plausible answers', () => {
    const codes = answers(find('DELETE /api/v1/users/:id').endpoint).map((a) => a.code);
    expect(codes).toEqual(['200', '401', '403', '404']);
  });
});
