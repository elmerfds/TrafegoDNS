/**
 * The Rules screen's logic, kept free of React so it can be tested: turning the three
 * lists the API keeps (exclusions, record overrides, preserved names) into one list of
 * rules, saying in plain words what each does, counting the names it matches, and
 * working out what happens to a name typed into "Test a hostname".
 */
import { format } from 'date-fns';
import type { ExcludedHostname } from '../api/excludedHostnames';
import type { HostnameOverride } from '../api/overrides';
import type { PreservedHostname } from '../api/preservedHostnames';
import type { Provider } from '../api/providers';
import type { HostnameExplanation } from '../api/hostnames';
import type { Kind, RouteBranch } from './hostnameStatus';

export type RuleKind = 'exclusion' | 'routing' | 'override' | 'preserved';

export interface Rule {
  /** Unique across all kinds, safe as a React key */
  key: string;
  kind: RuleKind;
  pattern: string;
  /** Set in the compose file (EXCLUDED_HOSTNAMES): cannot be changed here */
  readOnly: boolean;
  source: 'env' | 'app';
  createdAt: string | null;
  createdBy: string | null;
  /** Note on an exclusion, reason on an override or a preserved name */
  note: string | null;
  /** Overrides can be turned off */
  disabled: boolean;
  onlyTo: string[] | null;
  excludeFrom: string[] | null;
  exclusion?: ExcludedHostname;
  override?: HostnameOverride;
  preserved?: PreservedHostname;
}

export const SECTIONS: Array<{ kind: RuleKind; title: string; blurb: string }> = [
  { kind: 'exclusion', title: 'Exclusions', blurb: 'Checked first. Matching names are never written.' },
  { kind: 'routing', title: 'Routing', blurb: 'Decides which providers may hold a name.' },
  { kind: 'override', title: 'Record overrides', blurb: 'Changes the record itself, not where it goes.' },
  { kind: 'preserved', title: 'Preserved names', blurb: 'Never cleaned up when their container goes away.' },
];

export function listOf(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\.+$/, '');
}

/** The server's own matching rule: exact, or "*." for every name below (not the base itself). */
export function matchesPattern(name: string, pattern: string): boolean {
  const n = normalizeName(name);
  const p = normalizeName(pattern);
  if (!n || !p) return false;
  if (p.startsWith('*.')) {
    const suffix = p.slice(1);
    return n.endsWith(suffix) && n.length > suffix.length;
  }
  return p === n;
}

export function isWildcard(pattern: string): boolean {
  return pattern.trim().startsWith('*.');
}

/** "*.home.example.com" minus the wildcard: "home.example.com" */
export function baseOf(pattern: string): string {
  return isWildcard(pattern) ? pattern.trim().slice(2) : pattern.trim();
}

/** Split a pattern into the part you read first and the zone it sits in: "*.home" and ".example.com". */
export function splitPattern(pattern: string, zones: string[] = []): { sub: string; zone: string } {
  const p = normalizeName(pattern);
  const zone = zones
    .map((z) => z.toLowerCase())
    .filter((z) => z && z !== 'all' && p.endsWith(`.${z}`))
    .sort((a, b) => b.length - a.length)[0];
  if (zone) return { sub: p.slice(0, -(zone.length + 1)), zone: `.${zone}` };
  const labels = p.split('.');
  if (labels.length <= 2) return { sub: p, zone: '' };
  const keep = labels.length - 2;
  return { sub: labels.slice(0, keep).join('.'), zone: `.${labels.slice(keep).join('.')}` };
}

export function buildRules(
  excluded: ExcludedHostname[],
  overrides: HostnameOverride[],
  preserved: PreservedHostname[],
): Rule[] {
  const out: Rule[] = [];
  for (const e of excluded) {
    const scoped = !!(e.onlyTo || e.excludeFrom);
    out.push({
      key: e.id ? `ex:${e.id}` : `env:${e.pattern}`,
      kind: scoped ? 'routing' : 'exclusion',
      pattern: e.pattern,
      readOnly: e.source === 'env' || e.id === null,
      source: e.source === 'env' ? 'env' : 'app',
      createdAt: e.createdAt,
      createdBy: e.createdBy,
      note: e.note,
      disabled: false,
      onlyTo: e.onlyTo,
      excludeFrom: e.excludeFrom,
      exclusion: e,
    });
  }
  for (const o of overrides) {
    out.push({
      key: `ov:${o.id}`, kind: 'override', pattern: o.hostname, readOnly: false, source: 'app',
      createdAt: o.createdAt, createdBy: null, note: o.reason, disabled: !o.enabled,
      onlyTo: null, excludeFrom: null, override: o,
    });
  }
  for (const p of preserved) {
    out.push({
      key: `pr:${p.id}`, kind: 'preserved', pattern: p.hostname, readOnly: false, source: 'app',
      createdAt: p.createdAt, createdBy: null, note: p.reason, disabled: false,
      onlyTo: null, excludeFrom: null, preserved: p,
    });
  }
  return out;
}

