/**
 * Pure logic for the Records screen: which fields each record type has, form checks,
 * request bodies, zone conversion between providers, and the sentences the screen shows.
 */
import type {
  DNSRecord, DNSRecordType, DNSRecordFilters, ImportRecordsInput, MultiCreateDNSRecordInput, UpdateDNSRecordInput,
} from '../api/dns';
import { convertContent, convertHostname, getProviderZone, isHostnameContentType } from '../utils/zoneConversion';

export const RECORD_TYPES: Array<{ value: DNSRecordType; hint: string }> = [
  { value: 'A', hint: 'IPv4 address' },
  { value: 'AAAA', hint: 'IPv6 address' },
  { value: 'CNAME', hint: 'Alias to another name' },
  { value: 'MX', hint: 'Mail server' },
  { value: 'TXT', hint: 'Text' },
  { value: 'SRV', hint: 'Service location' },
  { value: 'CAA', hint: 'Certificate authority' },
  { value: 'NS', hint: 'Name server' },
];

export const SOURCES = ['traefik', 'direct', 'api', 'managed', 'discovered'] as const;

export type ExtraField = 'priority' | 'weight' | 'port' | 'flags' | 'tag';

/** The fields a type needs besides name, content and TTL. */
export function extraFields(type: DNSRecordType): ExtraField[] {
  switch (type) {
    case 'MX': return ['priority'];
    case 'SRV': return ['priority', 'weight', 'port'];
    case 'CAA': return ['flags', 'tag'];
    default: return [];
  }
}

export function canProxy(type: DNSRecordType): boolean {
  return type === 'A' || type === 'AAAA' || type === 'CNAME';
}

export function contentHint(type: DNSRecordType): string {
  switch (type) {
    case 'A': return '192.0.2.10';
    case 'AAAA': return '2001:db8::10';
    case 'CNAME': return 'target.example.com';
    case 'MX': return 'mail.example.com';
    case 'TXT': return 'v=spf1 include:example.com ~all';
    case 'SRV': return 'target.example.com';
    case 'CAA': return 'letsencrypt.org';
    case 'NS': return 'ns1.example.com';
  }
}

export interface ProviderInfo {
  id: string;
  name: string;
  type?: string;
  enabled?: boolean;
  settings?: Record<string, unknown>;
  features?: { proxied: boolean; ttlMin: number; ttlMax: number; ttlDefault: number; supportedTypes: string[] };
}

export function providerZone(p: ProviderInfo | undefined | null): string | null {
  return getProviderZone(p?.settings);
}

const TYPE_MONO: Record<string, string> = {
  cloudflare: 'CF', digitalocean: 'DO', route53: 'R53', technitium: 'TN', pihole: 'PH', adguard: 'AG', rfc2136: 'RFC',
};

export function providerMono(p: ProviderInfo | undefined | null): string {
  if (!p) return '?';
  if (p.type && TYPE_MONO[p.type]) return TYPE_MONO[p.type] as string;
  return (p.name || '?').slice(0, 2).toUpperCase();
}

// ---------------------------------------------------------------- TTL

/** "Auto", "30 seconds", "5 minutes", "1 hour", "2 days". */
export function ttlLabel(seconds: number): string {
  if (seconds === 1) return 'Auto';
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (seconds < 60) return unit(seconds, 'second');
  if (seconds < 3600) return unit(Math.floor(seconds / 60), 'minute');
  if (seconds < 86400) return unit(Math.floor(seconds / 3600), 'hour');
  return unit(Math.floor(seconds / 86400), 'day');
}

