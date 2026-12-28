/**
 * Settings: wording, grouping, validation and the cleanup preview, kept apart from the
 * screen so they can be tested. Everything here works from real setting values and real
 * hostnames; nothing is invented.
 */
import type { SettingValue } from '../api/settings';
import type { HostnameExplanation } from '../api/hostnames';
import type { ProviderFeatures } from '../api/providers';
import type { Kind } from './hostnameStatus';

export interface SettingsTab { id: string; label: string; note: string; categories: string[] }

export const TABS: SettingsTab[] = [
  { id: 'general', label: 'General', note: 'How TrafegoDNS finds names and how often it looks.', categories: ['general'] },
  { id: 'dns', label: 'New records', note: 'What a record looks like when no label or rule says otherwise.', categories: ['dns'] },
  { id: 'cleanup', label: 'Cleanup', note: 'What happens to a record after its router or container goes away.', categories: ['cleanup'] },
  { id: 'integrations', label: 'Traefik and Docker', note: 'Where TrafegoDNS reads routers and containers from.', categories: ['traefik', 'docker'] },
  { id: 'tunnels', label: 'Tunnels', note: 'Whether names go through a Cloudflare Tunnel by themselves.', categories: ['tunnels'] },
  { id: 'webhooks', label: 'Webhooks', note: 'How hard TrafegoDNS tries when a webhook does not answer.', categories: ['webhooks'] },
  { id: 'security', label: 'Security', note: 'Authentication and security.', categories: ['security'] },
];

const CATEGORY_NAMES: Record<string, string> = {
  general: 'General', dns: 'New records', cleanup: 'Cleanup', traefik: 'Traefik', docker: 'Docker',
  tunnels: 'Tunnels', webhooks: 'Webhooks', security: 'Security',
};

/** Tabs that have settings, plus a tab for any category this list does not know about. */
export function tabsFor(byCategory: Record<string, SettingValue[]>): SettingsTab[] {
  const known = new Set(TABS.flatMap((t) => t.categories));
  const extra = Object.keys(byCategory).filter((c) => !known.has(c))
    .map((c) => ({ id: c, label: CATEGORY_NAMES[c] ?? c, note: '', categories: [c] }));
  return [...TABS, ...extra].filter((t) => t.categories.some((c) => (byCategory[c]?.length ?? 0) > 0));
}

export function categoryName(category: string): string {
  return CATEGORY_NAMES[category] ?? category;
}

interface Copy { label: string; desc: string; unit?: string; options?: Record<string, string> }