export function filterRules(rules: Rule[], search: string, names: (ids: string[] | null) => string): Rule[] {
  const q = search.trim().toLowerCase();
  if (!q) return rules;
  return rules.filter((r) =>
    r.pattern.toLowerCase().includes(q)
    || (r.note ?? '').toLowerCase().includes(q)
    || (r.override?.content ?? '').toLowerCase().includes(q)
    || names(r.onlyTo ?? r.excludeFrom).toLowerCase().includes(q));
}

export function matchingNames(rule: Rule, hostnames: string[]): string[] {
  return hostnames.filter((h) => matchesPattern(h, rule.pattern));
}

export function providerLabel(id: string, providers: Provider[]): string {
  return providers.find((p) => p.id === id)?.name ?? 'a removed provider';
}

export function providerList(ids: string[] | null, providers: Provider[]): string {
  return listOf((ids ?? []).map((id) => providerLabel(id, providers)));
}

export const KIND_LABEL: Record<RuleKind, string> = {
  exclusion: 'Exclusion', routing: 'Routing', override: 'Record override', preserved: 'Preserved name',
};

export function kindLabel(rule: Rule): string {
  if (rule.kind === 'routing') return rule.onlyTo ? 'Routing, only to' : 'Routing, never to';
  return KIND_LABEL[rule.kind];
}

