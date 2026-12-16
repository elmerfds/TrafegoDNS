/**
 * remove_forbidden_records: records that already exist at a provider a rule now forbids.
 * Off (default): left live. On: removed after the cleanup grace period, only when every safety
 * check in forbiddenRemoval.ts holds. Most tests use cf and lan, both holding example.com; the
 * name is first published to cf, then a rule keeps it off cf while lan carries it.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createDnsHarness, type DnsHarness } from '../../helpers/dnsManagerHarness.js';
import { explainHostname } from '../../../src/services/HostnameExplainer.js';
import { eventBus, EventTypes, type EventType } from '../../../src/core/EventBus.js';
import { dnsRecords, excludedHostnames, preservedHostnames, tunnels, tunnelIngressRules, providers as providersTable } from '../../../src/database/schema/index.js';
import { TunnelManager } from '../../../src/services/TunnelManager.js';

let h: DnsHarness | undefined;
const unsubs: Array<() => void> = [];
afterEach(async () => {
  unsubs.splice(0).forEach((u) => u());
  await h?.cleanup();
  h = undefined;
});

function capture(type: EventType): Array<Record<string, unknown>> {
  const seen: Array<Record<string, unknown>> = [];
  unsubs.push(eventBus.subscribe(type, (d) => { seen.push(d as Record<string, unknown>); }));
  return seen;
}
const settle = () => new Promise((r) => setTimeout(r, 20));
const at = (i: number) => [...h!.providers[i]!.remote.values()].map((r) => r.name).sort();
const explain = (n: string) => explainHostname(n, h!.manager.getLastSyncTrace(), h!.manager.getAllProviders());
const rowAt = async (providerId: string, name = 'nas.example.com') =>
  (await h!.tracked()).find((r) => r.providerId === providerId && r.name === name);
const all = (...names: string[]) => Object.fromEntries(names.map((n) => [n, { 'dns.providers': 'all' }]));
const syncAll = (...names: string[]) => h!.sync(names, all(...names));

/** nas.example.com published to cf only, then a rule keeps it off cf. Grace period 15 minutes. */
async function forbiddenAfterPublish(opts: { remove: boolean }) {
  h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }, { id: 'lan', zone: 'example.com' }] });
  await h.setSetting('cleanup_grace_period', '15');
  if (opts.remove) await h.setSetting('remove_forbidden_records', 'true');
  await h.sync(['nas.example.com'], { 'nas.example.com': { 'dns.providers': 'cf' } });
  expect(at(0)).toEqual(['nas.example.com']);
  await h.addRule('nas.example.com', { excludeFrom: ['cf'] });
}

/** Move pending marks back past the grace period. */
async function graceElapsed() {
  await h!.db.update(dnsRecords).set({ forbiddenAt: new Date(Date.now() - 16 * 60_000) }).where(sql`${dnsRecords.forbiddenAt} is not null`);
  await h!.db.update(tunnelIngressRules).set({ forbiddenAt: new Date(Date.now() - 16 * 60_000) }).where(sql`${tunnelIngressRules.forbiddenAt} is not null`);
}

