import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  checkPublicDns,
  dohLookup,
  invalidatePublicDns,
  publicResolvers,
  setLookup,
  type Lookup,
  type QueryType,
} from '../../../src/services/PublicDnsCheck.js';
import { providerIsPublic } from '../../../src/services/publicDnsProviders.js';
import type { HostnameExplanation, ExplainedTarget } from '../../../src/services/HostnameExplainer.js';

type Entry = { cname?: string; A?: string[]; AAAA?: string[]; TXT?: string[]; fail?: QueryType[] };
type Zone = Record<string, Entry>;

/** Fake lookup: answers per server from a table; "down" servers fail every query. */
function fake(perServer: Record<string, Zone | 'down'>, calls?: string[]): Lookup {
  return async (server, name, type) => {
    calls?.push(`${server} ${name} ${type}`);
    const z = perServer[server];
    if (z === 'down' || z === undefined) return { status: 'error', cname: null, values: [], error: 'timeout' };
    const e = z[name];
    if (!e) return { status: 'nxdomain', cname: null, values: [] };
    if (e.fail?.includes(type)) return { status: 'error', cname: null, values: [], error: 'SERVFAIL' };
    const cname = e.cname ?? null;
    const raw = type === 'CNAME' ? (cname ? [cname] : []) : e[type] ?? [];
    const values = raw.map((data) => ({ data, ttl: 300 }));
    return { status: values.length > 0 || cname ? 'ok' : 'nodata', cname, values };
  };
}

function target(fqdn: string, expected: ExplainedTarget['expected'], opts: { zone?: string; public?: boolean; name?: string } = {}): ExplainedTarget {
  return {
    provider: { id: opts.name ?? 'cf', name: opts.name ?? 'cloudflare', type: 'cloudflare', zone: opts.zone ?? 'example.com', enabled: true, public: opts.public ?? true },
    fqdn, decision: 'publish', expected, outcome: 'unchanged', state: 'in_sync', record: null,
  };
}
const explanation = (hostname: string, targets: ExplainedTarget[]) =>
  ({ hostname, seen: true, targets, otherRecords: [] }) as unknown as HostnameExplanation;

const R = ['https://one.example/dns-query', 'https://two.example/resolve'];
const both = (z: Zone) => ({ [R[0]!]: z, [R[1]!]: z });
afterEach(() => { setLookup(null); vi.restoreAllMocks(); });

describe('providerIsPublic', () => {
  it('defaults by type and follows the provider setting', () => {
    expect(providerIsPublic('cloudflare', null)).toBe(true);
    expect(providerIsPublic('route53', undefined)).toBe(true);
    expect(providerIsPublic('technitium', null)).toBe(false);
    expect(providerIsPublic('pihole', null)).toBe(false);
    expect(providerIsPublic('technitium', true)).toBe(true);
    expect(providerIsPublic('cloudflare', false)).toBe(false);
  });
});

describe('publicResolvers', () => {
  it('defaults to DoH at Cloudflare and Google', () => {
    expect(publicResolvers(undefined, 'doh')).toEqual(['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve']);
    expect(publicResolvers(undefined, 'udp')).toEqual(['1.1.1.1', '8.8.8.8']);
  });
  it('can be turned off', () => {
    expect(publicResolvers('off', 'doh')).toEqual([]);
  });
  it('keeps only entries of the right kind', () => {
    expect(publicResolvers('https://dns.quad9.net/dns-query, http://x.example/q, 9.9.9.9', 'doh')).toEqual(['https://dns.quad9.net/dns-query']);
    expect(publicResolvers('9.9.9.9, dns.example.com, 2606:4700:4700::1111', 'udp')).toEqual(['9.9.9.9', '2606:4700:4700::1111']);
  });
});

