import { describe, it, expect } from 'vitest';
import {
  buildRules, doesText, exampleNames, matchesPattern, matchingNames, ruleRoute, ruleSentence, splitPattern, testSteps, testableName,
} from '../../../web/src/next/rulesModel';
import type { ExcludedHostname } from '../../../web/src/api/excludedHostnames';
import type { HostnameOverride } from '../../../web/src/api/overrides';
import type { PreservedHostname } from '../../../web/src/api/preservedHostnames';
import type { Provider } from '../../../web/src/api/providers';
import type { HostnameExplanation } from '../../../web/src/api/hostnames';

const prov = (id: string, name: string, o: Partial<Provider> = {}): Provider => ({
  id, name, type: 'rfc2136', isDefault: false, enabled: true, createdAt: '', updatedAt: '', ...o,
});
const local = prov('p1', 'dns29', { isDefault: true });
const cloud = prov('p2', 'Cloudflare', { type: 'cloudflare' });
const providers = [local, cloud];

const ex = (o: Partial<ExcludedHostname>): ExcludedHostname => ({
  id: 'e1', pattern: 'printer.example.com', onlyTo: null, excludeFrom: null, note: null, createdBy: 'sam',
  source: 'list', createdAt: '2026-09-03T10:00:00Z', updatedAt: '2026-09-03T10:00:00Z', ...o,
});
const ov = (o: Partial<HostnameOverride>): HostnameOverride => ({
  id: 'o1', hostname: 'ssh.example.com', proxied: false, ttl: 60, recordType: null, content: null, providerId: null, reason: null,
  enabled: true, createdAt: '2026-06-14T10:00:00Z', updatedAt: '', ...o,
});
const pr = (o: Partial<PreservedHostname>): PreservedHostname => ({ id: 'r1', hostname: 'db.example.com', reason: null, createdAt: '2026-06-14T10:00:00Z', updatedAt: '', ...o });

describe('matchesPattern', () => {
  it('matches exact names and wildcards the way the server does', () => {
    expect(matchesPattern('grafana.home.example.com', '*.home.example.com')).toBe(true);
    expect(matchesPattern('a.b.home.example.com', '*.home.example.com')).toBe(true);
    expect(matchesPattern('home.example.com', '*.home.example.com')).toBe(false);
    expect(matchesPattern('Printer.Example.com.', 'printer.example.com')).toBe(true);
    expect(matchesPattern('printer.example.com', 'scanner.example.com')).toBe(false);
  });
});

describe('splitPattern', () => {
  it('uses the provider zone when it knows one', () => {
    expect(splitPattern('*.home.example.com', ['example.com'])).toEqual({ sub: '*.home', zone: '.example.com' });
  });
  it('falls back to the last two labels', () => {
    expect(splitPattern('grafana.home.example.com')).toEqual({ sub: 'grafana.home', zone: '.example.com' });
    expect(splitPattern('example.com')).toEqual({ sub: 'example.com', zone: '' });
  });
});

describe('buildRules', () => {
  it('sorts exclusions by whether they carry a provider list', () => {
    const rules = buildRules(
      [ex({}), ex({ id: 'e2', pattern: '*.home.example.com', onlyTo: ['p1'] }), ex({ id: null, pattern: '*.lab.example.com', source: 'env' })],
      [ov({})], [pr({})],
    );
    expect(rules.map((r) => r.kind)).toEqual(['exclusion', 'routing', 'exclusion', 'override', 'preserved']);
    const env = rules[2];
    expect(env.readOnly).toBe(true);
    expect(env.source).toBe('env');
    expect(new Set(rules.map((r) => r.key)).size).toBe(rules.length);
  });
});

describe('sentences', () => {
  const [exact, wild, never, override, off, kept] = buildRules(
    [ex({}), ex({ id: 'e2', pattern: '*.home.example.com', onlyTo: ['p1'] }), ex({ id: 'e3', pattern: '*.int.example.com', excludeFrom: ['p2'] })],
    [ov({}), ov({ id: 'o2', hostname: 'x.example.com', enabled: false, proxied: null, ttl: null })], [pr({})],
  );
  it('says what an exclusion does', () => {
    expect(ruleSentence(exact, providers)).toContain('printer.example.com is never written');
    expect(doesText(exact, providers)).toBe('Never published');
  });
  it('names the providers in routing rules', () => {
    expect(ruleSentence(wild, providers)).toContain('Every name under home.example.com goes to dns29 and nowhere else');
    expect(doesText(wild, providers)).toBe('Only to dns29');
    expect(doesText(never, providers)).toBe('Never to Cloudflare');
  });
  it('lists what an override changes and says when it is off', () => {
    expect(doesText(override, providers)).toBe('Proxy off, TTL 60');
    expect(ruleSentence(override, providers)).toContain('written with proxy off and TTL 60');
    expect(ruleSentence(off, providers)).toContain('turned off');
    expect(doesText(off, providers)).toBe('No settings changed (off)');
  });
  it('explains preservation', () => {
    expect(ruleSentence(kept, providers)).toContain('never deleted by clean-up');
  });
});