describe('remove_forbidden_records', () => {
  it('off by default: the record stays live and explain says so', async () => {
    await forbiddenAfterPublish({ remove: false });
    await h!.setSetting('cleanup_grace_period', '0');
    await syncAll('nas.example.com');
    await syncAll('nas.example.com');
    expect(at(0)).toEqual(['nas.example.com']);
    expect((await rowAt('cf'))!.forbiddenAt).toBeNull();
    const e = await explain('nas.example.com');
    expect(e.cleanup.removeForbidden).toBe(false);
    expect(e.warnings.join(' ')).toMatch(/TrafegoDNS will not remove it/);
  });

  it('on: marks, says when it goes, and removes it after the grace period once lan has the name', async () => {
    await forbiddenAfterPublish({ remove: true });
    const { auditService } = await import('../../../src/services/AuditService.js');
    await auditService.init();
    const pending = capture(EventTypes.DNS_RECORD_ORPHANED);
    const deleted = capture(EventTypes.DNS_RECORD_DELETED);

    await syncAll('nas.example.com');
    await settle();
    expect(at(0)).toEqual(['nas.example.com']);
    expect(at(1)).toEqual(['nas.example.com']);
    expect((await rowAt('cf'))!.forbiddenBy).toBe('nas.example.com');
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ providerId: 'cf', reason: 'forbidden_by_rule', pattern: 'nas.example.com', gracePeriodMinutes: 15 });
    expect(typeof pending[0]!.removeAt).toBe('string');

    const before = await explain('nas.example.com');
    const target = before.targets.find((t) => t.provider.id === 'cf')!;
    expect(target.record!.removal).toMatchObject({ pattern: 'nas.example.com', keptBecause: null });
    expect(before.warnings.join(' ')).toMatch(/TrafegoDNS will remove its record there at /);

    // Inside the grace period: nothing happens and no second event
    await syncAll('nas.example.com');
    await settle();
    expect(at(0)).toEqual(['nas.example.com']);
    expect(pending).toHaveLength(1);

    await graceElapsed();
    await syncAll('nas.example.com');
    await settle();
    expect(at(0)).toEqual([]);
    expect(at(1)).toEqual(['nas.example.com']);
    expect(await rowAt('cf')).toBeUndefined();
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({ providerId: 'cf', reason: 'forbidden_by_rule', pattern: 'nas.example.com' });

    const after = await explain('nas.example.com');
    expect(after.removedByRule).toHaveLength(1);
    expect(after.removedByRule[0]!.message).toMatch(/^Removed from fake-cf at .* because of rule nas\.example\.com\.$/);
  });

  it('a rule removed during the grace period means nothing is deleted', async () => {
    await forbiddenAfterPublish({ remove: true });
    await syncAll('nas.example.com');
    expect((await rowAt('cf'))!.forbiddenAt).not.toBeNull();
    await h!.db.delete(excludedHostnames);
    await graceElapsed();
    await syncAll('nas.example.com');
    expect(at(0)).toEqual(['nas.example.com']);
    expect((await rowAt('cf'))!.forbiddenAt).toBeNull();
  });

  it('an edited rule restarts the grace period', async () => {
    await forbiddenAfterPublish({ remove: true });
    const pending = capture(EventTypes.DNS_RECORD_ORPHANED);
    await syncAll('nas.example.com');
    await graceElapsed();
    const oldAt = (await rowAt('cf'))!.forbiddenAt as Date;
    // Same pattern, different provider list
    await h!.db.update(excludedHostnames).set({ excludeFrom: ['cf', 'other'] }).where(eq(excludedHostnames.pattern, 'nas.example.com'));
    await syncAll('nas.example.com');
    await settle();
    expect(at(0)).toEqual(['nas.example.com']);
    const row = (await rowAt('cf'))!;
    expect((row.forbiddenAt as Date).getTime()).toBeGreaterThan(oldAt.getTime());
    expect(pending).toHaveLength(2);
  });

  it('turning the option off during the grace period cancels the removal', async () => {
    await forbiddenAfterPublish({ remove: true });
    await syncAll('nas.example.com');
    await h!.setSetting('remove_forbidden_records', 'false');
    await graceElapsed();
    await syncAll('nas.example.com');
    expect(at(0)).toEqual(['nas.example.com']);
    expect((await rowAt('cf'))!.forbiddenAt).toBeNull();
  });

  it('never removes hand-made, adopted or preserved records', async () => {
    await forbiddenAfterPublish({ remove: true });
    const names = ['nas.example.com', 'api.example.com', 'old.example.com', 'keep.example.com'];
    await syncAll(...names);
    const set = (name: string, v: Record<string, unknown>) =>
      h!.db.update(dnsRecords).set(v).where(sql`${dnsRecords.name} = ${name} and ${dnsRecords.providerId} = 'cf'`);
    await set('api.example.com', { source: 'api' });
    await set('old.example.com', { ownership: 'adopted' });
    const now = new Date();
    await h!.db.insert(preservedHostnames).values({ id: 'p1', hostname: 'keep.example.com', createdAt: now, updatedAt: now });
    await h!.addRule('*.example.com', { excludeFrom: ['cf'] });
    await h!.setSetting('cleanup_grace_period', '0');
    await syncAll(...names);
    await syncAll(...names);
    // nas (made by TrafegoDNS from a monitor) goes from cf; the rest stays
    expect(at(0)).toEqual(['api.example.com', 'keep.example.com', 'old.example.com']);
    const e = await explain('api.example.com');
    expect(e.warnings.join(' ')).toMatch(/TrafegoDNS did not create it, so it will not remove it/);
  });
});