/** What an override changes, as a list of short phrases. */
export function overrideChanges(o: HostnameOverride, providers: Provider[]): string[] {
  const parts: string[] = [];
  if (o.proxied !== null) parts.push(o.proxied ? 'proxy on' : 'proxy off');
  if (o.ttl !== null) parts.push(`TTL ${o.ttl}`);
  if (o.recordType) parts.push(`type ${o.recordType}`);
  if (o.content) parts.push(`value ${o.content}`);
  if (o.providerId) parts.push(`at ${providerLabel(o.providerId, providers)}`);
  return parts;
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** The short "What it does" column. */
export function doesText(rule: Rule, providers: Provider[]): string {
  switch (rule.kind) {
    case 'exclusion': return 'Never published';
    case 'routing':
      return rule.onlyTo
        ? `Only to ${providerList(rule.onlyTo, providers) || 'nowhere'}`
        : `Never to ${providerList(rule.excludeFrom, providers)}`;
    case 'override': {
      const parts = rule.override ? overrideChanges(rule.override, providers) : [];
      const text = parts.length ? capitalize(parts.join(', ')) : 'No settings changed';
      return rule.disabled ? `${text} (off)` : text;
    }
    case 'preserved': return 'Kept when cleaning up';
  }
}

/** One plain sentence on what the rule does. */
export function ruleSentence(rule: Rule, providers: Provider[]): string {
  const wild = isWildcard(rule.pattern);
  const base = baseOf(rule.pattern);
  const subject = wild ? `Every name under ${base}` : rule.pattern;
  switch (rule.kind) {
    case 'exclusion':
      return wild
        ? `${subject} is left alone: never written, updated or deleted.`
        : `${subject} is never written to any provider, and records already there are left as they are.`;
    case 'routing': {
      if (rule.onlyTo) {
        const to = providerList(rule.onlyTo, providers);
        if (!to) return `${subject} is published nowhere.`;
        return wild
          ? `${subject} goes to ${to} and nowhere else. If ${rule.onlyTo.length > 1 ? 'none of them is' : `${to} is not`} available, these names are not published anywhere until one is back.`
          : `${rule.pattern} goes to ${to} and nowhere else. If ${rule.onlyTo.length > 1 ? 'none of them is' : 'it is not'} available, the name is not published anywhere until one is back.`;
      }
      const not = providerList(rule.excludeFrom, providers);
      return `${subject} may go anywhere except ${not}. Other routing works as usual.`;
    }
    case 'override': {
      const o = rule.override;
      const parts = o ? overrideChanges(o, providers) : [];
      const where = wild ? `Names under ${base} are` : `${rule.pattern} is`;
      const what = parts.length ? `written with ${listOf(parts)}` : 'written as usual, because this override sets nothing';
      const off = rule.disabled ? ' This override is turned off, so it changes nothing right now.' : '';
      return `${where} ${what}.${off} Where it goes is still up to your rules.`;
    }
    case 'preserved':
      return wild
        ? `Records for every name under ${base} are never deleted by clean-up, even after their container goes away.`
        : `The record for ${rule.pattern} is never deleted by clean-up, even after its container goes away.`;
  }
}

export function sourceLabel(rule: Rule): string {
  if (rule.source === 'env') return 'Compose file';
  if (!rule.createdAt) return 'Here';
  const d = new Date(rule.createdAt);
  return Number.isNaN(d.getTime()) ? 'Here' : `Here, ${format(d, 'MMM d')}`;
}

export interface RuleRoute {
  hub: string;
  hubSub: string;
  src: string;
  srcSub: string;
  trunk: Kind;
  branches: RouteBranch[];
}

const MAX_BRANCHES = 4;

/** The picture for a rule: which providers it lets a name reach. Preserved names do not route, so they have none. */
export function ruleRoute(rule: Rule, providers: Provider[], matchCount: number): RuleRoute | null {
  if (rule.kind === 'preserved') return null;
  const src = `${matchCount} ${matchCount === 1 ? 'name' : 'names'}`;
  const srcSub = splitPatternShort(rule.pattern);
  const all = [...providers].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  const branchFor = (p: Provider): RouteBranch => {
    if (rule.kind === 'exclusion') return { name: p.name, sub: 'Never written', kind: 'off' };
    if (rule.kind === 'routing') {
      const allowed = rule.onlyTo ? rule.onlyTo.includes(p.id) : !(rule.excludeFrom ?? []).includes(p.id);
      if (!allowed) return { name: p.name, sub: 'Kept off', kind: 'no' };
      if (!p.enabled) return { name: p.name, sub: 'Allowed, but disabled', kind: 'off' };
      return { name: p.name, sub: rule.onlyTo ? 'May hold it' : 'Allowed', kind: 'ok' };
    }
    // override
    if (rule.disabled) return { name: p.name, sub: 'Override is off', kind: 'off' };
    const only = rule.override?.providerId;
    if (only && only !== p.id) return { name: p.name, sub: 'Not used', kind: 'off' };
    if (!p.enabled) return { name: p.name, sub: 'Disabled', kind: 'off' };
    return { name: p.name, sub: 'Written with these settings', kind: 'ok' };
  };
  let branches = all.map(branchFor);
  if (branches.length > MAX_BRANCHES) {
    const extra = branches.length - (MAX_BRANCHES - 1);
    branches = [...branches.slice(0, MAX_BRANCHES - 1), { name: `${extra} more`, sub: 'providers', kind: 'off' }];
  }
  if (branches.length === 0) branches = [{ name: 'No providers', sub: 'add one first', kind: 'no' }];
  const hub = rule.kind === 'exclusion' ? 'Excluded' : rule.kind === 'routing' ? 'Rule' : 'Override';
  const trunk: Kind = rule.kind === 'exclusion' || rule.disabled ? 'off' : 'ok';
  return { hub, hubSub: rule.pattern, src, srcSub, trunk, branches };
}

function splitPatternShort(pattern: string): string {
  return pattern.length > 22 ? `${pattern.slice(0, 21)}…` : pattern;
}

/* ---- Test a hostname ---- */

export interface TestStep { title: string; body: string; kind: Kind }

export interface TestInput {
  name: string;
  explanation: HostnameExplanation;
  providers: Provider[];
  /** Zone each provider serves, when known (from the last sync); null or missing means unknown */
  zones: Map<string, string | null>;
  overrides: HostnameOverride[];
}

/** A name worth sending to /explain: a plain DNS name, no wildcard. */
export function testableName(raw: string): string | null {
  const n = normalizeName(raw);
  if (!n || n.length > 253 || n.startsWith('*')) return null;
  const ok = n.split('.').every((l) => /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?$/.test(l));
  return ok && n.includes('.') ? n : null;
}

function inZone(name: string, zone: string | null | undefined): boolean {
  if (!zone) return true;
  if (zone === 'all') return true;
  return name === zone || name.endsWith(`.${zone}`);
}

/**
 * Walk a name down the rules the way the server does: exclusions, then routing, then
 * overrides and preservation. The rule that wins comes from the server's own answer
 * (GET /hostnames/:name/explain); the last step, where the name would go, is worked out
 * here from provider zones and is an estimate: container labels and tunnels can change it.
 */
export function testSteps({ name, explanation: x, providers, zones, overrides }: TestInput): TestStep[] {
  const steps: TestStep[] = [];
  const pol = x.policy;
  const pname = (id: string) => providerLabel(id, providers);

  if (pol.excludedBy) {
    steps.push({ title: 'Exclusions', body: `${pol.excludedBy} matches.`, kind: 'off' });
    steps.push({ title: 'Result', body: 'Never written. Routing is not checked for excluded names.', kind: 'off' });
    return steps;
  }
  steps.push({ title: 'Exclusions', body: 'None match.', kind: 'off' });

  let allowed: Provider[] = providers;
  if (pol.onlyTo) {
    const ids = pol.onlyTo.providers.map((p) => p.id);
    const patterns = pol.onlyTo.patterns;
    const list = listOf(ids.map(pname));
    steps.push({
      title: 'Routing',
      body: ids.length === 0
        ? `${listOf(patterns)} wins. The rules allow no provider.`
        : `${listOf(patterns)} wins. Only ${list} may hold it.`,
      kind: 'ok',
    });
    allowed = providers.filter((p) => ids.includes(p.id));
  } else if (pol.excludedFrom.length) {
    const barred = pol.excludedFrom.map((e) => e.provider.id);
    const text = pol.excludedFrom.map((e) => `${e.pattern} keeps it off ${pname(e.provider.id)}`);
    steps.push({ title: 'Routing', body: `${listOf(text)}.`, kind: 'ok' });
    allowed = providers.filter((p) => !barred.includes(p.id));
  } else {
    steps.push({ title: 'Routing', body: 'No routing rule matches.', kind: 'off' });
  }

  const ov = pol.override ? overrides.find((o) => o.id === pol.override!.id) : undefined;
  if (pol.override) {
    const parts = ov ? overrideChanges(ov, providers) : [];
    steps.push({
      title: 'Override',
      body: `${pol.override.hostname} applies${parts.length ? `: ${listOf(parts)}` : ''}.`,
      kind: 'ok',
    });
  }
  if (pol.preservedBy) {
    steps.push({ title: 'Preserved', body: `${pol.preservedBy} matches, so its record is never cleaned up.`, kind: 'ok' });
  }

  const usable = allowed.filter((p) => p.enabled);
  let result: TestStep;
  const published = x.targets.filter((t) => t.decision === 'publish').map((t) => t.provider.name ?? pname(t.provider.id));
  if (x.seen && x.decision === 'tunnel' && x.tunnel) {
    result = { title: 'Result', body: `Reached through the ${x.tunnel.name} tunnel, as the last sync saw it.`, kind: 'ok' };
  } else if (x.seen && published.length) {
    result = { title: 'Result', body: `Written to ${listOf(published)}, as the last sync saw it.`, kind: 'ok' };
  } else if (x.seen && x.targets.length) {
    result = { title: 'Result', body: x.reason, kind: 'bad' };
  } else if (pol.onlyTo) {
    const there = usable.filter((p) => inZone(name, zones.get(p.id)));
    result = there.length
      ? { title: 'Result', body: `Written to ${listOf(there.map((p) => p.name))}. Everything else is skipped.`, kind: 'ok' }
      : { title: 'Result', body: `Written nowhere: ${allowed.length ? 'the allowed providers are disabled or do not serve this name’s zone' : 'no provider is allowed'}. Nothing is written until one is back.`, kind: 'bad' };
  } else {
    const byZone = usable.filter((p) => zones.get(p.id) && zones.get(p.id) !== 'all' && inZone(name, zones.get(p.id)));
    const fallback = usable.find((p) => p.isDefault && inZone(name, zones.get(p.id)));
    if (byZone.length) {
      result = { title: 'Result', body: `Written to ${listOf(byZone.map((p) => p.name))}, the provider${byZone.length > 1 ? 's' : ''} whose zone covers it.`, kind: 'ok' };
    } else if (fallback) {
      result = { title: 'Result', body: `Written to ${fallback.name}, the default route.`, kind: 'ok' };
    } else {
      result = { title: 'Result', body: 'No provider serves this name’s zone, so it would not be written.', kind: 'bad' };
    }
  }
  steps.push(result);
  return steps;
}

/** The zone each provider serves: what the last sync saw, else what the provider's own settings say. */
export function providerZones(hostnames: HostnameExplanation[], providers: Provider[]): Map<string, string | null> {
  const zones = new Map<string, string | null>();
  for (const p of providers) {
    const s = p.settings ?? {};
    const own = [s.zone, s.zoneName, s.zone_name, s.domain].find((v): v is string => typeof v === 'string' && v.length > 0);
    zones.set(p.id, own ? own.toLowerCase() : null);
  }
  for (const h of hostnames) {
    for (const ep of [...h.targets.map((t) => t.provider), ...h.otherRecords.map((r) => r.provider)]) {
      if (ep.zone) zones.set(ep.id, ep.zone.toLowerCase());
    }
  }
  return zones;
}

/** Example names for "Test a hostname": one real name from each of the first few rules that match something. */
export function exampleNames(rules: Rule[], hostnames: string[], max = 3): string[] {
  const out: string[] = [];
  for (const r of rules) {
    if (r.kind === 'preserved') continue;
    const hit = hostnames.find((h) => matchesPattern(h, r.pattern) && !out.includes(h));
    if (hit) out.push(hit);
    if (out.length >= max) break;
  }
  return out;
}
