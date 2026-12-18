/**
 * Logic behind the search palette, free of React: parsing what was typed, matching it
 * against names, rules, records, providers and actions, and ordering the hits.
 */
import type { HostnameExplanation } from '../api/hostnames';
import type { DNSRecord } from '../api/dns';
import type { Provider } from '../api/providers';
import type { SearchableItem } from '../config/searchRegistry';
import { describeHostname, type Kind, type RouteBranch } from './hostnameStatus';
import {
  doesText, kindLabel, matchingNames, ruleRoute, ruleSentence, sourceLabel, splitPattern, type Rule,
} from './rulesModel';

export type HitKind = 'host' | 'rule' | 'record' | 'provider' | 'action';
export type Scope = 'all' | HitKind;

export const KIND_ORDER: HitKind[] = ['host', 'rule', 'record', 'provider', 'action'];
export const SCOPE_LABEL: Record<Scope, string> = {
  all: 'All', host: 'Hostnames', rule: 'Rules', record: 'Records', provider: 'Providers', action: 'Actions',
};
const TYPE_LABEL: Record<HitKind, string> = { host: 'Hostname', rule: 'Rule', record: 'Record', provider: 'Provider', action: 'Action' };

/** What opening a hit does. Routes are paths in the new UI; search becomes the query string. */
export type Go =
  | { type: 'route'; to: string; search?: Record<string, string> }
  | { type: 'sync' };

export interface Preview {
  sentence: string;
  facts: Array<[string, string]>;
  branches?: RouteBranch[];
  pill?: { kind: Kind; label: string };
  /** Label of the button that does what Enter does */
  primary: string;
}

export interface Hit {
  id: string;
  kind: HitKind;
  title: string;
  /** Faint part after the title, such as ".example.com" */
  zone: string;
  meta: string;
  typeLabel: string;
  go: Go;
  preview: Preview;
  /** Lower is better */
  score: number;
}

export interface Parsed { actionsOnly: boolean; text: string; words: string[] }

/** A leading ">" means actions only. */
export function parseQuery(raw: string): Parsed {
  const trimmed = raw.trimStart();
  const actionsOnly = trimmed.startsWith('>');
  const text = (actionsOnly ? trimmed.slice(1) : trimmed).trim();
  return { actionsOnly, text, words: text.toLowerCase().split(/\s+/).filter(Boolean) };
}

/** Lower is better; null when a word is missing. Title hits beat hits in the extra text. */
export function scoreText(title: string, extra: string, words: string[]): number | null {
  if (words.length === 0) return 5;
  const t = title.toLowerCase();
  const x = extra.toLowerCase();
  let score = 0;
  for (const w of words) {
    const i = t.indexOf(w);
    if (i === 0) score += 0;
    else if (i > 0 && /[.\-_*\s]/.test(t[i - 1])) score += 1;
    else if (i > 0) score += 2;
    else if (x.includes(w)) score += 4;
    else return null;
  }
  return score;
}

/** Split a title around the first match of the first word, to mark it. */
export function highlight(title: string, words: string[]): { before: string; hit: string; after: string } {
  const w = words[0];
  if (!w) return { before: '', hit: '', after: title };
  const i = title.toLowerCase().indexOf(w);
  if (i < 0) return { before: '', hit: '', after: title };
  return { before: title.slice(0, i), hit: title.slice(i, i + w.length), after: title.slice(i + w.length) };
}

/** Next scope that has hits, wrapping round; "All" is always a stop. */
export function cycleScope(current: Scope, counts: Record<Scope, number>, back = false): Scope {
  const stops = (['all', ...KIND_ORDER] as Scope[]).filter((s) => s === 'all' || counts[s] > 0);
  const i = stops.indexOf(current);
  const next = i < 0 ? 0 : (i + (back ? -1 : 1) + stops.length) % stops.length;
  return stops[next];
}

/* ---- Hits ---- */