/** Short form for table cells: "Auto", "5m", "1h". */
export function ttlShort(seconds: number): string {
  if (seconds === 1) return 'Auto';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

/** The TTL a new record starts with on a provider: the global override if on, else the provider default. */
export function defaultTtl(p: ProviderInfo | undefined, globalOverride: boolean, globalTtl: number): number {
  if (!p?.features) return 300;
  const { ttlMin, ttlMax, ttlDefault } = p.features;
  return globalOverride ? Math.min(Math.max(globalTtl, ttlMin), ttlMax) : ttlDefault;
}

// ---------------------------------------------------------------- Orphans and status

export interface Grace { minutes: number; text: string }

/** Time left before an orphaned record is deleted. null when it is not orphaned. */
export function graceRemaining(orphanedAt: string | undefined, graceMinutes: number, now: number): Grace | null {
  if (!orphanedAt) return null;
  const left = Date.parse(orphanedAt) + graceMinutes * 60_000 - now;
  if (left <= 0) return { minutes: 0, text: 'Deleting soon' };
  const mins = Math.ceil(left / 60_000);
  if (mins < 60) return { minutes: mins, text: `${mins} min left` };
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return { minutes: mins, text: m ? `${h} h ${m} min left` : `${h} h left` };
}

export type Tone = 'ok' | 'att' | 'bad' | 'off';

export interface RecordState { tone: Tone; label: string; detail: string }

/** One status for a row: what is happening to this record and why. */
export function recordState(r: DNSRecord, graceMinutes: number, now: number): RecordState {
  if (r.forbiddenAt) {
    return { tone: 'bad', label: 'Being removed', detail: `A provider rule${r.forbiddenBy ? ` (${r.forbiddenBy})` : ''} does not allow this record here, so it will be removed.` };
  }
  if (r.status === 'orphaned') {
    const g = graceRemaining(r.orphanedAt, graceMinutes, now);
    return {
      tone: 'att',
      label: g ? `Orphaned, ${g.text.toLowerCase()}` : 'Orphaned',
      detail: r.managed
        ? 'Nothing asks for this name any more, so TrafegoDNS will delete it when the grace period ends.'
        : 'Nothing asks for this name any more. It is not managed by TrafegoDNS, so it will be left alone.',
    };
  }
  if (r.status === 'error') return { tone: 'bad', label: 'Error', detail: 'The last sync could not read or write this record.' };
  if (r.status === 'pending') return { tone: 'off', label: 'Pending', detail: 'Waiting for the next sync.' };
  return { tone: 'ok', label: 'Active', detail: 'Matches what the provider has.' };
}

export function ownershipText(r: DNSRecord): { label: string; detail: string } {
  if (!r.managed) {
    return {
      label: r.ownership === 'released' ? 'Released' : 'Unmanaged',
      detail: r.ownership === 'released'
        ? 'You released this record. TrafegoDNS will not change or delete it.'
        : 'TrafegoDNS found it at the provider but does not manage it, so it never changes or deletes it.',
    };
  }
  if (r.ownership === 'adopted') {
    return { label: 'Adopted', detail: 'It existed before TrafegoDNS. TrafegoDNS keeps it in sync and leaves it in place if its name stops being used.' };
  }
  // Clean-up only looks at records made for containers (source traefik); a record handed over by hand is never cleaned up
  if (r.source !== 'traefik') {
    return { label: 'Managed', detail: 'TrafegoDNS manages it. Clean-up never deletes it, because only records made for containers are cleaned up.' };
  }
  return { label: 'Managed', detail: 'TrafegoDNS created it for a container and keeps it in sync. It deletes the record when its name stops being used.' };
}

// ---------------------------------------------------------------- Listing

export type Scope = 'all' | 'managed' | 'unmanaged' | 'orphaned';

export interface ListState {
  scope: Scope;
  providerId: string; // 'all' or an id
  type: string;
  zone: string;
  source: string;
  search: string;
  sort: SortId;
  direction: 'asc' | 'desc';
  page: number;
  limit: number;
}

export const SORT_FIELDS = {
  hostname: 'name',
  type: 'type',
  content: 'content',
  ttl: 'ttl',
  source: 'source',
  lastSynced: 'last_synced_at',
  created: 'created_at',
  updated: 'updated_at',
} as const;

export type SortId = keyof typeof SORT_FIELDS;

export function toFilters(s: ListState): DNSRecordFilters {
  const f: DNSRecordFilters = {
    page: s.page,
    limit: s.limit,
    orderBy: SORT_FIELDS[s.sort],
    direction: s.direction,
  };
  const search = s.search.trim();
  if (search) f.search = search;
  if (s.scope === 'managed') f.managed = true;
  if (s.scope === 'unmanaged') f.managed = false;
  if (s.scope === 'orphaned') f.status = 'orphaned';
  if (s.providerId !== 'all') f.providerId = s.providerId;
  if (s.type !== 'all') f.type = s.type as DNSRecordType;
  if (s.zone !== 'all') f.zone = s.zone;
  if (s.source !== 'all') f.source = s.source;
  return f;
}

/** Filters other than the scope tab and search, counted for the "Clear filters" link. */
export function activeFilterCount(s: Pick<ListState, 'providerId' | 'type' | 'zone' | 'source'>): number {
  return [s.providerId, s.type, s.zone, s.source].filter((v) => v !== 'all').length;
}

/** The zones providers are set up for, sorted and without repeats. */
export function zonesOf(providers: ProviderInfo[]): string[] {
  const out = new Set<string>();
  for (const p of providers) {
    const z = providerZone(p);
    if (z) out.add(z);
    const s = p.settings ?? {};
    for (const k of ['zone', 'domain', 'zoneName']) {
      const v = s[k];
      if (typeof v === 'string' && v) out.add(v);
    }
  }
  return [...out].sort();
}

export interface Column { id: string; label: string; sort?: SortId }

export const COLUMNS: Column[] = [
  { id: 'hostname', label: 'Hostname', sort: 'hostname' },
  { id: 'type', label: 'Type', sort: 'type' },
  { id: 'content', label: 'Content', sort: 'content' },
  { id: 'ttl', label: 'TTL', sort: 'ttl' },
  { id: 'proxied', label: 'Proxied' },
  { id: 'status', label: 'Status' },
  { id: 'provider', label: 'Provider' },
  { id: 'managed', label: 'Ownership' },
  { id: 'source', label: 'Source', sort: 'source' },
  { id: 'lastSynced', label: 'Last synced', sort: 'lastSynced' },
  { id: 'created', label: 'Created', sort: 'created' },
  { id: 'updated', label: 'Updated', sort: 'updated' },
];

/** Columns shown until a person chooses otherwise. Hostname is always shown. */
export const DEFAULT_VISIBLE = ['hostname', 'type', 'content', 'ttl', 'status', 'provider'];

/** Which columns are on, given the saved preference (same preference the current UI saves). */
export function visibleColumns(saved: Array<{ id: string; visible: boolean }> | undefined): string[] {
  const known = new Set(COLUMNS.map((c) => c.id));
  if (!saved || saved.length === 0) return DEFAULT_VISIBLE;
  const on = new Set(saved.filter((c) => c.visible && known.has(c.id)).map((c) => c.id));
  on.add('hostname');
  return COLUMNS.filter((c) => on.has(c.id)).map((c) => c.id);
}

/** "Showing 21 to 40 of 63". */
export function rangeText(page: number, limit: number, total: number, shown: number): string {
  if (total === 0 || shown === 0) return 'No records';
  const from = (page - 1) * limit + 1;
  return `Showing ${from} to ${from + shown - 1} of ${total}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** What the list is filtered to, in words, for the empty state. */
export function emptyText(s: ListState, providerNames: Record<string, string>): string {
  const bits: string[] = [];
  if (s.scope === 'orphaned') bits.push('orphaned');
  if (s.scope === 'managed') bits.push('managed');
  if (s.scope === 'unmanaged') bits.push('unmanaged');
  if (s.type !== 'all') bits.push(s.type);
  const base = `No ${bits.join(' ')} records`.replace('No  ', 'No ');
  const where: string[] = [];
  if (s.providerId !== 'all') where.push(`on ${providerNames[s.providerId] ?? 'that provider'}`);
  if (s.zone !== 'all') where.push(`in ${s.zone}`);
  if (s.source !== 'all') where.push(`from ${s.source}`);
  if (s.search.trim()) where.push(`matching “${s.search.trim()}”`);
  return `${base}${where.length ? ` ${where.join(' ')}` : ''}.`;
}

// ---------------------------------------------------------------- Record form

export interface RecordForm {
  hostname: string;
  type: DNSRecordType;
  content: string;
  ttl: string;
  proxied: boolean;
  priority: string;
  weight: string;
  port: string;
  flags: string;
  tag: string;
  comment: string;
  preserved: boolean;
}

export const EMPTY_FORM: RecordForm = {
  hostname: '', type: 'A', content: '', ttl: '', proxied: false,
  priority: '', weight: '', port: '', flags: '', tag: '', comment: '', preserved: false,
};

export function formFromRecord(r: DNSRecord): RecordForm {
  return {
    hostname: r.hostname, type: r.type, content: r.content, ttl: String(r.ttl), proxied: r.proxied ?? false,
    priority: r.priority === undefined ? '' : String(r.priority),
    weight: r.weight === undefined ? '' : String(r.weight),
    port: r.port === undefined ? '' : String(r.port),
    flags: r.flags === undefined ? '' : String(r.flags),
    tag: r.tag ?? '', comment: r.comment ?? '', preserved: false,
  };
}

const FIELD_LABEL: Record<ExtraField, string> = {
  priority: 'Priority', weight: 'Weight', port: 'Port', flags: 'Flags', tag: 'Tag',
};
export const fieldLabel = (f: ExtraField): string => FIELD_LABEL[f];

function whole(v: string): number | null {
  if (!/^\d+$/.test(v.trim())) return null;
  return Number(v.trim());
}

/** Optional whole numbers: blank is fine, anything else must be a whole number >= min. */
function checkNumber(errors: Record<string, string>, key: string, label: string, v: string, min: number, required: boolean) {
  if (!v.trim()) {
    if (required) errors[key] = `Enter a ${label.toLowerCase()}.`;
    return;
  }
  const n = whole(v);
  if (n === null || n < min) errors[key] = `${label} must be a whole number, ${min} or more.`;
}

export interface TargetInput { providerId: string; ttl: string; proxied: boolean; hostname?: string; content?: string }

/** Everything wrong with a form, keyed by field. Empty means it can be sent. */
export function validateForm(
  form: RecordForm,
  opts: { mode: 'create' | 'edit'; targets?: TargetInput[]; providers?: ProviderInfo[] },
): Record<string, string> {
  const e: Record<string, string> = {};
  if (opts.mode === 'create' && !form.hostname.trim()) e.hostname = 'Enter the name this record is for, such as app.example.com.';
  if (!form.content.trim()) e.content = 'Enter what the record points to.';
  const strict = opts.mode === 'create';
  for (const f of extraFields(form.type)) {
    if (f === 'tag') {
      if (strict && !form.tag.trim()) e.tag = 'Enter a tag, such as issue.';
    } else {
      checkNumber(e, f, FIELD_LABEL[f], form[f], f === 'port' ? 1 : 0, strict && f !== 'flags');
    }
  }
  if (opts.mode === 'edit') {
    checkNumber(e, 'ttl', 'TTL', form.ttl, 1, true);
  }
  if (opts.mode === 'create') {
    const targets = opts.targets ?? [];
    if (targets.length === 0) e.providers = 'Choose at least one provider.';
    for (const t of targets) {
      const p = opts.providers?.find((x) => x.id === t.providerId);
      const key = `ttl:${t.providerId}`;
      const n = whole(t.ttl);
      if (n === null || n < 1) { e[key] = 'TTL must be a whole number of seconds.'; continue; }
      if (p?.features && (n < p.features.ttlMin || n > p.features.ttlMax)) {
        e[key] = `${p.name} accepts a TTL from ${p.features.ttlMin} to ${p.features.ttlMax} seconds.`;
      }
      if (p?.features && !p.features.supportedTypes.includes(form.type)) {
        e[`type:${t.providerId}`] = `${p.name} does not support ${form.type} records.`;
      }
    }
  }
  return e;
}

function optNum(v: string): number | undefined {
  const n = whole(v);
  return n === null ? undefined : n;
}

function extrasOf(form: RecordForm) {
  const out: { priority?: number; weight?: number; port?: number; flags?: number; tag?: string } = {};
  for (const f of extraFields(form.type)) {
    if (f === 'tag') { if (form.tag.trim()) out.tag = form.tag.trim(); }
    else { const n = optNum(form[f]); if (n !== undefined) out[f] = n; }
  }
  return out;
}

/** The create request: one record fanned out to the chosen providers. */
export function buildCreate(form: RecordForm, targets: TargetInput[]): MultiCreateDNSRecordInput {
  const extras = extrasOf(form);
  const comment = form.comment.trim() || undefined;
  return {
    baseHostname: form.hostname.trim(),
    type: form.type,
    content: form.content.trim(),
    preserved: form.preserved || undefined,
    providers: targets.map((t) => ({
      providerId: t.providerId,
      ttl: optNum(t.ttl),
      proxied: canProxy(form.type) && t.proxied ? true : undefined,
      hostname: t.hostname && t.hostname !== form.hostname.trim() ? t.hostname : undefined,
      content: t.content && t.content !== form.content.trim() ? t.content : undefined,
      comment,
      ...extras,
    })),
  };
}

/** The edit request: only what changed. Empty when nothing did. */
export function buildUpdate(orig: DNSRecord, form: RecordForm): UpdateDNSRecordInput {
  const u: UpdateDNSRecordInput = {};
  if (form.content.trim() !== orig.content) u.content = form.content.trim();
  const ttl = optNum(form.ttl);
  if (ttl !== undefined && ttl !== orig.ttl) u.ttl = ttl;
  if (canProxy(orig.type) && form.proxied !== (orig.proxied ?? false)) u.proxied = form.proxied;
  const ex = extrasOf({ ...form, type: orig.type });
  for (const f of ['priority', 'weight', 'port', 'flags'] as const) {
    if (ex[f] !== undefined && ex[f] !== orig[f]) u[f] = ex[f];
  }
  if (ex.tag !== undefined && ex.tag !== orig.tag) u.tag = ex.tag;
  if (form.comment.trim() !== (orig.comment ?? '') && form.comment.trim()) u.comment = form.comment.trim();
  return u;
}

// ---------------------------------------------------------------- Zones across providers

/** The zone a name belongs to, among the providers' zones. */
export function zoneFor(name: string, providers: ProviderInfo[]): string | null {
  const lower = name.trim().toLowerCase();
  if (!lower) return null;
  for (const p of providers) {
    const z = providerZone(p);
    if (z && (lower === z.toLowerCase() || lower.endsWith(`.${z.toLowerCase()}`))) return z;
  }
  return null;
}

export interface Resolved { hostname: string; content: string; hostnameConverted: boolean; contentConverted: boolean }

/** What a provider in another zone would receive: name and (for CNAME, MX, SRV, NS) target moved into its zone. */
export function resolveForProvider(
  form: Pick<RecordForm, 'hostname' | 'content' | 'type'>,
  provider: ProviderInfo,
  providers: ProviderInfo[],
): Resolved {
  const hostname = form.hostname.trim();
  const content = form.content.trim();
  const pz = providerZone(provider);
  const baseZone = zoneFor(hostname, providers);
  let h = hostname;
  let c = content;
  if (pz && baseZone && pz.toLowerCase() !== baseZone.toLowerCase()) h = convertHostname(hostname, baseZone, pz);
  const contentZone = isHostnameContentType(form.type) ? zoneFor(content, providers) : null;
  if (pz && contentZone && pz.toLowerCase() !== contentZone.toLowerCase()) c = convertContent(form.type, content, contentZone, pz);
  return { hostname: h, content: c, hostnameConverted: h !== hostname, contentConverted: c !== content };
}

// ---------------------------------------------------------------- Results sentences

export function createdSentence(r: { total: number; created: number; failed: number; duplicates: number }): string {
  const parts = [`Created ${plural(r.created, 'record')} of ${r.total}`];
  if (r.duplicates) parts.push(`${r.duplicates} already existed`);
  if (r.failed) parts.push(`${r.failed} failed`);
  return `${parts.join(', ')}.`;
}

export function syncSentence(r: { total: number; updated: number; errors: number }): string {
  const base = r.updated === 0
    ? `Checked ${plural(r.total, 'record')}. All are already up to date.`
    : `Checked ${plural(r.total, 'record')} and updated ${r.updated}.`;
  return r.errors ? `${base} ${plural(r.errors, 'record')} could not be synced; check the activity log for details.` : base;
}

export function bulkDeleteSentence(r: { deleted: number; failed: number }): string {
  return r.failed ? `Deleted ${plural(r.deleted, 'record')}. ${r.failed} could not be deleted.` : `Deleted ${plural(r.deleted, 'record')}.`;
}

// ---------------------------------------------------------------- Import

export type ParsedImport = { ok: true; records: ImportRecordsInput['records'] } | { ok: false; error: string };

/** Accepts an exported file ({ records: [...] }) or a bare array. */
export function parseImportText(text: string): ParsedImport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: 'That is not valid JSON. Paste an exported file, or a list of records in square brackets.' };
  }
  const list = Array.isArray(parsed) ? parsed : (parsed as { records?: unknown } | null)?.records;
  if (!Array.isArray(list)) {
    return { ok: false, error: 'Expected a list of records, or an object with a “records” list.' };
  }
  if (list.length === 0) return { ok: false, error: 'The list is empty. Add at least one record.' };
  if (list.length > 500) return { ok: false, error: `Imports are limited to 500 records at a time; this has ${list.length}. Split it into smaller files.` };
  return { ok: true, records: list as ImportRecordsInput['records'] };
}

export function exportFileName(format: 'json' | 'csv', now: Date): string {
  return `dns-records-${now.toISOString().slice(0, 10)}.${format}`;
}

/** The list's filters without paging or sort: an export gives exactly what the view shows. */
export function exportFilters(s: ListState): Omit<DNSRecordFilters, 'page' | 'limit' | 'orderBy' | 'direction'> {
  const f: DNSRecordFilters = toFilters(s);
  delete f.page; delete f.limit; delete f.orderBy; delete f.direction;
  return f;
}

/** Exports follow every filter in the view; say so before a person downloads. */
export function exportScopeText(
  s: Pick<ListState, 'scope' | 'providerId' | 'type' | 'zone' | 'source' | 'search'>,
  providerNames: Record<string, string>,
): string {
  const bits: string[] = [];
  if (s.scope === 'managed') bits.push('managed');
  if (s.scope === 'unmanaged') bits.push('unmanaged');
  if (s.scope === 'orphaned') bits.push('orphaned');
  if (s.type !== 'all') bits.push(s.type);
  const what = `${bits.join(' ')} records`.trim();
  const where = s.providerId !== 'all' ? ` on ${providerNames[s.providerId] ?? 'the chosen provider'}` : ' on every provider';
  const more: string[] = [];
  if (s.zone !== 'all') more.push(`in ${s.zone}`);
  if (s.source !== 'all') more.push(`from ${SOURCE_WORDS[s.source] ?? s.source}`);
  if (s.search.trim()) more.push(`matching “${s.search.trim()}”`);
  return `Downloads ${what}${where}${more.length ? `, ${more.join(', ')}` : ''}.`;
}

const SOURCE_WORDS: Record<string, string> = {
  traefik: 'containers', direct: 'container labels', api: 'the app or API', managed: 'records handed to TrafegoDNS', discovered: 'the provider',
};

/** Extend-grace choices, in minutes. */
export const EXTEND_OPTIONS: Array<{ minutes: number; label: string }> = [
  { minutes: 15, label: '15 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 360, label: '6 hours' },
  { minutes: 1440, label: '24 hours' },
];

/** A wildcard name can't be preserved: it would protect every name in the zone. */
export function canPreserve(hostname: string): boolean {
  return !hostname.startsWith('*.');
}