describe('safety checks', () => {
  it('a rule whose provider list cannot be read never deletes anything', async () => {
    h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }, { id: 'lan', zone: 'example.com' }] });
    await h.setSetting('remove_forbidden_records', 'true');
    await h.setSetting('cleanup_grace_period', '0');
    const names = ['a.example.com', 'b.example.com', 'c.example.com'];
    await syncAll(...names);
    expect(await h.tracked()).toHaveLength(6);
    const now = Date.now();
    h.db.run(sql`insert into excluded_hostnames (id, pattern, exclude_from, created_at, updated_at) values ('bad', '*.example.com', 'not json', ${now}, ${now})`);
    await syncAll(...names);
    await syncAll(...names);
    await syncAll(...names);
    expect(await h.tracked()).toHaveLength(6);
    expect(at(0)).toEqual(names);
    expect(at(1)).toEqual(names);
    expect((await h.tracked()).every((r) => r.forbiddenAt === null)).toBe(true);
    const e = await explain('a.example.com');
    expect(e.warnings.join(' ')).toMatch(/The rule \*\.example\.com could not be read .* never causes a record to be removed/);
  });

  it('keeps the only remaining record when the allowed provider is unavailable', async () => {
    h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }, { id: 'lan', zone: 'example.com' }] });
    await h.setSetting('remove_forbidden_records', 'true');
    await h.setSetting('cleanup_grace_period', '0');
    await h.sync(['nas.example.com'], { 'nas.example.com': { 'dns.providers': 'cf' } });
    await h.addRule('nas.example.com', { onlyTo: ['lan'] });
    await h.disableProvider('lan');
    await syncAll('nas.example.com');
    await syncAll('nas.example.com');
    await syncAll('nas.example.com');
    expect(at(0)).toEqual(['nas.example.com']);
    const row = (await rowAt('cf'))!;
    expect(row.forbiddenAt).not.toBeNull(); // the mark is held, not dropped
    const e = await explain('nas.example.com');
    const rec = [...e.targets.map((t) => t.record), ...e.otherRecords].find((r) => r?.id === row.id)!;
    expect(rec.removal!.keptBecause).toMatch(/fake-lan has no record for this name yet/);
    expect(e.warnings.join(' ')).toMatch(/kept for now: fake-lan has no record/);
  });

  it('above the per-sync cap nothing is removed, with one warning; under it, removal goes ahead', async () => {
    h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }, { id: 'lan', zone: 'example.com' }] });
    await h.setSetting('remove_forbidden_records', 'true');
    await h.setSetting('cleanup_grace_period', '0');
    await h.setSetting('remove_forbidden_max_per_sync', '2');
    const warnings = capture(EventTypes.ERROR_OCCURRED);
    const names = ['a.example.com', 'b.example.com', 'c.example.com'];
    await syncAll(...names);
    await h.addRule('*.example.com', { excludeFrom: ['cf'] });
    await syncAll(...names); // marks
    await syncAll(...names); // 3 due, cap 2
    await syncAll(...names); // same situation: no repeat warning
    await settle();
    expect(at(0)).toEqual(names);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ source: 'remove_forbidden_records' });
    expect(String(warnings[0]!.error)).toMatch(/3 records are due .* safety cap of 2/);
    await h.setSetting('remove_forbidden_max_per_sync', '3');
    await syncAll(...names);
    expect(at(0)).toEqual([]);
    expect(at(1)).toEqual(names);
  });

  it('no timer while the provider is not loaded; it re-arms with a new event when the provider is back', async () => {
    await forbiddenAfterPublish({ remove: true });
    const pending = capture(EventTypes.DNS_RECORD_ORPHANED);
    await syncAll('nas.example.com');
    await settle();
    expect(pending).toHaveLength(1);
    const instances = (h!.manager as unknown as { providerInstances: Map<string, unknown> }).providerInstances;
    const cf = instances.get('cf');
    instances.delete('cf');
    await graceElapsed();
    await syncAll('nas.example.com');
    expect((await rowAt('cf'))!.forbiddenAt).toBeNull();
    instances.set('cf', cf);
    await h!.db.update(providersTable).set({ enabled: true }).where(eq(providersTable.id, 'cf'));
    await syncAll('nas.example.com');
    await settle();
    expect(pending).toHaveLength(2);
    const row = (await rowAt('cf'))!;
    expect(Date.now() - (row.forbiddenAt as Date).getTime()).toBeLessThan(60_000); // fresh grace period
    expect(at(0)).toEqual(['nas.example.com']);
  });
});

