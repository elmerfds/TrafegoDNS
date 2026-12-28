/** Pure helpers for the Activity screen: sentences, grouping by day, diffs and application log parsing. */
import { dayKey, isTodayAt as isToday, isYesterdayAt as isYesterday, longDay } from './dates';
import type { AuditLog } from '../api/health';
import type { SecurityLogEntry } from '../api/security';

export type Kind = 'ok' | 'att' | 'bad' | 'tun' | 'off';

export interface Entry {
  id: string;
  at: Date;
  say: string;
  meta: string;
  kind: Kind;
  /** Who did it, for the avatar and the aside. */
  actor: string;
  auto: boolean;
  from: string;
  what: string;
  note?: string;
  href?: string;
  open?: string;
  details: Record<string, unknown>;
  diff: DiffRow[];
  raw: unknown;
}

export interface DiffRow { field: string; before: string; after: string }

const NOUNS: Record<string, string> = {
  dnsrecord: 'record', dnsrecords: 'record', dns_record: 'record',
  provider: 'provider', tunnel: 'tunnel', tunnelingressrule: 'tunnel route',
  webhook: 'webhook', user: 'user', setting: 'setting', settings: 'setting',
  apikey: 'API key', excluded_hostname: 'exclusion', preserved_hostname: 'preserved name',
  hostnameoverride: 'hostname override', session: 'session',
};

const HREFS: Record<string, [string, string]> = {
  record: ['/next/records', 'Open records'], provider: ['/next/providers', 'Open providers'],
  tunnel: ['/next/tunnels', 'Open tunnels'], 'tunnel route': ['/next/tunnels', 'Open tunnels'],
  webhook: ['/next/webhooks', 'Open webhooks'], user: ['/next/users', 'Open users'],
  setting: ['/next/settings', 'Open settings'], 'API key': ['/next/profile', 'Open your profile'],
  exclusion: ['/next/rules', 'Open rules'], 'preserved name': ['/next/rules', 'Open rules'],
  'hostname override': ['/next/rules', 'Open rules'],
};

export function resourceNoun(type: string): string {
  const known = NOUNS[type.toLowerCase()];
  if (known) return known;
  return type.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase();
}

const VERBS: Record<string, string> = {
  create: 'created', update: 'changed', delete: 'deleted', bulk_delete: 'deleted several',
  multi_create: 'created several', orphan: 'marked as leaving', deploy: 'deployed',
  import: 'imported', export: 'exported', discover: 'discovered', skip: 'skipped',
  extend_grace: 'extended the grace period for', error: 'hit an error on',
};

const KINDS: Record<string, Kind> = {
  create: 'ok', multi_create: 'ok', update: 'ok', sync: 'ok', login: 'ok', logout: 'off', import: 'ok', export: 'ok',
  delete: 'off', bulk_delete: 'off', orphan: 'att', extend_grace: 'att', deploy: 'tun', error: 'bad', skip: 'off', discover: 'ok',
};

export function entityName(details: Record<string, unknown> | undefined): string {
  if (!details) return '';
  for (const k of ['name', 'hostname', 'username', 'email', 'baseHostname']) {
    const v = details[k];
    if (typeof v === 'string' && v) return v;
  }
  return '';
}

export function actorOf(log: Pick<AuditLog, 'userId' | 'apiKeyId' | 'user'>): { name: string; auto: boolean } {
  if (log.userId) return { name: log.user?.username || 'A user', auto: false };
  if (log.apiKeyId) return { name: 'An API key', auto: false };
  return { name: 'TrafegoDNS', auto: true };
}

function pretty(v: unknown): string {
  if (v === null || v === undefined || v === '') return 'None';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try { return JSON.stringify(v); } catch { return String(v); }
}

export function labelOf(key: string): string {
  const s = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.]/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Before/after rows when the entry recorded them; empty otherwise (most entries only record the facts). */
