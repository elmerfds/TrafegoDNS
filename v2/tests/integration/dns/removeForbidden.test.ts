/**
 * remove_forbidden_records: records that already exist at a provider a rule now forbids.
 * Off (default): left live. On: removed after the cleanup grace period, only when TrafegoDNS
 * created them from a monitor, and never when preserved or globally excluded.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDnsHarness, type DnsHarness } from '../../helpers/dnsManagerHarness.js';
import { explainHostname } from '../../../src/services/HostnameExplainer.js';
import { eventBus, EventTypes, type EventType } from '../../../src/core/EventBus.js';
import { dnsRecords, excludedHostnames, preservedHostnames, tunnels, tunnelIngressRules } from '../../../src/database/schema/index.js';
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
const atCf = () => [...h!.providers[0]!.remote.values()].map((r) => r.name).sort();
const explain = (n: string) => explainHostname(n, h!.manager.getLastSyncTrace(), h!.manager.getAllProviders());
const cfRow = async () => (await h!.tracked()).find((r) => r.providerId === 'cf');

/** nas.example.com published to cf, then a rule keeps it off cf. Grace period 15 minutes. */
async function forbiddenAfterPublish(opts: { remove: boolean }) {
  h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }, { id: 'lan', zone: 'example.com' }] });
  await h.setSetting('cleanup_grace_period', '15');
  if (opts.remove) await h.setSetting('remove_forbidden_records', 'true');
  await h.sync(['nas.example.com'], { 'nas.example.com': { 'dns.providers': 'cf' } });
  expect(atCf()).toEqual(['nas.example.com']);
  await h.addRule('nas.example.com', { excludeFrom: ['cf'] });
}

/** Move the pending mark back past the grace period. */
async function graceElapsed() {
  await h!.db.update(dnsRecords).set({ forbiddenAt: new Date(Date.now() - 16 * 60_000) }).where(eq(dnsRecords.providerId, 'cf'));
}

describe('remove_forbidden_records', () => {
  it('off by default: the record stays live and explain says so', async () => {
    await forbiddenAfterPublish({ remove: false });
    await h!.setSetting('cleanup_grace_period', '0');
    await h!.sync(['nas.example.com']);
    await h!.sync(['nas.example.com']);
    expect(atCf()).toEqual(['nas.example.com']);
    expect((await cfRow())!.forbiddenAt).toBeNull();
    const e = await explain('nas.example.com');
    expect(e.cleanup.removeForbidden).toBe(false);
    expect(e.warnings.join(' ')).toMatch(/TrafegoDNS will not remove it/);
  });

  it('on: marks the record, says when it goes, and removes it after the grace period', async () => {
    await forbiddenAfterPublish({ remove: true });
    const { auditService } = await import('../../../src/services/AuditService.js');
    await auditService.init();
    const pending = capture(EventTypes.DNS_RECORD_ORPHANED);
    const deleted = capture(EventTypes.DNS_RECORD_DELETED);

    await h!.sync(['nas.example.com']);
    await settle();
    expect(atCf()).toEqual(['nas.example.com']);
    const row = (await cfRow())!;
    expect(row.forbiddenBy).toBe('nas.example.com');
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ providerId: 'cf', reason: 'forbidden_by_rule', pattern: 'nas.example.com', gracePeriodMinutes: 15 });
    expect(typeof pending[0]!.removeAt).toBe('string');

    const before = await explain('nas.example.com');
    const target = before.targets.find((t) => t.provider.id === 'cf')!;
    expect(target.record!.removal).toMatchObject({ pattern: 'nas.example.com' });
    expect(before.warnings.join(' ')).toMatch(/TrafegoDNS will remove its record there at /);

    // Still inside the grace period: nothing happens and no second event
    await h!.sync(['nas.example.com']);
    await settle();
    expect(atCf()).toEqual(['nas.example.com']);
    expect(pending).toHaveLength(1);

    await graceElapsed();
    await h!.sync(['nas.example.com']);
    await settle();
    expect(atCf()).toEqual([]);
    expect(await cfRow()).toBeUndefined();
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({ providerId: 'cf', reason: 'forbidden_by_rule', pattern: 'nas.example.com' });

    const after = await explain('nas.example.com');
    expect(after.removedByRule).toHaveLength(1);
    expect(after.removedByRule[0]!.message).toMatch(/^Removed from fake-cf at .* because of rule nas\.example\.com\.$/);
  });

  it('a rule removed during the grace period means nothing is deleted', async () => {
    await forbiddenAfterPublish({ remove: true });
    await h!.sync(['nas.example.com']);
    expect((await cfRow())!.forbiddenAt).not.toBeNull();
    await h!.db.delete(excludedHostnames);
    await graceElapsed();
    await h!.sync(['nas.example.com'], { 'nas.example.com': { 'dns.providers': 'cf' } });
    expect(atCf()).toEqual(['nas.example.com']);
    expect((await cfRow())!.forbiddenAt).toBeNull();
  });

  it('turning the option off during the grace period cancels the removal', async () => {
    await forbiddenAfterPublish({ remove: true });
    await h!.sync(['nas.example.com']);
    await h!.setSetting('remove_forbidden_records', 'false');
    await graceElapsed();
    await h!.sync(['nas.example.com']);
    expect(atCf()).toEqual(['nas.example.com']);
    expect((await cfRow())!.forbiddenAt).toBeNull();
  });

  it('never removes hand-made, adopted or preserved records, or globally excluded names', async () => {
    await forbiddenAfterPublish({ remove: true });
    for (const n of ['api.example.com', 'old.example.com', 'keep.example.com']) {
      await h!.sync([n], { [n]: { 'dns.providers': 'cf' } });
    }
    const set = (name: string, v: Record<string, unknown>) =>
      h!.db.update(dnsRecords).set(v).where(eq(dnsRecords.name, name));
    await set('api.example.com', { source: 'api' });
    await set('old.example.com', { ownership: 'adopted' });
    const at = new Date();
    await h!.db.insert(preservedHostnames).values({ id: 'p1', hostname: 'keep.example.com', createdAt: at, updatedAt: at });
    await h!.addRule('*.example.com', { excludeFrom: ['cf'] });
    await h!.setSetting('cleanup_grace_period', '0');
    await h!.sync([]);
    await h!.sync([]);
    // nas (made by TrafegoDNS from a monitor) goes; the rest stays
    expect(atCf()).toEqual(['api.example.com', 'keep.example.com', 'old.example.com']);
    const e = await explain('api.example.com');
    expect(e.warnings.join(' ')).toMatch(/TrafegoDNS did not create it, so it will not remove it/);
  });

  it('passes tunnel routes the rule, and leaves out excluded and preserved names', async () => {
    h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }] });
    await h.setSetting('remove_forbidden_records', 'true');
    let call: { enabled: boolean; gracePeriodMinutes: number; forbiddenBy: (n: string) => string | undefined } | undefined;
    const { container, ServiceTokens } = await import('../../../src/core/ServiceContainer.js');
    container.registerInstance(ServiceTokens.TUNNEL_MANAGER, {
      isTunnelSupportAvailable: () => true,
      getProviderId: () => 'cf',
      ensureIngressRule: async () => {},
      cleanupOrphanedIngressRules: async () => {},
      handleForbiddenRoutes: async (o: typeof call) => { call = o; },
    } as never);
    await h.addRule('*.lab.example.com', { excludeFrom: ['cf'] });
    const at = new Date();
    await h.db.insert(preservedHostnames).values({ id: 'p1', hostname: 'keep.lab.example.com', createdAt: at, updatedAt: at });
    await h.sync([]);
    expect(call!.enabled).toBe(true);
    expect(call!.forbiddenBy('x.lab.example.com')).toBe('*.lab.example.com');
    expect(call!.forbiddenBy('keep.lab.example.com')).toBeUndefined();
    expect(call!.forbiddenBy('www.example.com')).toBeUndefined();
  });
});

