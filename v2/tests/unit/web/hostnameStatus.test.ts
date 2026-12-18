import { describe, it, expect } from 'vitest';
import { describeHostname, providerMono, until } from '../../../web/src/next/hostnameStatus';
import type { ExplainedProvider, ExplainedTarget, HostnameExplanation } from '../../../web/src/api/hostnames';

const NOW = Date.parse('2026-12-17T12:00:00Z');

const cf: ExplainedProvider = { id: 'p1', name: 'Cloudflare', type: 'cloudflare', zone: 'example.com', enabled: true, public: true };
const lan: ExplainedProvider = { id: 'p2', name: 'dns29', type: 'technitium', zone: 'home.example.com', enabled: true, public: false };

function target(p: ExplainedProvider, over: Partial<ExplainedTarget> = {}): ExplainedTarget {
  return {
    provider: p, fqdn: 'app.example.com', decision: 'publish',
    expected: { type: 'CNAME', content: 'example.com', proxied: true },
    outcome: 'unchanged', state: 'in_sync', record: null, ...over,
  };
}

function name(over: Partial<HostnameExplanation> = {}): HostnameExplanation {
  return {
    hostname: 'app.example.com', lastSyncAt: '2026-12-17T11:59:00Z', seen: true,
    decision: 'published', reason: 'Published.', routing: { via: 'zone' },
    origins: [{ kind: 'traefik', router: 'app@docker' }], labels: {}, targets: [target(cf)], otherRecords: [],
    policy: { excludedBy: null, onlyTo: null, excludedFrom: [], preservedBy: null, override: null },
    cleanup: { enabled: true, gracePeriodMinutes: 15, removeForbidden: false },
    tunnelRemoval: [], removedByRule: [], warnings: [], ...over,
  };
}