export function diffRows(details: Record<string, unknown>): DiffRow[] {
  const before = details['before'] ?? details['old'] ?? details['previous'];
  const after = details['after'] ?? details['new'] ?? details['updated'];
  if (isRec(before) && isRec(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    return keys.filter((k) => pretty(before[k]) !== pretty(after[k]))
      .map((k) => ({ field: labelOf(k), before: pretty(before[k]), after: pretty(after[k]) }));
  }
  const changes = details['changes'];
  if (isRec(changes)) {
    const rows: DiffRow[] = [];
    for (const [k, v] of Object.entries(changes)) {
      if (isRec(v) && ('from' in v || 'to' in v)) rows.push({ field: labelOf(k), before: pretty(v['from']), after: pretty(v['to']) });
      else if (isRec(v) && ('old' in v || 'new' in v)) rows.push({ field: labelOf(k), before: pretty(v['old']), after: pretty(v['new']) });
    }
    return rows;
  }
  return [];
}

/** Details worth listing as facts: everything that isn't a diff or an internal marker. */
export function factRows(details: Record<string, unknown>): Array<{ k: string; v: string }> {
  const skip = new Set(['before', 'after', 'old', 'new', 'previous', 'updated', 'changes', 'authMethod']);
  return Object.entries(details).filter(([k]) => !skip.has(k)).map(([k, v]) => ({ k: labelOf(k), v: pretty(v) }));
}

/** Shorten a user agent into "Firefox on macOS" where it is recognisable. */
export function shortAgent(ua: string | null | undefined): string {
  if (!ua) return '';
  if (ua.startsWith('TrafegoDNS/')) return '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || ua.slice(0, 60);
}

function fromOf(ip: string, ua: string | null | undefined): string {
  const agent = shortAgent(ua);
  const where = ip === 'system' ? '' : ip;
  return [where, agent].filter(Boolean).join(', ') || 'Scheduled work inside TrafegoDNS';
}

export function auditEntry(log: AuditLog): Entry {
  const { name: actor, auto } = actorOf(log);
  const details = log.details ?? {};
  const noun = resourceNoun(log.resourceType);
  const name = entityName(details);
  const target = name ? `${noun} ${name}` : `a ${noun}`;
  let say: string;
  switch (log.action) {
    case 'login': say = `${actor} signed in`; break;
    case 'logout': say = `${actor} signed out`; break;
    case 'sync': say = `${actor} ran a sync`; break;
    default: say = `${actor} ${VERBS[log.action] ?? log.action} ${target}`;
  }
  const link = HREFS[noun];
  return {
    id: log.id, at: new Date(log.createdAt), say, meta: log.resourceType ? labelOf(log.resourceType) : labelOf(log.action),
    kind: KINDS[log.action] ?? 'ok', actor, auto, from: fromOf(log.ipAddress, log.userAgent),
    what: `${labelOf(noun)}${name ? ` ${name}` : ''}${log.resourceId ? ` (${log.resourceId})` : ''}`,
    href: link?.[0], open: link?.[1], details, diff: diffRows(details), raw: log,
  };
}

const SECURITY: Record<string, string> = {
  login_success: 'signed in with a password', login_failure: 'failed to sign in', logout: 'signed out',
  session_created: 'started a session', session_revoked: 'had a session revoked',
  oidc_success: 'signed in with SSO', oidc_failure: 'failed to sign in with SSO',
  token_rejected: 'was refused: the token was rejected', password_change: 'changed their password',
};

export function securityEntry(log: SecurityLogEntry): Entry {
  const details = log.details ?? {};
  const named = log.user?.username || (typeof details['username'] === 'string' ? details['username'] : '') || (typeof details['email'] === 'string' ? details['email'] : '');
  const who = named || (log.userId ? 'A user' : 'Someone');
  const phrase = SECURITY[log.eventType] ?? log.eventType.replace(/_/g, ' ');
  const say = log.eventType === 'login_failure' && !named ? 'Someone failed to sign in' : `${who} ${phrase}`;
  const kind: Kind = log.success ? 'ok' : log.eventType === 'token_rejected' ? 'bad' : 'att';
  return {
    id: log.id, at: new Date(log.createdAt), say,
    meta: [log.authMethod === 'oidc' ? 'SSO' : log.authMethod ? labelOf(log.authMethod) : '', log.failureReason ?? ''].filter(Boolean).join(', ') || labelOf(log.eventType),
    kind, actor: who, auto: false, from: fromOf(log.ipAddress, log.userAgent),
    what: `${labelOf(log.eventType)}${log.sessionId ? ` (session ${log.sessionId})` : ''}`,
    note: log.failureReason ? `Reason: ${log.failureReason}.` : undefined,
    details, diff: [], raw: log,
  };
}

export interface DayGroup { key: string; label: string; sub: string; items: Entry[] }

/** Group entries (newest first) under Today, Yesterday or the date. */
export function groupByDay(entries: readonly Entry[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const e of entries) {
    const key = dayKey(e.at);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      g = { key, label: isToday(e.at) ? 'Today' : isYesterday(e.at) ? 'Yesterday' : longDay(e.at), sub: isToday(e.at) || isYesterday(e.at) ? longDay(e.at) : String(e.at.getFullYear()), items: [] };
      groups.push(g);
    }
    g.items.push(e);
  }
  return groups;
}