describe('matching and examples', () => {
  const rules = buildRules([ex({ pattern: '*.home.example.com', onlyTo: ['p1'] })], [], [pr({ hostname: 'db.example.com' })]);
  const names = ['grafana.home.example.com', 'nas.home.example.com', 'db.example.com', 'vpn.example.com'];
  it('counts the names a rule matches', () => {
    expect(matchingNames(rules[0], names)).toHaveLength(2);
    expect(matchingNames(rules[1], names)).toEqual(['db.example.com']);
  });
  it('picks real example names, not for preserved names', () => {
    expect(exampleNames(rules, names)).toEqual(['grafana.home.example.com']);
  });
});

describe('ruleRoute', () => {
  const [only] = buildRules([ex({ pattern: '*.home.example.com', onlyTo: ['p1'] })], [], []);
  it('allows the listed provider and keeps the rest off', () => {
    const r = ruleRoute(only, providers, 28)!;
    expect(r.src).toBe('28 names');
    expect(r.branches.map((b) => [b.name, b.kind])).toEqual([['dns29', 'ok'], ['Cloudflare', 'no']]);
  });
  it('has none for preserved names', () => {
    expect(ruleRoute(buildRules([], [], [pr({})])[0], providers, 1)).toBeNull();
  });
});

describe('testableName', () => {
  it('accepts plain names only', () => {
    expect(testableName(' Grafana.Home.example.com. ')).toBe('grafana.home.example.com');
    expect(testableName('*.example.com')).toBeNull();
    expect(testableName('nodots')).toBeNull();
    expect(testableName('bad name.example.com')).toBeNull();
  });
});

describe('testSteps', () => {
  const base = (policy: Partial<HostnameExplanation['policy']>, extra: Partial<HostnameExplanation> = {}): HostnameExplanation => ({
    hostname: 'grafana.home.example.com', lastSyncAt: null, seen: false, decision: 'not_seen', reason: '', routing: { via: 'none' },
    origins: [], labels: {}, targets: [], otherRecords: [],
    policy: { excludedBy: null, onlyTo: null, excludedFrom: [], preservedBy: null, override: null, ...policy },
    cleanup: { enabled: true, gracePeriodMinutes: 1, removeForbidden: false }, tunnelRemoval: [], removedByRule: [], warnings: [], ...extra,
  });
  const zones = new Map<string, string | null>([['p1', 'example.com'], ['p2', 'example.com']]);
  const ep = (p: Provider) => ({ id: p.id, name: p.name, type: p.type, zone: 'example.com', enabled: p.enabled, public: false });

  it('stops at an exclusion', () => {
    const steps = testSteps({ name: 'jenkins.lab.example.com', explanation: base({ excludedBy: '*.lab.example.com' }), providers, zones, overrides: [] });
    expect(steps.map((s) => s.title)).toEqual(['Exclusions', 'Result']);
    expect(steps[0].body).toBe('*.lab.example.com matches.');
    expect(steps[1].body).toContain('Never written');
  });
  it('shows the routing rule that wins and where the name goes', () => {
    const steps = testSteps({
      name: 'grafana.home.example.com',
      explanation: base({ onlyTo: { patterns: ['*.home.example.com'], providers: [ep(local)] } }),
      providers, zones, overrides: [],
    });
    expect(steps[1]).toMatchObject({ title: 'Routing', body: '*.home.example.com wins. Only dns29 may hold it.' });
    expect(steps[2]).toMatchObject({ title: 'Result', body: 'Written to dns29. Everything else is skipped.', kind: 'ok' });
  });
  it('writes nowhere when the only allowed provider is disabled', () => {
    const off = [prov('p1', 'dns29', { enabled: false }), cloud];
    const steps = testSteps({
      name: 'grafana.home.example.com',
      explanation: base({ onlyTo: { patterns: ['*.home.example.com'], providers: [ep(local)] } }),
      providers: off, zones, overrides: [],
    });
    expect(steps[steps.length - 1].kind).toBe('bad');
  });
  it('keeps a name off a barred provider and falls to the zone match', () => {
    const steps = testSteps({
      name: 'ci.int.example.com',
      explanation: base({ excludedFrom: [{ pattern: '*.int.example.com', provider: ep(cloud) }] }),
      providers, zones, overrides: [],
    });
    expect(steps[1].body).toBe('*.int.example.com keeps it off Cloudflare.');
    expect(steps[2].body).toContain('dns29');
    expect(steps[2].body).not.toContain('Cloudflare');
  });
  it('reports a name no zone covers', () => {
    const steps = testSteps({ name: 'x.other.org', explanation: base({}), providers, zones, overrides: [] });
    expect(steps[steps.length - 1]).toMatchObject({ kind: 'bad' });
  });
  it('uses what the last sync did for a name it saw', () => {
    const seen = base({}, {
      seen: true, decision: 'published',
      targets: [{ provider: ep(local), fqdn: 'grafana.home.example.com', decision: 'publish', expected: null, outcome: 'unchanged', state: 'in_sync', record: null }],
    });
    const steps = testSteps({ name: 'grafana.home.example.com', explanation: seen, providers, zones, overrides: [] });
    expect(steps[steps.length - 1].body).toBe('Written to dns29, as the last sync saw it.');
  });
});
