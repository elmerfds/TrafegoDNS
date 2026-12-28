/**
 * Turns the API's explanation of a hostname into what the Hostnames screen shows:
 * a status, where it is published, and the route it takes. Pure, so it is easy to test.
 */
import type { ExplainedProvider, ExplainedTarget, HostnameExplanation } from '../api/hostnames';

export type Kind = 'ok' | 'att' | 'bad' | 'tun' | 'off';
export type Group = 'need' | 'ok' | 'off';

export interface RouteBranch {
  name: string;
  sub: string;
  /** no: the rules keep the name away from this provider */
  kind: Kind | 'no';
}

export interface HostnameView {
  hostname: string;
  sub: string;
  zone: string;
  source: string;
  kind: Kind;
  group: Group;
  label: string;
  /** One or two plain sentences on why the name is where it is. */
  headline: string;
  provider: string;
  mono: string;
  route: {
    src: string;
    srcSub: string;
    hub: string;
    hubSub: string;
    trunk: Kind;
    branches: RouteBranch[];
  };
  raw: HostnameExplanation;
}

const TYPE_MONO: Record<string, string> = {
  cloudflare: 'CF', digitalocean: 'DO', route53: 'R53', technitium: 'TN',
  pihole: 'PH', adguard: 'AG', rfc2136: 'RFC',
};

export function providerName(p: ExplainedProvider): string {
  return p.name || p.type || 'Provider';
}

export function providerMono(p: ExplainedProvider): string {
  const name = p.name ?? '';
  if (name && name.length <= 4) return name.toUpperCase();
  if (p.type && TYPE_MONO[p.type]) return TYPE_MONO[p.type];
  return (name || p.type || '?').slice(0, 2).toUpperCase();
}

/** "in 11 min", "in 2 h", "now" */
export function until(iso: string, now: number): string {
  const mins = Math.round((Date.parse(iso) - now) / 60000);
  if (mins <= 0) return 'now';
  if (mins < 60) return `in ${mins} min`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `in ${hours} h` : `in ${Math.round(hours / 24)} days`;
}

function splitZone(h: HostnameExplanation): { sub: string; zone: string } {
  const zones = [
    ...h.targets.map((t) => t.provider.zone),
    ...h.otherRecords.map((r) => r.provider.zone),
  ].filter((z): z is string => !!z && z !== 'all');
  const zone = zones
    .filter((z) => h.hostname === z || h.hostname.endsWith(`.${z}`))
    .sort((a, b) => b.length - a.length)[0];
  if (zone && h.hostname !== zone) return { sub: h.hostname.slice(0, -(zone.length + 1)), zone: `.${zone}` };
  if (zone) return { sub: h.hostname, zone: '' };
  const dot = h.hostname.indexOf('.');
  return dot > 0 ? { sub: h.hostname.slice(0, dot), zone: h.hostname.slice(dot) } : { sub: h.hostname, zone: '' };
}

function sourceOf(h: HostnameExplanation): { line: string; src: string; srcSub: string } {
  const traefik = h.origins.find((o) => o.kind === 'traefik');
  if (traefik) return { line: `Traefik router ${traefik.router ?? ''}`.trim(), src: 'Traefik', srcSub: traefik.router ?? 'router' };
  if (h.origins.some((o) => o.kind === 'container')) return { line: 'Container labels', src: 'Labels', srcSub: 'container' };
  if (h.otherRecords.some((r) => r.source === 'api') || h.targets.some((t) => t.record?.source === 'api')) {
    return { line: 'Added by hand', src: 'By hand', srcSub: 'API or web UI' };
  }
  if (!h.seen) return { line: 'Not in the last sync', src: 'Gone', srcSub: 'not in the last sync' };
  return { line: 'Seen in the last sync', src: 'Sync', srcSub: '' };
}

