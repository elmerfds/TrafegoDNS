/**
 * Per-provider rules: onlyTo (fail closed) and excludeFrom.
 * cf = public provider for example.com; lan = local DNS holding home.example.com.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createDnsHarness, type DnsHarness } from '../../helpers/dnsManagerHarness.js';
import { explainHostname } from '../../../src/services/HostnameExplainer.js';

let h: DnsHarness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const names = (i: number) => [...h!.providers[i]!.remote.values()].map((r) => r.name).sort();
const explain = (n: string) => explainHostname(n, h!.manager.getLastSyncTrace(), h!.manager.getAllProviders());

async function twoZones() {
  h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }, { id: 'lan', zone: 'home.example.com' }] });
  await h.setSetting('cleanup_orphaned', 'true');
  await h.setSetting('cleanup_grace_period', '0');
  return h;
}

describe('onlyTo', () => {
  it('publishes matching names only to the listed provider, even with multi-provider routing', async () => {
    await twoZones();
    await h!.addRule('*.home.example.com', { onlyTo: ['lan'] });
    await h!.sync(['nas.home.example.com', 'app.example.com']);
    expect(names(0)).toEqual(['app.example.com']);
    expect(names(1)).toEqual(['nas.home.example.com']);
    const e = await explain('nas.home.example.com');
    expect(e.decision).toBe('published');
    expect(e.routing.via).toBe('rule_only_to');
    expect(e.policy.onlyTo).toMatchObject({ patterns: ['*.home.example.com'], providers: [{ id: 'lan' }] });
  });

  it('labels cannot widen it', async () => {
    await twoZones();
    await h!.addRule('*.home.example.com', { onlyTo: ['lan'] });
    await h!.sync(['nas.home.example.com'], { 'nas.home.example.com': { 'dns.providers': 'all' } });
    expect(names(0)).toEqual([]);
    expect(names(1)).toEqual(['nas.home.example.com']);
  });

  it('fails closed: the only allowed provider disabled means no record anywhere', async () => {
    await twoZones();
    await h!.addRule('*.home.example.com', { onlyTo: ['lan'] });
    await h!.disableProvider('lan');
    await h!.sync(['nas.home.example.com', 'app.example.com']);
    expect(names(0)).toEqual(['app.example.com']);
    expect(names(1)).toEqual([]);
    expect((await h!.tracked()).map((r) => r.name)).toEqual(['app.example.com']);
    const e = await explain('nas.home.example.com');
    expect(e.decision).toBe('no_allowed_provider');
    expect(e.reason).toMatch(/writes no record for it/);
    expect(e.warnings.join(' ')).toMatch(/fake-lan is the only provider allowed for this name and is disabled/);
  });

  it('fails closed when the allowed provider does not hold the zone', async () => {
    await twoZones();
    await h!.addRule('*.other.example.com', { onlyTo: ['lan'] });
    await h!.sync(['x.other.example.com']);
    expect(names(0)).toEqual([]);
    expect(names(1)).toEqual([]);
    expect((await explain('x.other.example.com')).decision).toBe('no_allowed_provider');
  });

  it('a record published before the rule is left alone at the forbidden provider, with a warning', async () => {
    await twoZones();
    await h!.sync(['nas.home.example.com']);
    expect(names(0)).toEqual(['nas.home.example.com']);
    await h!.addRule('*.home.example.com', { onlyTo: ['lan'] });
    await h!.sync(['nas.home.example.com']);
    await h!.sync(['nas.home.example.com']);
    expect(names(0)).toEqual(['nas.home.example.com']);
    const row = (await h!.tracked()).find((r) => r.providerId === 'cf')!;
    expect(row.orphanedAt).toBeNull();
    expect((await explain('nas.home.example.com')).warnings.join(' ')).toMatch(/forbids fake-cf/);
    expect((await h!.manager.forceResyncRecords('cf')).updated).toBe(0);
  });

  it('two matching onlyTo rules allow only providers both list', async () => {
    await twoZones();
    await h!.addRule('*.home.example.com', { onlyTo: ['lan', 'cf'] });
    await h!.addRule('nas.home.example.com', { onlyTo: ['cf'] });
    await h!.sync(['nas.home.example.com']);
    expect(names(0)).toEqual(['nas.home.example.com']);
    expect(names(1)).toEqual([]);
  });
});

describe('excludeFrom', () => {
  it('skips the listed provider and publishes to the rest', async () => {
    h = await createDnsHarness({ providers: [{ id: 'cf' }, { id: 'do' }] });
    await h.addRule('app.example.com', { excludeFrom: ['do'] });
    await h.sync(['app.example.com', 'web.example.com']);
    expect(names(0)).toEqual(['app.example.com', 'web.example.com']);
    expect(names(1)).toEqual(['web.example.com']);
    const e = await explain('app.example.com');
    expect(e.decision).toBe('published');
    expect(e.targets.map((t) => [t.provider.id, t.decision])).toEqual([['cf', 'publish'], ['do', 'not_allowed']]);
    expect(e.policy.excludedFrom).toMatchObject([{ pattern: 'app.example.com', provider: { id: 'do' } }]);
  });

  it('every routed provider excluded means published nowhere', async () => {
    h = await createDnsHarness({ providers: [{ id: 'cf' }] });
    await h.addRule('app.example.com', { excludeFrom: ['cf'] });
    await h.sync(['app.example.com']);
    expect(names(0)).toEqual([]);
    expect((await explain('app.example.com')).decision).toBe('no_allowed_provider');
  });
});

describe('unreadable provider lists', () => {
  it('fail closed: the entry publishes nowhere and syncing continues', async () => {
    h = await createDnsHarness({ providers: [{ id: 'cf' }] });
    await h.addRule('app.example.com', { excludeFrom: ['other'] });
    const { getSqliteDatabase } = await import('../../../src/database/connection.js');
    getSqliteDatabase()!.prepare("UPDATE excluded_hostnames SET exclude_from = '{not json' WHERE pattern = 'app.example.com'").run();
    await h.sync(['app.example.com', 'web.example.com']);
    expect(names(0)).toEqual(['web.example.com']);
    expect((await explain('app.example.com')).decision).toBe('no_allowed_provider');
  });
});