const COPY: Record<string, Copy> = {
  operation_mode: { label: 'How names are found', desc: 'Traefik reads routers from the Traefik API. Direct reads dns labels from containers only.', options: { traefik: 'Traefik', direct: 'Direct' } },
  log_level: { label: 'Log detail', desc: 'How much TrafegoDNS writes to its log. Takes effect straight away.' },
  poll_interval: { label: 'Look for changes every', desc: 'How often TrafegoDNS asks Traefik and Docker for new or removed names.', unit: 'ms' },
  public_ip: { label: 'Public IPv4', desc: 'Used for A records. Leave it empty to detect it.' },
  public_ipv6: { label: 'Public IPv6', desc: 'Used for AAAA records. Leave it empty to detect it.' },
  ip_refresh_interval: { label: 'Check the public address every', desc: 'How often TrafegoDNS looks up your public address again. 0 turns the check off.', unit: 'ms' },
  dns_default_type: { label: 'Record type', desc: 'Used when nothing else says which type to write.' },
  dns_default_content: { label: 'Points at', desc: 'The default answer for new records, such as the target of a CNAME.' },
  dns_default_proxied: { label: 'Proxy through Cloudflare', desc: 'Hides your address behind Cloudflare. Only applies to Cloudflare.' },
  dns_default_ttl_override: { label: 'Use one lifetime for every provider', desc: 'Turn this on to use the record lifetime below instead of each provider’s own default.' },
  dns_default_ttl: { label: 'Record lifetime', desc: 'How long resolvers may cache an answer. Only used when the switch above is on, and kept inside each provider’s limits.', unit: 'seconds' },
  dns_default_manage: { label: 'Manage names that have no labels', desc: 'Write DNS for containers that carry no dns labels.' },
  dns_routing_mode: { label: 'How names pick a provider', desc: 'Match by zone and skip names with no match, match by zone and fall back to the default provider, or always use the default provider.', options: { auto: 'Match by zone, skip if none', 'auto-with-fallback': 'Match by zone, else the default provider', 'default-only': 'Always the default provider' } },
  dns_multi_provider_same_zone: { label: 'Write to every provider that has the zone', desc: 'When several providers hold the same zone, create the record in all of them.' },
  dns_cache_refresh_interval: { label: 'Re-read provider records every', desc: 'Lower values notice outside changes sooner but use more provider API calls.', unit: 'ms' },
  cleanup_orphaned: { label: 'Remove records when their router goes away', desc: 'Turn this off to keep every record until you remove it yourself.' },
  cleanup_grace_period: { label: 'Wait before removing', desc: 'Gives a container time to restart before its name disappears.', unit: 'minutes' },
  remove_forbidden_records: { label: 'Remove records a rule forbids', desc: 'When a provider rule forbids a provider for a name, remove the record TrafegoDNS wrote there after the wait. Off keeps the record live.' },
  remove_forbidden_max_per_sync: { label: 'Most such records removed per sync', desc: 'A safety cap. When more are due in one sync, none are removed and a warning is sent. 0 means the larger of 5 and 10% of managed records.', unit: 'records' },
  traefik_api_url: { label: 'Traefik API', desc: 'Where routers are read from.' },
  traefik_label_prefix: { label: 'Traefik label prefix', desc: 'The prefix on Traefik labels.' },
  docker_socket: { label: 'Docker socket', desc: 'Where container labels are read from.' },
  watch_docker_events: { label: 'Watch Docker events', desc: 'React to containers starting and stopping instead of waiting for the next check.' },
  dns_label_prefix: { label: 'DNS label prefix', desc: 'The prefix on DNS labels of containers.' },
  tunnel_mode: { label: 'Tunnel mode', desc: 'Off does nothing. All sends every name through the tunnel. Labelled only routes containers that have a dns.tunnel label.', options: { off: 'Off', all: 'All names', labeled: 'Labelled containers only' } },
  default_tunnel: { label: 'Default tunnel', desc: 'The name of the tunnel used for automatic routes. It must match an existing tunnel.' },
  default_tunnel_service: { label: 'Default service URL', desc: 'The backend a tunnel route points at by default, for example http://traefik:80.' },
  webhook_retry_attempts: { label: 'Tries after a failure', desc: 'How many times a failed webhook delivery is tried again.', unit: 'tries' },
  webhook_retry_delay: { label: 'Wait between tries', desc: 'The base delay between tries.', unit: 'ms' },
};

export interface SettingText { label: string; desc: string; unit?: string }

export function settingText(s: SettingValue): SettingText {
  const c = COPY[s.key];
  return { label: c?.label ?? s.label, desc: c?.desc ?? s.description, unit: c?.unit };
}

export function optionLabel(s: SettingValue, option: string): string {
  return COPY[s.key]?.options?.[option] ?? option;
}

/** The value as the server stores it: text. */
export function currentText(s: SettingValue): string {
  return String(s.value);
}

/** Only edits that differ from what is saved; putting a value back clears the change. */
export function pendingChanges(settings: SettingValue[], edits: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of settings) {
    const e = edits[s.key];
    if (e !== undefined && e !== currentText(s)) out[s.key] = e;
  }
  return out;
}

/** What the server accepts: one of the options, a whole number, true or false. Empty text is fine for text. */
export function problem(s: SettingValue, raw: string): string | null {
  if (s.type === 'number') {
    if (!/^\s*-?\d+\s*$/.test(raw)) return 'Enter a whole number.';
    if (parseInt(raw, 10) < 0) return 'Enter 0 or more.';
  }
  if (s.type === 'select' && s.options && !s.options.includes(raw)) return `Choose one of: ${s.options.join(', ')}.`;
  if (s.type === 'boolean' && !['true', 'false'].includes(raw)) return 'Choose on or off.';
  return null;
}

export function sourceText(s: SettingValue): string {
  if (s.source === 'database') return 'Saved here.';
  if (s.source === 'env') return s.envVar ? `From the environment variable ${s.envVar}. Saving here overrides it.` : 'From an environment variable. Saving here overrides it.';
  return 'Default.';
}

export function defaultText(s: SettingValue): string {
  if (s.type === 'boolean') return s.default ? 'on' : 'off';
  const d = String(s.default);
  return d === '' ? 'empty' : d;
}

/** "1 hour", "90 seconds" and so on, for milliseconds typed into a field. */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms === 0) return 'off or immediate';
  const units: Array<[string, number]> = [['hour', 3_600_000], ['minute', 60_000], ['second', 1000]];
  for (const [name, size] of units) {
    if (ms >= size && ms % size === 0) {
      const n = ms / size;
      return `${n} ${name}${n === 1 ? '' : 's'}`;
    }
  }
  return `${ms} milliseconds`;
}