describe('checkPublicDns', () => {
  it('reports a match when public DNS answers with the wanted record', async () => {
    setLookup(fake(both({ 'app.example.com': { A: ['203.0.113.10'] } })));
    const r = await checkPublicDns(explanation('app.example.com', [target('app.example.com', { type: 'A', content: '203.0.113.10' })]), R);
    expect(r.verdict).toBe('matches');
    expect(r.comparisons[0]!.answered).toEqual(['A 203.0.113.10']);
  });

  it('split horizon: the usual setup comes out matching, and the internal target is not applicable', async () => {
    const calls: string[] = [];
    setLookup(fake(both({ 'grafana.example.com': { cname: 'example.com' } }), calls));
    const r = await checkPublicDns(explanation('grafana.example.com', [
      target('grafana.example.com', { type: 'CNAME', content: 'example.com' }),
      target('grafana.example.com', { type: 'A', content: '192.168.1.10' }, { name: 'lan', public: false }),
    ]), R);
    expect(r.verdict).toBe('matches');
    expect(r.comparisons.find((c) => c.provider.id === 'lan')).toMatchObject({ verdict: 'not_applicable', perResolver: [] });
    expect(r.comparisons.find((c) => c.provider.id === 'lan')!.reason).toMatch(/is internal DNS/);
  });

  it('never sends a purely internal name to a public resolver', async () => {
    const calls: string[] = [];
    setLookup(fake({}, calls));
    const r = await checkPublicDns(explanation('nas.home.example.com', [
      target('nas.home.example.com', { type: 'A', content: '192.168.1.5' }, { name: 'lan', public: false, zone: 'home.example.com' }),
    ]), R);
    expect(calls).toEqual([]);
    expect(r.verdict).toBe('not_applicable');
    expect(r.resolvers).toEqual([]);
    expect(r.reason).toMatch(/only to internal DNS \(lan\)/);
  });

  it('asks nothing for a name with no publish target', async () => {
    const calls: string[] = [];
    setLookup(fake({}, calls));
    const r = await checkPublicDns(explanation('gone.example.com', []), R);
    expect(calls).toEqual([]);
    expect(r.verdict).toBe('not_applicable');
  });

  it('marks the part that differs', async () => {
    setLookup(fake(both({ 'photos.example.com': { A: ['203.0.113.24'] } })));
    const r = await checkPublicDns(explanation('photos.example.com', [target('photos.example.com', { type: 'CNAME', content: 'home.example.com' })]), R);
    expect(r.verdict).toBe('differs');
    expect(r.comparisons[0]!.differences).toEqual(['type']);
    expect(r.reason).toContain('public DNS answers A 203.0.113.24');
  });

  it('compares a CNAME target ignoring case and the trailing dot', async () => {
    setLookup(fake(both({ 'www.example.com': { cname: 'Home.Example.com.', A: ['203.0.113.5'] } })));
    const r = await checkPublicDns(explanation('www.example.com', [target('www.example.com', { type: 'CNAME', content: 'home.example.com' })]), R);
    expect(r.verdict).toBe('matches');
  });

  it('does not compare the content of proxied records', async () => {
    setLookup(fake(both({ 'auth.example.com': { A: ['198.51.100.7'] } })));
    const r = await checkPublicDns(explanation('auth.example.com', [target('auth.example.com', { type: 'A', content: '203.0.113.9', proxied: true })]), R);
    expect(r.verdict).toBe('proxied');
  });

  it('cannot check a CNAME flattened at the zone apex', async () => {
    setLookup(fake(both({ 'example.com': { A: ['198.51.100.7'] } })));
    const r = await checkPublicDns(explanation('example.com', [target('example.com', { type: 'CNAME', content: 'home.example.com' })]), R);
    expect(r.verdict).toBe('cannot_check');
  });

  it('says not found when a public provider should have it', async () => {
    setLookup(fake(both({})));
    const r = await checkPublicDns(explanation('new.example.com', [target('new.example.com', { type: 'A', content: '203.0.113.3' })]), R);
    expect(r.verdict).toBe('not_found');
  });

  it('judges each type on its own: a failing TXT lookup does not hide a good A answer', async () => {
    setLookup(fake(both({ 'app.example.com': { A: ['203.0.113.10'], fail: ['TXT', 'AAAA'] } })));
    const r = await checkPublicDns(explanation('app.example.com', [target('app.example.com', { type: 'A', content: '203.0.113.10' })]), R);
    expect(r.verdict).toBe('matches');
  });

  it('reports mixed when resolvers disagree', async () => {
    setLookup(fake({ [R[0]!]: { 'new.example.com': { A: ['203.0.113.1'] } }, [R[1]!]: {} }));
    const r = await checkPublicDns(explanation('new.example.com', [target('new.example.com', { type: 'A', content: '203.0.113.1' })]), R);
    expect(r.verdict).toBe('mixed');
    expect(r.comparisons[0]!.perResolver.map((p) => p.verdict)).toEqual(['matches', 'not_found']);
  });

  it('ignores a resolver that is down when another answers', async () => {
    setLookup(fake({ [R[0]!]: 'down', [R[1]!]: { 'app.example.com': { A: ['203.0.113.10'] } } }));
    const r = await checkPublicDns(explanation('app.example.com', [target('app.example.com', { type: 'A', content: '203.0.113.10' })]), R);
    expect(r.verdict).toBe('matches');
  });

  it('reports unknown when every resolver is down', async () => {
    setLookup(fake({ [R[0]!]: 'down', [R[1]!]: 'down' }));
    const r = await checkPublicDns(explanation('app.example.com', [target('app.example.com', { type: 'A', content: '203.0.113.10' })]), R);
    expect(r.verdict).toBe('unknown');
  });

  it('checks TXT content', async () => {
    setLookup(fake(both({ '_v.example.com': { TXT: ['v=spf1 -all'] } })));
    const r = await checkPublicDns(explanation('_v.example.com', [target('_v.example.com', { type: 'TXT', content: 'v=spf1 -all' })]), R);
    expect(r.verdict).toBe('matches');
  });

  it('caches, shares one lookup between concurrent requests, and forgets a name when its records change', async () => {
    const calls: string[] = [];
    setLookup(fake({ [R[0]!]: { 'c.example.com': { A: ['203.0.113.2'] } } }, calls));
    const e = explanation('c.example.com', [target('c.example.com', { type: 'A', content: '203.0.113.2' })]);
    await Promise.all([checkPublicDns(e, [R[0]!]), checkPublicDns(e, [R[0]!])]);
    expect(calls).toHaveLength(1);
    await checkPublicDns(e, [R[0]!]);
    expect(calls).toHaveLength(1);
    invalidatePublicDns('C.example.com.');
    await checkPublicDns(e, [R[0]!]);
    expect(calls).toHaveLength(2);
  });
});