describe('tunnel routes', () => {
  async function withTunnel() {
    h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }, { id: 'lan', zone: 'example.com' }] });
    await h.setSetting('remove_forbidden_records', 'true');
    await h.setSetting('cleanup_grace_period', '15');
    const now = new Date();
    await h.db.insert(tunnels).values({ id: 't1', providerId: 'cf', tunnelId: 'abc', name: 'home', createdAt: now, updatedAt: now });
    for (const [id, hostname, source] of [['r1', 'app.example.com', 'auto'], ['r2', 'hand.example.com', 'api']] as const) {
      await h.db.insert(tunnelIngressRules).values({ id, tunnelId: 't1', hostname, service: 'http://app:80', source, createdAt: now, updatedAt: now });
    }
    const removed: string[] = [];
    const { container, ServiceTokens } = await import('../../../src/core/ServiceContainer.js');
    container.registerInstance(ServiceTokens.TUNNEL_MANAGER, {
      isTunnelSupportAvailable: () => true,
      getProviderId: () => 'cf',
      ensureIngressRule: async () => {},
      cleanupOrphanedIngressRules: async () => {},
      removeAutoRoute: async (id: string) => {
        removed.push(id);
        await h!.db.delete(tunnelIngressRules).where(eq(tunnelIngressRules.id, id));
        return { hostname: 'app.example.com', cname: 'abc.cfargotunnel.com' };
      },
    } as never);
    await h.addRule('*.example.com', { excludeFrom: ['cf'] });
    return removed;
  }

  it('marks the auto route, shows it in explain, and removes it once the name is live at lan', async () => {
    const removed = await withTunnel();
    const pending = capture(EventTypes.DNS_RECORD_ORPHANED);
    const deleted = capture(EventTypes.DNS_RECORD_DELETED);
    await syncAll('app.example.com', 'hand.example.com');
    await settle();
    expect(pending.map((p) => (p.record as { name: string }).name)).toEqual(['app.example.com']);
    expect(pending[0]).toMatchObject({ source: { kind: 'tunnel' }, record: { type: 'CNAME', content: 'abc.cfargotunnel.com' } });
    const e = await explain('app.example.com');
    expect(e.tunnelRemoval).toMatchObject([{ hostname: 'app.example.com', pattern: '*.example.com' }]);
    expect(e.warnings.join(' ')).toMatch(/will remove its tunnel route and CNAME at /);
    await graceElapsed();
    await syncAll('app.example.com', 'hand.example.com');
    await settle();
    expect(removed).toEqual(['r1']);
    expect(deleted[0]).toMatchObject({ reason: 'forbidden_by_rule', source: { kind: 'tunnel' } });
  });

  it('keeps the route while the name is published nowhere else', async () => {
    const removed = await withTunnel();
    await h!.sync([]); // the name is not seen, so nothing carries it
    await graceElapsed();
    await h!.sync([]);
    expect(removed).toEqual([]);
  });
});