describe('TunnelManager.handleForbiddenRoutes', () => {
  async function tunnelSetup() {
    h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }] });
    const at = new Date();
    await h.db.insert(tunnels).values({ id: 't1', providerId: 'cf', tunnelId: 'abc', name: 'home', createdAt: at, updatedAt: at });
    for (const [id, hostname, source] of [['r1', 'app.example.com', 'auto'], ['r2', 'hand.example.com', 'api']] as const) {
      await h.db.insert(tunnelIngressRules).values({ id, tunnelId: 't1', hostname, service: 'http://app:80', source, createdAt: at, updatedAt: at });
    }
    const removed: string[] = [];
    const tm = new TunnelManager({} as never);
    Object.assign(tm as unknown as Record<string, unknown>, {
      providerId: 'cf',
      tunnelProvider: {
        removeRoute: async (_t: string, hn: string) => { removed.push(`route ${hn}`); },
        cleanupRouteDns: async (hn: string) => { removed.push(`cname ${hn}`); },
      },
    });
    return { tm, removed };
  }
  const forbidAll = () => '*.example.com';

  it('marks first, removes the ingress rule and its CNAME after the grace period, never hand-made routes', async () => {
    const { tm, removed } = await tunnelSetup();
    const deleted = capture(EventTypes.DNS_RECORD_DELETED);
    await tm.handleForbiddenRoutes({ enabled: true, gracePeriodMinutes: 15, forbiddenBy: forbidAll });
    expect(removed).toEqual([]);
    await h!.db.update(tunnelIngressRules).set({ forbiddenAt: new Date(Date.now() - 16 * 60_000) }).where(eq(tunnelIngressRules.id, 'r1'));
    await tm.handleForbiddenRoutes({ enabled: true, gracePeriodMinutes: 15, forbiddenBy: forbidAll });
    await settle();
    expect(removed).toEqual(['route app.example.com', 'cname app.example.com']);
    expect((await h!.db.select().from(tunnelIngressRules)).map((r) => r.id)).toEqual(['r2']);
    expect(deleted[0]).toMatchObject({ reason: 'forbidden_by_rule', record: { type: 'CNAME', name: 'app.example.com', content: 'abc.cfargotunnel.com' } });
  });

  it('off, or no rule any more: the mark is cleared and nothing is removed', async () => {
    const { tm, removed } = await tunnelSetup();
    await tm.handleForbiddenRoutes({ enabled: true, gracePeriodMinutes: 0, forbiddenBy: forbidAll });
    await tm.handleForbiddenRoutes({ enabled: false, gracePeriodMinutes: 0, forbiddenBy: forbidAll });
    expect(removed).toEqual([]);
    const [r1] = await h!.db.select().from(tunnelIngressRules).where(eq(tunnelIngressRules.id, 'r1'));
    expect(r1!.forbiddenAt).toBeNull();
  });
});

