/**
 * Hostname explain: the decision trace of the last sync plus what the database knows.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createDnsHarness, type DnsHarness } from '../../helpers/dnsManagerHarness.js';
import { explainHostname, explainAllHostnames } from '../../../src/services/HostnameExplainer.js';
import { dnsRecords } from '../../../src/database/schema/index.js';
import { eq } from 'drizzle-orm';

let h: DnsHarness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
  delete process.env.DNS_DEFAULT_MANAGE;
  delete process.env.DNS_ROUTING_MODE;
});

const explain = (name: string) => explainHostname(name, h!.manager.getLastSyncTrace(), h!.manager.getAllProviders());
const all = () => explainAllHostnames(h!.manager.getLastSyncTrace(), h!.manager.getAllProviders());

describe('hostname explain', () => {
  it('published: target per provider, expected record, in sync, router origin', async () => {
    h = await createDnsHarness();
    await h.manager.processHostnames(['app.example.com'], {}, { 'app.example.com': [{ kind: 'traefik', router: 'app@docker' }] });
    const e = await explain('APP.example.com.');
    expect(e.hostname).toBe('app.example.com');
    expect(e.seen).toBe(true);
    expect(e.decision).toBe('published');
    expect(e.routing.via).toBe('zone_all');
    expect(e.origins).toEqual([{ kind: 'traefik', router: 'app@docker' }]);
    expect(e.targets).toHaveLength(1);
    const t = e.targets[0]!;
    expect(t.provider).toMatchObject({ id: 'p1', name: 'fake-p1', zone: 'example.com', enabled: true });
    expect(t.decision).toBe('publish');
    expect(t.outcome).toBe('created');
    expect(t.expected).toMatchObject({ type: 'A', content: '192.0.2.1' });
    expect(t.state).toBe('in_sync');
    expect(t.record).toMatchObject({ type: 'A', content: '192.0.2.1', managed: true, orphan: null });
    expect(e.warnings).toEqual([]);
    expect(e.lastSyncAt).not.toBeNull();
  });

  it('excluded: names the pattern, and warns when a record still exists', async () => {
    h = await createDnsHarness();
    await h.sync(['grafana.home.example.com']);
    await h.setSetting('excluded_hostnames', '*.home.example.com');
    await h.sync(['grafana.home.example.com']);
    const e = await explain('grafana.home.example.com');
    expect(e.decision).toBe('excluded');
    expect(e.pattern).toBe('*.home.example.com');
    expect(e.policy.excludedBy).toBe('*.home.example.com');
    expect(e.reason).toContain('*.home.example.com');
    expect(e.otherRecords).toHaveLength(1);
    expect(e.warnings.join(' ')).toMatch(/Excluded, but a record still exists at fake-p1/);
  });

  it('a short name excluded at its FQDN names the pattern', async () => {
    h = await createDnsHarness({ env: { DNS_ROUTING_MODE: 'default-only' } });
    await h.setSetting('excluded_hostnames', 'app.example.com');
    await h.sync(['app']);
    const e = await explain('app');
    expect(e.decision).toBe('excluded');
    expect(e.pattern).toBe('app.example.com');
    expect(e.reason).toContain('app.example.com');
    expect(e.reason).not.toContain('undefined');
  });

  it('no_provider: no zone matches', async () => {
    h = await createDnsHarness();
    await h.sync(['app.other.org']);
    const e = await explain('app.other.org');
    expect(e.decision).toBe('no_provider');
    expect(e.routing.via).toBe('none');
    expect(e.targets).toEqual([]);
  });

  it('skip_label and not_managed are told apart', async () => {
    h = await createDnsHarness({ env: { DNS_DEFAULT_MANAGE: 'false' } });
    await h.sync(['a.example.com', 'b.example.com', 'c.example.com'], {
      'a.example.com': { 'dns.skip': 'true' },
      'b.example.com': {},
      'c.example.com': { 'dns.manage': 'true' },
    });
    expect((await explain('a.example.com')).decision).toBe('skip_label');
    expect((await explain('b.example.com')).decision).toBe('not_managed');
    const c = await explain('c.example.com');
    expect(c.decision).toBe('published');
    expect(c.labels).toEqual({ 'dns.manage': 'true' });
  });

  it('label routing is reported, and a short name resolves to its FQDN', async () => {
    h = await createDnsHarness({ providers: [{ id: 'p1' }, { id: 'p2', zone: 'home.example.com' }] });
    await h.sync(['nas.home.example.com'], { 'nas.home.example.com': { 'dns.provider': 'fake-p2' } });
    const e = await explain('nas.home.example.com');
    expect(e.routing.via).toBe('label_provider');
    expect(e.targets.map((t) => t.provider.id)).toEqual(['p2']);
  });

  it('drift: the record on file differs from what TrafegoDNS expects', async () => {
    h = await createDnsHarness();
    await h.sync(['app.example.com']);
    await h.db.update(dnsRecords).set({ content: '198.51.100.9' }).where(eq(dnsRecords.name, 'app.example.com'));
    const e = await explain('app.example.com');
    expect(e.targets[0]!.state).toBe('drift');
    expect(e.targets[0]!.differences).toEqual(['content']);
  });

  it('failed write: outcome failed with the provider error, and a warning', async () => {
    h = await createDnsHarness();
    h.providers[0]!.failNext = { op: 'create', error: new Error('zone is read-only') };
    await h.sync(['app.example.com']);
    const t = (await explain('app.example.com')).targets[0]!;
    expect(t.outcome).toBe('failed');
    expect(t.state).toBe('missing');
    expect((await explain('app.example.com')).warnings.join(' ')).toContain('failed');
  });

  it('not_seen: an orphaned record shows when cleanup will act', async () => {
    h = await createDnsHarness();
    await h.setSetting('cleanup_orphaned', 'true');
    await h.setSetting('cleanup_grace_period', '60');
    await h.sync(['old.example.com', 'app.example.com']);
    await h.sync(['app.example.com']);
    const e = await explain('old.example.com');
    expect(e.seen).toBe(false);
    expect(e.decision).toBe('not_seen');
    expect(e.otherRecords).toHaveLength(1);
    const orphan = e.otherRecords[0]!.orphan!;
    expect(orphan.action).toBe('delete');
    expect(new Date(orphan.actAt!).getTime() - new Date(orphan.orphanedAt).getTime()).toBe(60 * 60_000);
    expect(e.warnings.join(' ')).toMatch(/will be deleted/);
  });

  it('not_seen with nothing on file still reports policy that would apply', async () => {
    h = await createDnsHarness();
    await h.setSetting('excluded_hostnames', '*.home.example.com');
    const e = await explain('new.home.example.com');
    expect(e.decision).toBe('not_seen');
    expect(e.lastSyncAt).toBeNull();
    expect(e.policy.excludedBy).toBe('*.home.example.com');
    expect(e.reason).toMatch(/will be excluded/);
  });

  it('list: every seen name plus names only on file, sorted', async () => {
    h = await createDnsHarness();
    await h.setSetting('cleanup_orphaned', 'true');
    await h.setSetting('cleanup_grace_period', '60');
    await h.sync(['old.example.com', 'b.example.com']);
    await h.setSetting('excluded_hostnames', 'x.example.com');
    await h.sync(['b.example.com', 'x.example.com', 'a.other.org']);
    const list = await all();
    expect(list.map((e) => [e.hostname, e.decision])).toEqual([
      ['a.other.org', 'no_provider'],
      ['b.example.com', 'published'],
      ['old.example.com', 'not_seen'],
      ['x.example.com', 'excluded'],
    ]);
  });
});