function branchOf(t: ExplainedTarget): RouteBranch {
  const name = providerName(t.provider);
  if (!t.provider.enabled) return { name, sub: 'Disabled', kind: 'off' };
  switch (t.decision) {
    case 'not_allowed': return { name, sub: 'Kept off by a rule', kind: 'no' };
    case 'excluded': return { name, sub: 'Excluded', kind: 'off' };
    case 'hands_off': return { name, sub: 'Hands off', kind: 'off' };
    case 'self_reference': return { name, sub: 'Skipped, points at itself', kind: 'off' };
    default: break;
  }
  if (t.outcome === 'failed' || t.error) return { name, sub: 'Write failed', kind: 'bad' };
  if (t.state === 'drift') return { name, sub: 'Changed by hand', kind: 'att' };
  if (t.state === 'missing') return { name, sub: t.outcome === 'pending' ? 'Writing' : 'Not written yet', kind: 'att' };
  const proxied = t.expected?.proxied ? ', proxied' : '';
  return { name, sub: `Written${proxied}`, kind: 'ok' };
}

function hubOf(h: HostnameExplanation): { hub: string; hubSub: string } {
  if (h.policy.excludedBy) return { hub: 'Excluded', hubSub: h.policy.excludedBy };
  if (h.tunnel) return { hub: 'Tunnel', hubSub: h.tunnel.name };
  if (h.policy.onlyTo) return { hub: 'Rule', hubSub: h.policy.onlyTo.patterns[0] ?? 'only to' };
  if (h.policy.excludedFrom.length) return { hub: 'Rule', hubSub: h.policy.excludedFrom[0].pattern };
  if (h.policy.preservedBy) return { hub: 'Preserved', hubSub: 'never cleaned up' };
  if (h.policy.override) return { hub: 'Override', hubSub: h.policy.override.hostname };
  return { hub: 'No rule', hubSub: 'default route' };
}

function statusOf(h: HostnameExplanation, now: number): { kind: Kind; label: string } {
  // A record at a provider a rule now forbids sits on its not_allowed target, not in otherRecords
  const candidates = [
    ...h.targets.flatMap((t) => (t.record ? [{ ...t.record, provider: t.provider }] : [])),
    ...h.otherRecords,
  ];
  const pending = candidates.find((r) => r.orphan?.actAt || (r.removal && !r.removal.keptBecause));
  const removal = (): { kind: Kind; label: string } | null => {
    if (!pending) return null;
    if (pending.orphan?.actAt) {
      const verb = pending.orphan.action === 'release' ? 'Handing back' : 'Removing';
      return { kind: 'att', label: `${verb} ${until(pending.orphan.actAt, now)}` };
    }
    if (pending.removal) return { kind: 'att', label: `Leaving ${providerName(pending.provider)} ${until(pending.removal.removeAt, now)}` };
    return null;
  };

  switch (h.decision) {
    case 'excluded': return { kind: 'off', label: 'Excluded' };
    case 'skip_label': return { kind: 'off', label: 'Skipped by label' };
    case 'not_managed': return { kind: 'off', label: 'Not managed' };
    case 'skipped': return { kind: 'off', label: 'Skipped' };
    case 'hands_off': return { kind: 'off', label: 'Hands off' };
    case 'no_provider': return { kind: 'bad', label: 'No provider for this zone' };
    case 'no_allowed_provider': return { kind: 'bad', label: 'No provider allowed' };
    case 'tunnel_failed': return { kind: 'bad', label: 'Tunnel route failed' };
    case 'error': return { kind: 'bad', label: 'Write failed' };
    case 'not_seen': {
      const r = removal();
      if (r) return r;
      if (h.policy.preservedBy) return { kind: 'ok', label: 'Preserved' };
      if (h.otherRecords.some((rec) => rec.source === 'api')) return { kind: 'ok', label: 'Added by hand' };
      return { kind: 'off', label: 'Not in the last sync' };
    }
    default: break;
  }

  const published = h.targets.filter((t) => t.decision === 'publish');
  const failed = published.find((t) => t.outcome === 'failed' || t.error);
  if (failed) return { kind: 'bad', label: `Write failed at ${providerName(failed.provider)}` };
  const drift = published.find((t) => t.state === 'drift');
  if (drift) return { kind: 'att', label: `Changed at ${providerName(drift.provider)}` };
  const missing = published.find((t) => t.state === 'missing' && t.outcome !== 'pending');
  if (missing) return { kind: 'att', label: `Missing at ${providerName(missing.provider)}` };
  const r = removal();
  if (r) return r;
  if (h.decision === 'tunnel') return { kind: 'tun', label: `Through tunnel ${h.tunnel?.name ?? ''}`.trim() };
  return { kind: 'ok', label: 'In sync' };
}