export function initialOf(name: string): string {
  return (name.replace(/^(An?|The) /i, '').charAt(0) || '?').toUpperCase();
}

/** What "Copy as JSON" puts on the clipboard. */
export function entryJson(e: Entry): string {
  return JSON.stringify(e.raw, null, 2);
}

// ---- Application log ----

export interface LogLine {
  at: Date | null;
  level: string;
  service?: string;
  message: string;
  context?: Record<string, unknown>;
  error?: { message?: string; type?: string; stack?: string };
  raw: string;
}

const STRUCTURAL = new Set(['time', 'level', 'msg', 'app', 'service', 'err', 'error', 'stack']);

export function levelName(n: number): string {
  if (n <= 10) return 'trace';
  if (n <= 20) return 'debug';
  if (n <= 30) return 'info';
  if (n <= 40) return 'warn';
  if (n <= 50) return 'error';
  return 'fatal';
}

export function parseLogLine(line: string): LogLine {
  try {
    const p = JSON.parse(line) as Record<string, unknown>;
    if (!isRec(p)) return { at: null, level: 'info', message: line, raw: line };
    const context: Record<string, unknown> = {};
    for (const k of Object.keys(p)) if (!STRUCTURAL.has(k)) context[k] = p[k];
    const err = isRec(p['err']) ? p['err'] : undefined;
    const t = p['time'] ? new Date(p['time'] as string | number) : null;
    return {
      at: t && !Number.isNaN(t.getTime()) ? t : null,
      level: typeof p['level'] === 'number' ? levelName(p['level']) : typeof p['level'] === 'string' ? p['level'] : 'info',
      service: typeof p['service'] === 'string' ? p['service'] : undefined,
      message: typeof p['msg'] === 'string' && p['msg'] ? p['msg'] : line,
      context: Object.keys(context).length ? context : undefined,
      error: err ? { message: err['message'] as string | undefined, type: err['type'] as string | undefined, stack: err['stack'] as string | undefined } : undefined,
      raw: line,
    };
  } catch {
    return { at: null, level: 'info', message: line, raw: line };
  }
}

export function levelKind(level: string): Kind {
  if (level === 'error' || level === 'fatal') return 'bad';
  if (level === 'warn') return 'att';
  if (level === 'info') return 'ok';
  return 'off';
}

export function filterLog(lines: readonly LogLine[], level: string, search: string): LogLine[] {
  const term = search.trim().toLowerCase();
  return lines.filter((l) => {
    if (level !== 'all' && l.level !== level) return false;
    if (!term) return true;
    if (l.message.toLowerCase().includes(term)) return true;
    if (l.service?.toLowerCase().includes(term)) return true;
    return l.context ? Object.values(l.context).some((v) => pretty(v).toLowerCase().includes(term)) : false;
  });
}