describe('describeHostname', () => {
  it('splits the name at the provider zone and names the Traefik router', () => {
    const v = describeHostname(name({ hostname: 'grafana.home.example.com', targets: [target(lan, { fqdn: 'grafana.home.example.com' })] }), NOW);
    expect([v.sub, v.zone]).toEqual(['grafana', '.home.example.com']);
    expect(v.source).toBe('Traefik router app@docker');
    expect(v.provider).toBe('dns29');
    expect(v.mono).toBe('TN');
  });

  it('marks a published, in-sync name ok', () => {
    const v = describeHostname(name(), NOW);
    expect([v.kind, v.group, v.label]).toEqual(['ok', 'ok', 'In sync']);
    expect(v.route.branches[0]).toEqual({ name: 'Cloudflare', sub: 'Written, proxied', kind: 'ok' });
    expect(v.headline).toBe('Published to Cloudflare, proxied.');
  });

  it('flags a record changed at the provider for attention', () => {
    const v = describeHostname(name({ targets: [target(cf, { state: 'drift', differences: ['content'] })] }), NOW);
    expect([v.kind, v.group, v.label]).toEqual(['att', 'need', 'Changed at Cloudflare']);
    expect(v.headline).toBe('The record at Cloudflare no longer matches what TrafegoDNS wants: the value differs.');
  });

  it('puts a failed write above drift', () => {
    const v = describeHostname(name({ targets: [target(cf, { state: 'drift' }), target(lan, { outcome: 'failed', error: 'timeout' })] }), NOW);
    expect([v.kind, v.label]).toEqual(['bad', 'Write failed at dns29']);
    expect(v.provider).toBe('Cloudflare +1');
  });

  it('does not call a write still in progress missing', () => {
    const v = describeHostname(name({ targets: [target(cf, { state: 'missing', outcome: 'pending' })] }), NOW);
    expect(v.label).toBe('In sync');
    expect(v.route.branches[0].sub).toBe('Writing');
  });

  it('counts down to orphan cleanup for a name that left Traefik', () => {
    const v = describeHostname(name({
      decision: 'not_seen', seen: false, origins: [], targets: [],
      otherRecords: [{
        id: 'r1', type: 'CNAME', content: 'example.com', ttl: 1, proxied: true, managed: true, source: 'traefik',
        ownership: 'managed', lastSyncedAt: null, removal: null, provider: cf,
        orphan: { orphanedAt: '2026-12-17T11:49:00Z', actAt: '2026-12-17T12:11:00Z', action: 'delete' },
      }],
    }), NOW);
    expect([v.kind, v.label, v.source]).toEqual(['att', 'Removing in 11 min', 'Not in the last sync']);
    expect(v.provider).toBe('Cloudflare');
  });

  it('says handing back, not removing, for a record that pre-dated TrafegoDNS', () => {
    const v = describeHostname(name({
      decision: 'not_seen', seen: false, origins: [], targets: [],
      otherRecords: [{
        id: 'r1', type: 'A', content: '192.0.2.1', ttl: 1, proxied: null, managed: true, source: 'discovered',
        ownership: 'adopted', lastSyncedAt: null, removal: null, provider: cf,
        orphan: { orphanedAt: '2026-12-17T11:00:00Z', actAt: '2026-12-17T14:00:00Z', action: 'release' },
      }],
    }), NOW);
    expect(v.label).toBe('Handing back in 2 h');
  });

  it('shows a record a new rule forbids as leaving, though it sits on its not_allowed target', () => {
    const v = describeHostname(name({
      targets: [
        target(lan),
        target(cf, {
          decision: 'not_allowed', pattern: '*.home.example.com', state: 'not_applicable', outcome: null,
          record: {
            id: 'r9', type: 'CNAME', content: 'example.com', ttl: 1, proxied: true, managed: true, source: 'traefik',
            ownership: 'managed', lastSyncedAt: null, orphan: null,
            removal: { pattern: '*.home.example.com', since: '2026-12-17T11:50:00Z', removeAt: '2026-12-17T12:10:00Z', keptBecause: null },
          },
        }),
      ],
      policy: { excludedBy: null, onlyTo: { patterns: ['*.home.example.com'], providers: [lan] }, excludedFrom: [], preservedBy: null, override: null },
    }), NOW);
    expect([v.kind, v.label]).toEqual(['att', 'Leaving Cloudflare in 10 min']);
  });

  it('shows excluded names as not published, with the exclusion as the hub', () => {
    const v = describeHostname(name({ decision: 'excluded', targets: [], policy: { excludedBy: 'printer.example.com', onlyTo: null, excludedFrom: [], preservedBy: null, override: null } }), NOW);
    expect([v.kind, v.group, v.label, v.provider]).toEqual(['off', 'off', 'Excluded', 'Nowhere']);
    expect([v.route.hub, v.route.hubSub]).toEqual(['Excluded', 'printer.example.com']);
  });

  it('draws a provider a rule keeps the name away from as a blocked branch', () => {
    const v = describeHostname(name({
      targets: [target(lan), target(cf, { decision: 'not_allowed', pattern: '*.home.example.com' })],
      policy: { excludedBy: null, onlyTo: { patterns: ['*.home.example.com'], providers: [lan] }, excludedFrom: [], preservedBy: null, override: null },
    }), NOW);
    expect(v.route.branches.map((b) => b.kind)).toEqual(['ok', 'no']);
    expect([v.route.hub, v.route.hubSub]).toEqual(['Rule', '*.home.example.com']);
    expect(v.headline).toBe('Published to dns29, proxied. A rule keeps it off Cloudflare.');
  });

  it('labels tunnel names and adds the tunnel branch', () => {
    const v = describeHostname(name({ decision: 'tunnel', tunnel: { name: 'media', service: 'http://jellyfin:8096' }, targets: [] }), NOW);
    expect([v.kind, v.label]).toEqual(['tun', 'Through tunnel media']);
    expect(v.route.branches).toContainEqual({ name: 'Tunnel', sub: 'media', kind: 'tun' });
  });

  it('treats a name added by hand and preserved as fine', () => {
    const v = describeHostname(name({
      decision: 'not_seen', seen: false, origins: [], targets: [],
      policy: { excludedBy: null, onlyTo: null, excludedFrom: [], preservedBy: 'status.example.com', override: null },
      otherRecords: [{
        id: 'r1', type: 'CNAME', content: 'status.example.net', ttl: 1, proxied: false, managed: false, source: 'api',
        ownership: null, lastSyncedAt: null, removal: null, orphan: null, provider: cf,
      }],
    }), NOW);
    expect([v.kind, v.group, v.label, v.source]).toEqual(['ok', 'ok', 'Preserved', 'Added by hand']);
  });
});

describe('names with nowhere to go', () => {
  it('ends the route at a blocked branch when no provider covers the zone', () => {
    const v = describeHostname(name({ decision: 'no_provider', targets: [] }), NOW);
    expect([v.kind, v.label]).toEqual(['bad', 'No provider for this zone']);
    expect(v.route.branches).toEqual([{ name: 'No provider', sub: 'for this zone', kind: 'no' }]);
  });
});

describe('helpers', () => {
  it('formats time until an action', () => {
    expect(until('2026-12-17T12:00:30Z', NOW)).toBe('in 1 min');
    expect(until('2026-12-17T11:00:00Z', NOW)).toBe('now');
    expect(until('2026-12-20T12:00:00Z', NOW)).toBe('in 3 days');
  });

  it('abbreviates providers', () => {
    expect(providerMono(lan)).toBe('TN');
    expect(providerMono({ ...lan, name: 'd29' })).toBe('D29');
    expect(providerMono({ ...cf, name: 'Main', type: null })).toBe('MAIN');
  });
});
