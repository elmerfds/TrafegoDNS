import { describe, it, expect, afterEach } from 'vitest';
import {
  checkPublicDns,
  publicResolvers,
  setResolverFactory,
  type ResolverLike,
} from '../../../src/services/PublicDnsCheck.js';
import type { HostnameExplanation, ExplainedTarget } from '../../../src/services/HostnameExplainer.js';

type Zone = Record<string, { cname?: string; a?: string[]; aaaa?: string[]; txt?: string[] }>;

/** Fake resolver: answers per server from a table; "down" servers time out. */
function fakeDns(perServer: Record<string, Zone | 'down'>): () => ResolverLike {
  return () => {
    let server = '';
    const zone = (): Zone => {
      const z = perServer[server];
      if (z === 'down') throw Object.assign(new Error('timeout'), { code: 'ETIMEOUT' });
      return z ?? {};
    };
    const missing = (): never => {
      throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    };
    return {
      setServers: (s) => { server = s[0]!; },
      resolveCname: async (n) => { const e = zone()[n]; return e?.cname ? [e.cname] : missing(); },
      resolve4: async (n) => { const e = zone()[n]; return e?.a ? e.a.map((address) => ({ address, ttl: 300 })) : missing(); },
      resolve6: async (n) => { const e = zone()[n]; return e?.aaaa ? e.aaaa.map((address) => ({ address, ttl: 300 })) : missing(); },
      resolveTxt: async (n) => { const e = zone()[n]; return e?.txt ? e.txt.map((t) => [t]) : missing(); },
    };
  };
}

function target(fqdn: string, expected: ExplainedTarget['expected'], zone = 'example.com'): ExplainedTarget {
  return {
    provider: { id: 'p1', name: 'Cloudflare', type: 'cloudflare', zone, enabled: true },
    fqdn, decision: 'publish', expected, outcome: 'unchanged', state: 'in_sync', record: null,
  };
}

function explanation(hostname: string, targets: ExplainedTarget[]): HostnameExplanation {
  return { hostname, seen: true, targets, otherRecords: [] } as unknown as HostnameExplanation;
}

const R = ['1.1.1.1', '8.8.8.8'];
afterEach(() => setResolverFactory(null));

describe('publicResolvers', () => {
  it('defaults to Cloudflare and Google', () => {
    expect(publicResolvers(undefined)).toEqual(['1.1.1.1', '8.8.8.8']);
  });
  it('can be turned off', () => {
    expect(publicResolvers('off')).toEqual([]);
  });
  it('keeps only IP addresses', () => {
    expect(publicResolvers('9.9.9.9, dns.example.com, 2606:4700:4700::1111')).toEqual(['9.9.9.9', '2606:4700:4700::1111']);
  });
});

