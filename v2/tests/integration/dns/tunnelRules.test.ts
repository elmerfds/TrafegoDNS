/**
 * Provider rules apply to tunnel-routed names: the tunnel writes a CNAME at its own provider
 * (cf here), so onlyTo/excludeFrom must be checked before the tunnel step, on the FQDN.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createDnsHarness, type DnsHarness } from '../../helpers/dnsManagerHarness.js';
import { explainHostname } from '../../../src/services/HostnameExplainer.js';
import { withExclusionLock } from '../../../src/services/exclusions.js';

let h: DnsHarness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

interface FakeTunnels {
  ingress: string[];
  isExcluded?: (name: string) => boolean;
}

async function withTunnels(zones: Array<{ id: string; zone: string }>): Promise<FakeTunnels> {
  h = await createDnsHarness({ providers: zones });
  await h.setSetting('tunnel_mode', 'labeled');
  await h.setSetting('cleanup_orphaned', 'true');
  await h.setSetting('cleanup_grace_period', '0');
  const fake: FakeTunnels = { ingress: [] };
  const { container, ServiceTokens } = await import('../../../src/core/ServiceContainer.js');
  container.registerInstance(ServiceTokens.TUNNEL_MANAGER, {
    isTunnelSupportAvailable: () => true,
    getProviderId: () => 'cf',
    ensureIngressRule: async (_tunnel: string, hostname: string) => {
      fake.ingress.push(hostname);
    },
    cleanupOrphanedIngressRules: async (_active: Set<string>, _grace: number, isExcluded: (n: string) => boolean) => {
      fake.isExcluded = isExcluded;
    },
    handleForbiddenRoutes: async () => {},
  } as never);
  return fake;
}

const tunnelLabels = (name: string) => ({ [name]: { 'dns.tunnel': 'home', 'dns.tunnel.service': 'http://app:80' } });
const names = (i: number) => [...h!.providers[i]!.remote.values()].map((r) => r.name).sort();
const explain = (n: string) => explainHostname(n, h!.manager.getLastSyncTrace(), h!.manager.getAllProviders());

describe('provider rules and tunnels', () => {
  it('excludeFrom the tunnel provider: no ingress rule, no CNAME, no direct record anywhere', async () => {
    const t = await withTunnels([{ id: 'cf', zone: 'example.com' }, { id: 'lan', zone: 'example.com' }]);
    await h!.addRule('app.example.com', { excludeFrom: ['cf'] });
    await h!.sync(['app.example.com'], tunnelLabels('app.example.com'));
    expect(t.ingress).toEqual([]);
    expect(names(0)).toEqual([]);
    expect(names(1)).toEqual([]);
    const e = await explain('app.example.com');
    expect(e.decision).toBe('no_allowed_provider');
    expect(e.routing.via).toBe('tunnel');
    expect(e.reason).toMatch(/does not fall back to a direct record/);
  });

  it('onlyTo another provider: the tunnel is skipped and nothing falls back to a direct record', async () => {
    const t = await withTunnels([{ id: 'cf', zone: 'example.com' }, { id: 'lan', zone: 'home.example.com' }]);
    await h!.addRule('*.home.example.com', { onlyTo: ['lan'] });
    await h!.sync(['nas.home.example.com'], tunnelLabels('nas.home.example.com'));
    expect(t.ingress).toEqual([]);
    expect(names(0)).toEqual([]);
    expect(names(1)).toEqual([]);
    expect((await explain('nas.home.example.com')).decision).toBe('no_allowed_provider');
  });

  it('onlyTo the tunnel provider: the tunnel is used as normal', async () => {
    const t = await withTunnels([{ id: 'cf', zone: 'example.com' }]);
    await h!.addRule('app.example.com', { onlyTo: ['cf'] });
    await h!.sync(['app.example.com'], tunnelLabels('app.example.com'));
    expect(t.ingress).toEqual(['app.example.com']);
    expect((await explain('app.example.com')).decision).toBe('tunnel');
  });

  it('a short name is checked in the tunnel provider zone', async () => {
    const t = await withTunnels([{ id: 'cf', zone: 'home.example.com' }]);
    await h!.addRule('*.home.example.com', { excludeFrom: ['cf'] });
    await h!.sync(['nas'], tunnelLabels('nas'));
    expect(t.ingress).toEqual([]);
    expect(names(0)).toEqual([]);
  });

  it('ingress cleanup leaves names a rule keeps off the tunnel provider alone', async () => {
    const t = await withTunnels([{ id: 'cf', zone: 'example.com' }]);
    await h!.addRule('*.lab.example.com', { excludeFrom: ['cf'] });
    await h!.sync(['app.example.com'], tunnelLabels('app.example.com'));
    expect(t.isExcluded).toBeDefined();
    expect(t.isExcluded!('old.lab.example.com')).toBe(true);
    expect(t.isExcluded!('old')).toBe(false);
    expect(t.isExcluded!('gone.example.com')).toBe(false);
  });
});

describe('manual tunnel routes', () => {
  it('tunnelRuleBlocking names the rule that keeps a name off the tunnel provider', async () => {
    await withTunnels([{ id: 'cf', zone: 'home.example.com' }]);
    await h!.addRule('*.home.example.com', { excludeFrom: ['cf'] });
    expect(await h!.manager.tunnelRuleBlocking('nas')).toBe('*.home.example.com');
    expect(await h!.manager.tunnelRuleBlocking('nas.home.example.com')).toBe('*.home.example.com');
    expect(await h!.manager.tunnelRuleBlocking('app.example.com')).toBeUndefined();
  });
});

describe('rule changes during a sync', () => {
  it('also wait for a force re-sync', async () => {
    h = await createDnsHarness();
    await h.sync(['app.example.com']);
    const order: string[] = [];
    const m = h.manager as unknown as { forceResyncRecordsLocked: (id?: string) => Promise<unknown> };
    const inner = m.forceResyncRecordsLocked.bind(h.manager);
    m.forceResyncRecordsLocked = async (id?: string) => {
      const r = await inner(id);
      await new Promise((res) => setTimeout(res, 20));
      order.push('resync done');
      return r;
    };
    const resync = h.manager.forceResyncRecords();
    await withExclusionLock(async () => {
      order.push('rule saved');
    });
    await resync;
    expect(order).toEqual(['resync done', 'rule saved']);
  });

  it('wait until the sync has written its records', async () => {
    h = await createDnsHarness();
    const order: string[] = [];
    const fake = h.providers[0]!;
    const original = fake.createRecord.bind(fake);
    fake.createRecord = async (input) => {
      await new Promise((r) => setTimeout(r, 30));
      order.push(`write ${input.name}`);
      return original(input);
    };
    const sync = h.sync(['app.example.com']);
    await new Promise((r) => setTimeout(r, 0));
    await withExclusionLock(async () => {
      order.push('rule saved');
    });
    await sync;
    expect(order).toEqual(['write app.example.com', 'rule saved']);
  });
});