export interface Role { admin: boolean; canWrite: boolean }

interface PageDef { id: string; label: string; to: string; blurb: string; admin?: boolean; words?: string[] }

export const PAGES: PageDef[] = [
  { id: 'hostnames', label: 'Hostnames', to: '/next', blurb: 'Every name TrafegoDNS saw, where it went and why.', words: ['names', 'dns'] },
  { id: 'records', label: 'Records', to: '/next/records', blurb: 'The records held at your providers.', words: ['dns', 'a record', 'cname'] },
  { id: 'rules', label: 'Rules', to: '/next/rules', blurb: 'Exclusions, routing, overrides and preserved names.', words: ['exclude', 'exclusions', 'routing', 'overrides', 'preserved'] },
  { id: 'providers', label: 'Providers', to: '/next/providers', blurb: 'The DNS services TrafegoDNS writes to.', words: ['cloudflare', 'dns server'] },
  { id: 'tunnels', label: 'Tunnels', to: '/next/tunnels', blurb: 'Cloudflare tunnels and their routes.', words: ['cloudflared'] },
  { id: 'webhooks', label: 'Webhooks', to: '/next/webhooks', blurb: 'Where TrafegoDNS sends notifications.', words: ['notify', 'alerts'] },
  { id: 'activity', label: 'Activity', to: '/next/activity', blurb: 'The audit log: who changed what, and when.', admin: true, words: ['audit', 'logs', 'history'] },
  { id: 'users', label: 'Users', to: '/next/users', blurb: 'People and API keys.', admin: true, words: ['accounts', 'api keys', 'permissions'] },
  { id: 'settings', label: 'Settings', to: '/next/settings', blurb: 'How TrafegoDNS discovers, writes and cleans up.', words: ['preferences', 'configuration'] },
  { id: 'profile', label: 'Your profile', to: '/next/profile', blurb: 'Your account, password and sessions.', words: ['password', 'account'] },
  { id: 'api', label: 'API reference', to: '/next/api-docs', blurb: 'Every endpoint, with examples.', words: ['docs', 'documentation', 'swagger'] },
];

interface ActionDef { id: string; title: string; blurb: string; go: Go; primary: string; write?: boolean; words: string[] }

const ACTIONS: ActionDef[] = [
  { id: 'sync', title: 'Sync now', blurb: 'Checks Traefik or Docker now, writes any changes to your providers and waits for the sync to finish.', go: { type: 'sync' }, primary: 'Run', write: true, words: ['refresh', 'poll', 'update'] },
  { id: 'add-exclusion', title: 'Add exclusion', blurb: 'Keep a name, or every name below a domain, off every provider.', go: { type: 'route', to: '/next/rules', search: { add: 'exclusion' } }, primary: 'Start', write: true, words: ['rule', 'exclude', 'ignore', 'never'] },
  { id: 'add-rule', title: 'Add rule', blurb: 'Choose which providers may hold a name, or which may never hold it.', go: { type: 'route', to: '/next/rules', search: { add: 'routing' } }, primary: 'Start', write: true, words: ['routing', 'rule', 'provider'] },
  { id: 'add-override', title: 'Add override', blurb: 'Change a record’s proxy, TTL, type or value. Where the name goes stays up to your rules.', go: { type: 'route', to: '/next/rules', search: { add: 'override' } }, primary: 'Start', write: true, words: ['ttl', 'proxy', 'rule'] },
  { id: 'add-preserved', title: 'Preserve a name', blurb: 'Stop clean-up deleting its record when its container goes away.', go: { type: 'route', to: '/next/rules', search: { add: 'preserved' } }, primary: 'Start', write: true, words: ['keep', 'protect', 'cleanup', 'rule'] },
];