export interface TtlAdjustment { name: string; used: number; why: 'min' | 'max'; limit: number }

/** Providers that cannot use this lifetime and will clamp it. Only when the override is on. */
export function ttlAdjustments(
  ttl: number, overrideOn: boolean,
  providers: Array<{ name: string; features?: Pick<ProviderFeatures, 'ttlMin' | 'ttlMax'> }>,
): TtlAdjustment[] {
  if (!overrideOn || !Number.isFinite(ttl)) return [];
  const out: TtlAdjustment[] = [];
  for (const p of providers) {
    if (!p.features) continue;
    if (ttl < p.features.ttlMin) out.push({ name: p.name, used: p.features.ttlMin, why: 'min', limit: p.features.ttlMin });
    else if (ttl > p.features.ttlMax) out.push({ name: p.name, used: p.features.ttlMax, why: 'max', limit: p.features.ttlMax });
  }
  return out;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export interface PreviewCase { sub: string; zone: string; kind: Kind; out: string }
export interface Preview { sentence: string; cases: PreviewCase[]; preserved: number; excluded: number; waiting: number }

function split(hostname: string): { sub: string; zone: string } {
  const i = hostname.indexOf('.');
  return i < 0 ? { sub: hostname, zone: '' } : { sub: hostname.slice(0, i), zone: hostname.slice(i) };
}

function plain(c: PreviewCase & { at: number }): PreviewCase {
  return { sub: c.sub, zone: c.zone, kind: c.kind, out: c.out };
}

function when(ms: number, verb: string, noun: string): string {
  if (ms <= 0) return `${noun} due now`;
  return `${verb} in ${plural(Math.ceil(ms / 60_000), 'minute')}`;
}

/**
 * What the cleanup settings mean for the names TrafegoDNS knows now. Cases come from real
 * hostnames: names already waiting for removal, then a preserved one, then an excluded one.
 * graceMinutes null means the value being typed is not valid yet.
 */
export function cleanupPreview(
  input: { enabled: boolean; graceMinutes: number | null },
  names: HostnameExplanation[], now: number, limit = 4,
): Preview {
  const { enabled, graceMinutes } = input;
  const sentence = !enabled
    ? 'Records stay until you remove them yourself, even after their router goes away.'
    : graceMinutes === null
      ? 'Enter a whole number of minutes to see when records would be removed.'
      : `When a router or container goes away, its record stays for ${plural(graceMinutes, 'minute')}, then TrafegoDNS removes it. If it comes back sooner, nothing changes.`;

  const waiting: Array<PreviewCase & { at: number }> = [];
  const preserved: PreviewCase[] = [];
  const excluded: PreviewCase[] = [];
  for (const h of names) {
    const { sub, zone } = split(h.hostname);
    if (h.policy.excludedBy) { excluded.push({ sub, zone, kind: 'off', out: 'Not touched, excluded' }); continue; }
    if (h.policy.preservedBy) { preserved.push({ sub, zone, kind: 'ok', out: 'Kept, preserved' }); continue; }
    const orphans = h.targets.map((t) => t.record?.orphan).filter((o): o is NonNullable<typeof o> => !!o);
    if (orphans.length === 0) continue;
    const first = orphans.reduce((a, b) => (Date.parse(a.orphanedAt) <= Date.parse(b.orphanedAt) ? a : b));
    const release = first.action === 'release';
    if (!enabled) { waiting.push({ sub, zone, kind: 'off', out: 'Kept', at: Date.parse(first.orphanedAt) }); continue; }
    if (graceMinutes === null) continue;
    const at = Date.parse(first.orphanedAt) + graceMinutes * 60_000;
    waiting.push({ sub, zone, kind: 'att', out: release ? when(at - now, 'Released', 'Release') : when(at - now, 'Removed', 'Removal'), at });
  }
  waiting.sort((a, b) => a.at - b.at);
  const cases = [...waiting.slice(0, limit - 1).map(plain), ...preserved.slice(0, 1), ...excluded.slice(0, 1)];
  const extra = [...waiting.slice(limit - 1).map(plain), ...preserved.slice(1), ...excluded.slice(1)];
  while (cases.length < limit && extra.length) cases.push(extra.shift()!);
  return { sentence, cases, preserved: preserved.length, excluded: excluded.length, waiting: waiting.length };
}