describe('cache safety', () => {
  it('does not cache a lookup that was running when the name\'s records changed', async () => {
    const calls: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = fake({ [R[0]!]: { 'g.example.com': { A: ['203.0.113.2'] } } }, calls);
    setLookup(async (...a) => { await gate; return inner(...a); });
    const e = explanation('g.example.com', [target('g.example.com', { type: 'A', content: '203.0.113.2' })]);
    const first = checkPublicDns(e, [R[0]!]);
    invalidatePublicDns('g.example.com');
    release();
    await first;
    await checkPublicDns(e, [R[0]!]);
    expect(calls).toHaveLength(2);
  });

  it('a different wanted record or public flag is a different cache entry', async () => {
    const calls: string[] = [];
    setLookup(fake({ [R[0]!]: { 'k.example.com': { A: ['203.0.113.2'] } } }, calls));
    const a = await checkPublicDns(explanation('k.example.com', [target('k.example.com', { type: 'A', content: '203.0.113.2' })]), [R[0]!]);
    const b = await checkPublicDns(explanation('k.example.com', [target('k.example.com', { type: 'A', content: '203.0.113.9' })]), [R[0]!]);
    const c = await checkPublicDns(explanation('k.example.com', [target('k.example.com', { type: 'A', content: '203.0.113.2' }, { public: false })]), [R[0]!]);
    expect([a.verdict, b.verdict, c.verdict]).toEqual(['matches', 'differs', 'not_applicable']);
  });
});

describe('dohLookup', () => {
  const respond = (body: unknown, ok = true) =>
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: ok ? 200 : 502 })
    );

  it('asks with the dns-json format and reads a CNAME chain', async () => {
    const spy = respond({ Status: 0, Answer: [
      { name: 'www.example.com.', type: 5, TTL: 300, data: 'home.example.com.' },
      { name: 'home.example.com.', type: 1, TTL: 300, data: '203.0.113.5' },
    ] });
    const a = await dohLookup('https://cloudflare-dns.com/dns-query', 'www.example.com', 'A');
    expect(a).toEqual({ status: 'ok', cname: 'home.example.com', values: [{ data: '203.0.113.5', ttl: 300 }] });
    const [url, init] = spy.mock.calls[0]! as [URL, RequestInit];
    expect(String(url)).toBe('https://cloudflare-dns.com/dns-query?name=www.example.com&type=A');
    expect((init.headers as Record<string, string>).accept).toBe('application/dns-json');
    expect(init.redirect).toBe('error');
  });

  it('treats malformed or oversized answers as errors instead of throwing', async () => {
    respond({ Status: 0, Answer: [{ name: 'a.example.com', type: 1, TTL: 60, data: 42 }] });
    expect(await dohLookup('https://x.example/q', 'a.example.com', 'A')).toMatchObject({ status: 'error', error: 'malformed response' });
    respond({ Status: 0, Answer: 'nope' });
    expect((await dohLookup('https://x.example/q', 'a.example.com', 'A')).status).toBe('error');
    respond('not json');
    expect((await dohLookup('https://x.example/q', 'a.example.com', 'A')).status).toBe('error');
    respond({ Status: 0, Answer: [{ name: 'a.example.com', type: 16, TTL: 60, data: 'x'.repeat(70 * 1024) }] });
    expect(await dohLookup('https://x.example/q', 'a.example.com', 'TXT')).toMatchObject({ status: 'error', error: 'response too large' });
  });

  it('maps NXDOMAIN, SERVFAIL, HTTP errors and quoted TXT', async () => {
    respond({ Status: 3 });
    expect((await dohLookup('https://x.example/q', 'n.example.com', 'A')).status).toBe('nxdomain');
    respond({ Status: 2 });
    expect((await dohLookup('https://x.example/q', 'n.example.com', 'A')).status).toBe('error');
    respond({}, false);
    expect((await dohLookup('https://x.example/q', 'n.example.com', 'A')).status).toBe('error');
    respond({ Status: 0, Answer: [{ name: 't.example.com', type: 16, TTL: 60, data: '"v=spf1 " "-all"' }] });
    expect((await dohLookup('https://x.example/q', 't.example.com', 'TXT')).values).toEqual([{ data: 'v=spf1 -all', ttl: 60 }]);
  });
});