export function pageHits(role: Role): Hit[] {
  return PAGES.filter((p) => !p.admin || role.admin).map((p) => ({
    id: `page:${p.id}`, kind: 'action', title: `Go to ${p.label}`, zone: '', meta: p.blurb, typeLabel: 'Go to',
    go: { type: 'route', to: p.to },
    preview: { sentence: p.blurb, facts: [], primary: 'Open' },
    score: 6,
  }));
}

export function actionHits(role: Role): Hit[] {
  const acts: Hit[] = ACTIONS.filter((a) => !a.write || role.canWrite).map((a) => ({
    id: `act:${a.id}`, kind: 'action', title: a.title, zone: '', meta: a.blurb.split('. ')[0].replace(/\.$/, ''), typeLabel: 'Action',
    go: a.go, preview: { sentence: a.blurb, facts: [], primary: a.primary }, score: 5,
  }));
  return [...acts, ...pageHits(role)];
}

/** Words that also match a page or action without being in its title. */
function extraWords(id: string): string {
  const p = PAGES.find((x) => `page:${x.id}` === id);
  if (p) return [p.label, ...(p.words ?? [])].join(' ');
  const a = ACTIONS.find((x) => `act:${x.id}` === id);
  return a ? a.words.join(' ') : '';
}

export function settingHits(items: SearchableItem[], role: Role): Hit[] {
  return items
    .filter((i) => i.category === 'settings' && (!i.adminOnly || role.admin))
    .map((i) => ({
      id: `setting:${i.id}`, kind: 'action' as const, title: i.label, zone: '', meta: i.description ?? 'A setting', typeLabel: 'Setting',
      go: { type: 'route' as const, to: '/next/settings' },
      preview: { sentence: i.description ?? 'A setting.', facts: [], primary: 'Open settings' },
      score: 7,
    }));
}

export interface Sources {
  hostnames: HostnameExplanation[];
  rules: Rule[];
  records: DNSRecord[];
  providers: Provider[];
  settings: SearchableItem[];
  role: Role;
  /** Zones providers serve, to split names for display */
  zones: string[];
}

const CAPS: Record<HitKind, number> = { host: 6, rule: 4, record: 4, provider: 3, action: 6 };
const MAX_SCOPED = 30;

function providerBlurb(p: Provider): string {
  return `${p.enabled ? 'On' : 'Off'}${p.isDefault ? ', the default' : ''}`;
}