function listOf(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const DIFF_WORDS: Record<string, string> = { type: 'type', content: 'value', ttl: 'TTL', proxied: 'proxy setting' };

function headlineOf(h: HostnameExplanation, kind: Kind): string {
  const pub = h.targets.filter((t) => t.decision === 'publish');
  const kept = h.targets.filter((t) => t.decision === 'not_allowed').map((t) => providerName(t.provider));
  const keptLine = kept.length ? ` A rule keeps it off ${listOf(kept)}.` : '';
  const drift = pub.find((t) => t.state === 'drift');
  if (drift) {
    const what = (drift.differences ?? []).map((d) => DIFF_WORDS[d] ?? d);
    return `The record at ${providerName(drift.provider)} no longer matches what TrafegoDNS wants${what.length ? `: the ${listOf(what)} differ${what.length === 1 ? 's' : ''}` : ''}.`;
  }
  if (h.decision === 'tunnel' && h.tunnel) {
    return `Reached through the ${h.tunnel.name} tunnel, so no port needs to be open. The tunnel sends it to ${h.tunnel.service}.`;
  }
  if (h.decision === 'published' && pub.length && kind !== 'bad') {
    const proxied = pub.some((t) => t.expected?.proxied) ? ', proxied' : '';
    return `Published to ${listOf(pub.map((t) => providerName(t.provider)))}${proxied}.${keptLine}`;
  }
  return h.reason;
}

export function describeHostname(h: HostnameExplanation, now: number = Date.now()): HostnameView {
  const { sub, zone } = splitZone(h);
  const source = sourceOf(h);
  const status = statusOf(h, now);
  const publishedTo = h.targets.filter((t) => t.decision === 'publish').map((t) => t.provider);
  const onFile = h.otherRecords.map((r) => r.provider);
  const shown = publishedTo.length ? publishedTo : onFile;
  const provider = shown.length === 0
    ? 'Nowhere'
    : shown.length === 1 ? providerName(shown[0]) : `${providerName(shown[0])} +${shown.length - 1}`;
  const mono = shown.length ? providerMono(shown[0]) : '–';

  const branches = h.targets.map(branchOf);
  if (h.tunnel) branches.push({ name: 'Tunnel', sub: h.tunnel.name, kind: h.decision === 'tunnel_failed' ? 'bad' : 'tun' });
  for (const r of h.otherRecords) {
    if (branches.some((b) => b.name === providerName(r.provider))) continue;
    branches.push({ name: providerName(r.provider), sub: r.orphan ? 'Left over, cleanup pending' : 'Record on file', kind: r.orphan ? 'att' : 'off' });
  }

  if (branches.length === 0 && (h.decision === 'no_provider' || h.decision === 'no_allowed_provider')) {
    branches.push({ name: 'No provider', sub: h.decision === 'no_provider' ? 'for this zone' : 'the rules allow', kind: 'no' });
  }

  return {
    hostname: h.hostname,
    sub,
    zone,
    source: source.line,
    kind: status.kind,
    group: status.kind === 'att' || status.kind === 'bad' ? 'need' : status.kind === 'off' ? 'off' : 'ok',
    label: status.label,
    headline: headlineOf(h, status.kind),
    provider,
    mono,
    route: { src: source.src, srcSub: source.srcSub, ...hubOf(h), trunk: status.kind, branches: branches.slice(0, 4) },
    raw: h,
  };
}