describe('TunnelManager.removeAutoRoute', () => {
  async function setup(rows: Array<{ id: string; hostname: string; path?: string; source: 'auto' | 'api' }>, remote: Array<{ hostname: string }> | null | 'fail') {
    h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }] });
    const now = new Date();
    await h.db.insert(tunnels).values({ id: 't1', providerId: 'cf', tunnelId: 'abc', name: 'home', createdAt: now, updatedAt: now });
    for (const r of rows) {
      await h.db.insert(tunnelIngressRules).values({ id: r.id, tunnelId: 't1', hostname: r.hostname, service: 'http://app:80', path: r.path ?? null, source: r.source, createdAt: now, updatedAt: now });
    }
    const calls: unknown[] = [];
    const tm = new TunnelManager({} as never);
    Object.assign(tm as unknown as Record<string, unknown>, {
      providerId: 'cf',
      tunnelProvider: {
        removeRoute: async (...a: unknown[]) => { calls.push(['route', ...a]); },
        cleanupRouteDns: async (...a: unknown[]) => { calls.push(['dns', ...a]); },
        getRouteConfig: async () => {
          if (remote === 'fail') throw new Error('api down');
          return remote === null ? null : { routes: remote.map((r) => ({ ...r, service: 'http://x:80' })) };
        },
      },
    });
    return { tm, calls };
  }

  it('removes only the matching entry, and the CNAME when nothing else uses it; never hand-made routes', async () => {
    const { tm, calls } = await setup([
      { id: 'r1', hostname: 'app.example.com', path: '/api', source: 'auto' },
      { id: 'r2', hostname: 'hand.example.com', source: 'api' },
    ], [{ hostname: 'hand.example.com' }]);
    expect(await tm.removeAutoRoute('r2')).toBeNull();
    expect(await tm.removeAutoRoute('r1')).toEqual({ hostname: 'app.example.com', cname: 'abc.cfargotunnel.com', cnameKept: false });
    expect(calls).toEqual([
      ['route', 'abc', 'app.example.com', { path: '/api', service: 'http://app:80' }],
      ['dns', 'app.example.com', 'abc'],
    ]);
    expect((await h!.db.select().from(tunnelIngressRules)).map((r) => r.id)).toEqual(['r2']);
  });

  it('keeps the shared CNAME while a manual /admin route for the same name remains', async () => {
    const { tm, calls } = await setup([
      { id: 'r1', hostname: 'app.example.com', source: 'auto' },
      { id: 'r2', hostname: 'App.example.com', path: '/admin', source: 'api' },
    ], [{ hostname: 'app.example.com' }]);
    expect(await tm.removeAutoRoute('r1')).toMatchObject({ cnameKept: true });
    expect(calls.filter((c) => (c as string[])[0] === 'dns')).toEqual([]);
  });

  it('keeps the CNAME while a dashboard-added entry for the name remains, or when the config cannot be read', async () => {
    for (const remote of [[{ hostname: 'APP.example.com' }], null, 'fail'] as const) {
      const { tm, calls } = await setup([{ id: 'r1', hostname: 'app.example.com', source: 'auto' }], remote as never);
      expect(await tm.removeAutoRoute('r1')).toMatchObject({ cnameKept: true });
      expect(calls.filter((c) => (c as string[])[0] === 'dns')).toEqual([]);
      await h!.cleanup();
      h = undefined;
    }
  });
});