describe('checkPublicDns', () => {
  it('reports a match when public DNS answers with the wanted record', async () => {
    setResolverFactory(fakeDns({ '1.1.1.1': { 'app.example.com': { a: ['203.0.113.10'] } }, '8.8.8.8': { 'app.example.com': { a: ['203.0.113.10'] } } }));
    const r = await checkPublicDns(explanation('app.example.com', [target('app.example.com', { type: 'A', content: '203.0.113.10' })]), R);
    expect(r.verdict).toBe('matches');
    expect(r.comparisons[0]!.answered).toEqual(['A 203.0.113.10']);
  });

  it('marks the part that differs', async () => {
    const z = { 'photos.example.com': { a: ['203.0.113.24'] } };
    setResolverFactory(fakeDns({ '1.1.1.1': z, '8.8.8.8': z }));
    const r = await checkPublicDns(explanation('photos.example.com', [target('photos.example.com', { type: 'CNAME', content: 'home.example.com' })]), R);
    expect(r.verdict).toBe('differs');
    expect(r.comparisons[0]!.differences).toEqual(['type']);
    expect(r.reason).toContain('public DNS answers A 203.0.113.24');
  });

  it('compares a CNAME target ignoring case and the trailing dot', async () => {
    const z = { 'www.example.com': { cname: 'Home.Example.com.', a: ['203.0.113.5'] } };
    setResolverFactory(fakeDns({ '1.1.1.1': z, '8.8.8.8': z }));
    const r = await checkPublicDns(explanation('www.example.com', [target('www.example.com', { type: 'CNAME', content: 'home.example.com' })]), R);
    expect(r.verdict).toBe('matches');
  });

  it('does not compare the content of proxied records', async () => {
    const z = { 'auth.example.com': { a: ['198.51.100.7'] } };
    setResolverFactory(fakeDns({ '1.1.1.1': z, '8.8.8.8': z }));
    const r = await checkPublicDns(explanation('auth.example.com', [target('auth.example.com', { type: 'A', content: '203.0.113.9', proxied: true })]), R);
    expect(r.verdict).toBe('proxied');
  });

  it('cannot check a CNAME flattened at the zone apex', async () => {
    const z = { 'example.com': { a: ['198.51.100.7'] } };
    setResolverFactory(fakeDns({ '1.1.1.1': z, '8.8.8.8': z }));
    const r = await checkPublicDns(explanation('example.com', [target('example.com', { type: 'CNAME', content: 'home.example.com' })]), R);
    expect(r.verdict).toBe('cannot_check');
  });

  it('says not found, and that this is fine for internal DNS', async () => {
    setResolverFactory(fakeDns({}));
    const r = await checkPublicDns(explanation('grafana.home.example.com', [target('grafana.home.example.com', { type: 'A', content: '192.0.2.8' }, 'home.example.com')]), R);
    expect(r.verdict).toBe('not_found');
    expect(r.reason).toContain('expected if Cloudflare is not public DNS');
  });

  it('reports mixed when resolvers disagree', async () => {
    setResolverFactory(fakeDns({ '1.1.1.1': { 'new.example.com': { a: ['203.0.113.1'] } }, '8.8.8.8': {} }));
    const r = await checkPublicDns(explanation('new.example.com', [target('new.example.com', { type: 'A', content: '203.0.113.1' })]), R);
    expect(r.verdict).toBe('mixed');
  });

  it('ignores a resolver that is down when another answers', async () => {
    setResolverFactory(fakeDns({ '1.1.1.1': 'down', '8.8.8.8': { 'app.example.com': { a: ['203.0.113.10'] } } }));
    const r = await checkPublicDns(explanation('app.example.com', [target('app.example.com', { type: 'A', content: '203.0.113.10' })]), R);
    expect(r.verdict).toBe('matches');
    expect(r.resolvers.find((a) => a.resolver === '1.1.1.1')!.status).toBe('error');
  });

  it('reports unknown when every resolver is down', async () => {
    setResolverFactory(fakeDns({ '1.1.1.1': 'down', '8.8.8.8': 'down' }));
    const r = await checkPublicDns(explanation('app.example.com', [target('app.example.com', { type: 'A', content: '203.0.113.10' })]), R);
    expect(r.verdict).toBe('unknown');
  });

  it('checks TXT content', async () => {
    const z = { '_v.example.com': { txt: ['v=spf1 -all'] } };
    setResolverFactory(fakeDns({ '1.1.1.1': z, '8.8.8.8': z }));
    const r = await checkPublicDns(explanation('_v.example.com', [target('_v.example.com', { type: 'TXT', content: 'v=spf1 -all' })]), R);
    expect(r.verdict).toBe('matches');
  });

  it('caches a result briefly', async () => {
    let calls = 0;
    const base = fakeDns({ '1.1.1.1': { 'c.example.com': { a: ['203.0.113.2'] } } });
    setResolverFactory(() => { calls++; return base(); });
    const e = explanation('c.example.com', [target('c.example.com', { type: 'A', content: '203.0.113.2' })]);
    await checkPublicDns(e, ['1.1.1.1']);
    await checkPublicDns(e, ['1.1.1.1']);
    expect(calls).toBe(1);
  });
});