/** Every hit for what was typed, best first within each kind. Counts are before any cap. */
export function search(raw: string, src: Sources): { counts: Record<Scope, number>; all: Record<HitKind, Hit[]> } {
  const q = parseQuery(raw);
  const out: Record<HitKind, Hit[]> = { host: [], rule: [], record: [], provider: [], action: [] };

  const keep = (kind: HitKind, hit: Hit, title: string, extra: string) => {
    const s = scoreText(title, extra, q.words);
    if (s === null) return;
    out[kind].push({ ...hit, score: hit.score + s });
  };

  // Actions and screens first: they are all there is before anything is typed, and all there is after ">"
  for (const a of actionHits(src.role)) keep('action', a, a.title, `${extraWords(a.id)} ${a.meta}`);
  if (q.words.length) for (const s of settingHits(src.settings, src.role)) keep('action', s, s.title, s.meta);

  if (!q.actionsOnly && q.words.length) {
    for (const h of src.hostnames) {
      if (scoreText(h.hostname, '', q.words) === null) continue;
      const v = describeHostname(h);
      keep('host', {
        id: `host:${h.hostname}`, kind: 'host', title: v.sub, zone: v.zone, meta: `${v.label} on ${v.provider}`, typeLabel: TYPE_LABEL.host,
        go: { type: 'route', to: '/next', search: { q: h.hostname } },
        preview: {
          sentence: v.headline,
          facts: [['Seen from', v.source], ['Published to', v.provider]],
          branches: v.route.branches,
          pill: { kind: v.kind, label: v.label },
          primary: 'Open hostname',
        },
        score: 0,
      }, h.hostname, '');
    }
    const names = src.hostnames.map((h) => h.hostname);
    for (const r of src.rules) {
      const split = splitPattern(r.pattern, src.zones);
      const count = matchingNames(r, names).length;
      const route = ruleRoute(r, src.providers, count);
      keep('rule', {
        id: `rule:${r.key}`, kind: 'rule', title: split.sub, zone: split.zone,
        meta: `${doesText(r, src.providers)}, ${count === 1 ? '1 name' : `${count} names`}`,
        typeLabel: r.kind === 'routing' ? 'Rule' : r.kind === 'exclusion' ? 'Exclusion' : r.kind === 'override' ? 'Override' : 'Preserved',
        go: { type: 'route', to: '/next/rules', search: { rule: r.pattern } },
        preview: {
          sentence: ruleSentence(r, src.providers),
          facts: [['Kind', kindLabel(r)], ['Matches now', count === 0 ? 'No current names' : count === 1 ? '1 name' : `${count} names`], ['Set in', sourceLabel(r)]],
          ...(route ? { branches: route.branches } : {}),
          primary: 'Open rule',
        },
        score: 0.5,
      }, r.pattern, r.note ?? '');
    }
    const pname = (id: string) => src.providers.find((p) => p.id === id)?.name ?? 'a removed provider';
    for (const rec of src.records) {
      keep('record', {
        id: `record:${rec.id}`, kind: 'record', title: rec.hostname, zone: '',
        meta: `${rec.type} ${rec.content.length > 36 ? `${rec.content.slice(0, 35)}…` : rec.content}`, typeLabel: rec.type,
        go: { type: 'route', to: '/next/records', search: { q: rec.hostname } },
        preview: {
          sentence: `A ${rec.type} record held at ${pname(rec.providerId)}${rec.managed ? ', managed by TrafegoDNS' : ', not managed by TrafegoDNS'}.`,
          facts: [['Value', rec.content], ['TTL', `${rec.ttl}`], ['Provider', pname(rec.providerId)], ...(rec.proxied !== undefined ? [['Proxied', rec.proxied ? 'Yes' : 'No'] as [string, string]] : [])],
          primary: 'Open record',
        },
        score: 1,
      }, rec.hostname, rec.content);
    }
    for (const p of src.providers) {
      keep('provider', {
        id: `provider:${p.id}`, kind: 'provider', title: p.name, zone: '', meta: `${p.type}, ${providerBlurb(p)}`, typeLabel: TYPE_LABEL.provider,
        go: { type: 'route', to: '/next/providers', search: { open: p.id } },
        preview: {
          sentence: `${p.name} is a ${p.type} provider. It is ${p.enabled ? 'on' : 'turned off'}${p.isDefault ? ' and is the default route' : ''}.`,
          facts: [['Type', p.type], ['Status', p.enabled ? 'On' : 'Off']],
          primary: 'Open provider',
        },
        score: 1.5,
      }, p.name, p.type);
    }
  }

  const sortBest = (a: Hit, b: Hit) => a.score - b.score || a.title.localeCompare(b.title);
  for (const k of KIND_ORDER) out[k].sort(sortBest);

  const counts = { all: 0, host: out.host.length, rule: out.rule.length, record: out.record.length, provider: out.provider.length, action: out.action.length } as Record<Scope, number>;
  counts.all = KIND_ORDER.reduce((n, k) => n + out[k].length, 0);
  return { counts, all: out };
}

/** The list to show for a scope: in "All" each kind is capped so one kind cannot crowd out the rest. */
export function listFor(all: Record<HitKind, Hit[]>, scope: Scope): Hit[] {
  if (scope === 'all') return KIND_ORDER.flatMap((k) => all[k].slice(0, CAPS[k]));
  return all[scope].slice(0, MAX_SCOPED);
}

export function describeCount(n: number): string {
  return n === 1 ? '1 result' : `${n} results`;
}
