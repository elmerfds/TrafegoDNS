/**
 * Hostname explainer: answers "why is this name (not) published?" for the explain and list
 * endpoints, by combining DNSManager's decision trace of the last sync with what the database
 * knows (records at each provider, preserved hostnames, overrides, orphan state).
 */
import { getDatabase } from '../database/connection.js';
import { dnsRecords, hostnameOverrides, preservedHostnames, providers } from '../database/schema/index.js';
import type { DNSRecord as DbRecord } from '../database/schema/index.js';
import { getSettingsService } from './SettingsService.js';
import { providerIsPublic } from './publicDnsProviders.js';
import { findExclusionMatch, normalizeHostname } from '../utils/hostnameExclusion.js';
import { loadExclusionPolicy } from './exclusions.js';
import { providerPolicyFor, ruleForbidding, type ProviderRule } from './providerRules.js';
import type {
  ExpectedRecord,
  HostnameDecision,
  HostnameOrigin,
  HostnameTrace,
  RoutingVia,
  SyncTrace,
  TargetDecision,
  TargetOutcome,
} from './hostnameDecisions.js';

/** Hostname-level decision, plus not_seen for names the last sync did not see. */
export type ExplainDecision = HostnameDecision | 'not_seen';

/**
 * State of one target compared with the record TrafegoDNS has on file for the provider.
 *  in_sync         the record matches what TrafegoDNS expects
 *  drift           a record exists but differs (type, content, ttl or proxied)
 *  missing         TrafegoDNS wants a record but has none on file (failed or not written yet)
 *  not_applicable  TrafegoDNS does not publish this target (excluded, hands off, self reference)
 */
export type TargetState = 'in_sync' | 'drift' | 'missing' | 'not_applicable';

export interface ExplainedRecord {
  id: string;
  type: string;
  content: string;
  ttl: number;
  proxied: boolean | null;
  managed: boolean;
  source: string;
  ownership: string | null;
  lastSyncedAt: string | null;
  orphan: {
    orphanedAt: string;
    /** When cleanup acts (orphanedAt + grace period); null if cleanup is off. */
    actAt: string | null;
    /** delete: TrafegoDNS created it. release: it pre-dated TrafegoDNS, so it is handed back, not deleted. */
    action: 'delete' | 'release';
  } | null;
}

export interface ExplainedProvider {
  id: string;
  name: string | null;
  type: string | null;
  zone: string | null;
  enabled: boolean;
  /** Public, authoritative DNS (by type unless set on the provider); false for internal DNS. */
  public: boolean;
}

export interface ExplainedTarget {
  provider: ExplainedProvider;
  fqdn: string;
  decision: TargetDecision;
  pattern?: string;
  expected: ExpectedRecord | null;
  outcome: TargetOutcome | null;
  error?: string;
  state: TargetState;
  /** Differing fields when state is drift. */
  differences?: Array<'type' | 'content' | 'ttl' | 'proxied'>;
  record: ExplainedRecord | null;
}

export interface HostnameExplanation {
  hostname: string;
  lastSyncAt: string | null;
  seen: boolean;
  decision: ExplainDecision;
  reason: string;
  /** Exclusion pattern when decision is excluded. */
  pattern?: string;
  routing: { via: RoutingVia };
  origins: HostnameOrigin[];
  labels: Record<string, string>;
  tunnel?: { name: string; service: string };
  targets: ExplainedTarget[];
  /** Records on file for this name that no current target accounts for (e.g. orphaned). */
  otherRecords: Array<ExplainedRecord & { provider: ExplainedProvider }>;
  /** Policy that applies to the name right now, whether or not the last sync saw it. */
  policy: {
    excludedBy: string | null;
    /** onlyTo rule(s) matching the name: the providers it may be published to, and nowhere else. */
    onlyTo: { patterns: string[]; providers: ExplainedProvider[] } | null;
    /** excludeFrom rules matching the name: providers it is never published to. */
    excludedFrom: Array<{ pattern: string; provider: ExplainedProvider }>;
    preservedBy: string | null;
    override: { id: string; hostname: string } | null;
  };
  cleanup: { enabled: boolean; gracePeriodMinutes: number };
  /** Things worth a human's attention, in plain sentences. */
  warnings: string[];
}

interface Context {
  trace: SyncTrace | null;
  providers: Map<string, ExplainedProvider>;
  records: DbRecord[];
  exclusionPatterns: string[];
  providerRules: ProviderRule[];
  preserved: string[];
  overrides: Array<{ id: string; hostname: string; enabled: boolean }>;
  cleanupEnabled: boolean;
  gracePeriodMinutes: number;
}

interface ProviderView {
  getProviderName(): string;
  getZoneName(): string;
}

/**
 * Explain one hostname. The name is matched against what each monitor saw and against
 * the FQDN at each provider, so both short names and FQDNs work.
 */
export async function explainHostname(
  hostname: string,
  trace: SyncTrace | null,
  liveProviders: Map<string, ProviderView>
): Promise<HostnameExplanation> {
  const ctx = await loadContext(trace, liveProviders);
  const name = normalizeHostname(hostname);
  const traced = findTrace(ctx.trace, name);
  return explain(name, traced, ctx);
}

/**
 * Explain every hostname the last sync saw, plus every name with a record on file that the
 * sync did not account for. Sorted by hostname.
 */
export async function explainAllHostnames(
  trace: SyncTrace | null,
  liveProviders: Map<string, ProviderView>
): Promise<HostnameExplanation[]> {
  const ctx = await loadContext(trace, liveProviders);
  const out: HostnameExplanation[] = [];
  const covered = new Set<string>();

  for (const t of ctx.trace?.hostnames.values() ?? []) {
    const name = t.targets[0]?.fqdn ?? t.hostname;
    covered.add(t.hostname);
    for (const target of t.targets) covered.add(target.fqdn);
    out.push(explain(name, t, ctx));
  }

  const leftover = new Set<string>();
  for (const r of ctx.records) {
    const n = r.name.toLowerCase();
    if (!covered.has(n)) leftover.add(n);
  }
  for (const n of leftover) out.push(explain(n, undefined, ctx));

  return out.sort((a, b) => a.hostname.localeCompare(b.hostname));
}

function findTrace(trace: SyncTrace | null, name: string): HostnameTrace | undefined {
  if (!trace) return undefined;
  const direct = trace.hostnames.get(name);
  if (direct) return direct;
  for (const t of trace.hostnames.values()) {
    if (t.targets.some((target) => target.fqdn === name)) return t;
  }
  return undefined;
}

async function loadContext(trace: SyncTrace | null, liveProviders: Map<string, ProviderView>): Promise<Context> {
  const db = getDatabase();
  const settings = getSettingsService();

  const providerRows = await db
    .select({ id: providers.id, name: providers.name, type: providers.type, enabled: providers.enabled, publicDns: providers.publicDns })
    .from(providers);
  const providerMap = new Map<string, ExplainedProvider>();
  for (const p of providerRows) {
    const live = liveProviders.get(p.id);
    providerMap.set(p.id, {
      id: p.id,
      name: p.name,
      type: p.type,
      zone: live?.getZoneName()?.toLowerCase() ?? null,
      enabled: p.enabled,
      public: providerIsPublic(p.type, p.publicDns),
    });
  }

  const [records, preserved, overrides] = await Promise.all([
    db.select().from(dnsRecords),
    db.select({ hostname: preservedHostnames.hostname }).from(preservedHostnames),
    db
      .select({ id: hostnameOverrides.id, hostname: hostnameOverrides.hostname, enabled: hostnameOverrides.enabled })
      .from(hostnameOverrides),
  ]);

  return {
    trace,
    providers: providerMap,
    records,
    ...(await loadExclusionPolicy().then((p) => ({ exclusionPatterns: p.globalPatterns, providerRules: p.providerRules }))),
    preserved: preserved.map((p) => p.hostname.toLowerCase()),
    overrides: overrides.map((o) => ({ ...o, hostname: o.hostname.toLowerCase() })),
    cleanupEnabled: settings.get<boolean>('cleanup_orphaned') === true,
    gracePeriodMinutes: settings.get<number>('cleanup_grace_period') ?? 0,
  };
}

function providerView(ctx: Context, id: string): ExplainedProvider {
  return ctx.providers.get(id) ?? { id, name: null, type: null, zone: null, enabled: false, public: false };
}

function explainRecord(r: DbRecord, ctx: Context): ExplainedRecord {
  let orphan: ExplainedRecord['orphan'] = null;
  if (r.orphanedAt) {
    const orphanedAt = new Date(r.orphanedAt);
    orphan = {
      orphanedAt: orphanedAt.toISOString(),
      actAt: ctx.cleanupEnabled
        ? new Date(orphanedAt.getTime() + ctx.gracePeriodMinutes * 60_000).toISOString()
        : null,
      action: r.ownership === 'adopted' ? 'release' : 'delete',
    };
  }
  return {
    id: r.id,
    type: r.type,
    content: r.content,
    ttl: r.ttl,
    proxied: r.proxied ?? null,
    managed: r.managed,
    source: r.source,
    ownership: r.ownership ?? null,
    lastSyncedAt: r.lastSyncedAt ? new Date(r.lastSyncedAt).toISOString() : null,
    orphan,
  };
}

function compare(expected: ExpectedRecord, r: DbRecord): Array<'type' | 'content' | 'ttl' | 'proxied'> {
  const diff: Array<'type' | 'content' | 'ttl' | 'proxied'> = [];
  if (expected.type !== r.type) diff.push('type');
  if (normalizeHostname(expected.content) !== normalizeHostname(r.content)) diff.push('content');
  // TTL 1 means "automatic" at Cloudflare; only compare explicit TTLs on both sides
  if (expected.ttl !== undefined && expected.ttl !== 1 && r.ttl !== 1 && expected.ttl !== r.ttl) diff.push('ttl');
  if (expected.proxied !== undefined && r.proxied !== null && r.proxied !== undefined && expected.proxied !== r.proxied) {
    diff.push('proxied');
  }
  return diff;
}

function matchPattern(name: string, patterns: readonly string[]): string | null {
  return findExclusionMatch(name, patterns) ?? null;
}

function explain(name: string, trace: HostnameTrace | undefined, ctx: Context): HostnameExplanation {
  const usedRecordIds = new Set<string>();
  const warnings: string[] = [];

  const targets: ExplainedTarget[] = (trace?.targets ?? []).map((t) => {
    const provider = providerView(ctx, t.providerId);
    const candidates = ctx.records.filter((r) => r.providerId === t.providerId && r.name.toLowerCase() === t.fqdn);
    const match =
      (t.expected && candidates.find((r) => r.type === t.expected!.type)) ?? candidates[0] ?? undefined;
    if (match) usedRecordIds.add(match.id);

    let state: TargetState = 'not_applicable';
    let differences: ExplainedTarget['differences'];
    if (t.decision === 'publish' && t.expected) {
      if (!match) state = 'missing';
      else {
        const diff = compare(t.expected, match);
        state = diff.length === 0 ? 'in_sync' : 'drift';
        if (diff.length > 0) differences = diff;
      }
    }

    if (t.outcome === 'failed') {
      warnings.push(`Writing to ${provider.name ?? t.providerId} failed in the last sync${t.error ? `: ${t.error}` : '.'}`);
    }
    if (t.decision === 'excluded' && match) {
      warnings.push(
        `Excluded, but a record still exists at ${provider.name ?? t.providerId}. TrafegoDNS will not remove it; delete it at the provider if it should go.`
      );
    }

    return {
      provider,
      fqdn: t.fqdn,
      decision: t.decision,
      ...(t.pattern ? { pattern: t.pattern } : {}),
      expected: t.expected ?? null,
      outcome: t.outcome ?? null,
      ...(t.error ? { error: t.error } : {}),
      state,
      ...(differences ? { differences } : {}),
      record: match ? explainRecord(match, ctx) : null,
    };
  });

  // Every name this explanation covers: what the monitor saw plus each provider FQDN
  const names = new Set<string>([name]);
  if (trace) {
    names.add(trace.hostname);
    for (const t of trace.targets) names.add(t.fqdn);
  }
  const otherRecords = ctx.records
    .filter((r) => names.has(r.name.toLowerCase()) && !usedRecordIds.has(r.id))
    .map((r) => ({ ...explainRecord(r, ctx), provider: providerView(ctx, r.providerId) }));

  const excludedBy = matchPattern(name, ctx.exclusionPatterns);
  const rulePolicy = providerPolicyFor(name, ctx.providerRules);
  const forbidden = (providerId: string): boolean =>
    (rulePolicy.onlyTo !== null && !rulePolicy.onlyTo.providerIds.has(providerId)) || rulePolicy.excludedFrom.has(providerId);
  for (const t of targets) {
    if (t.decision === 'not_allowed' && t.record) {
      warnings.push(
        `A provider rule forbids ${t.provider.name ?? t.provider.id} for this name, but a record still exists there. TrafegoDNS will not remove it; delete it at the provider if it should go.`
      );
    }
  }
  for (const r of otherRecords) {
    if (forbidden(r.provider.id) || [...names].some((n) => ruleForbidding(n, r.provider.id, ctx.providerRules) !== undefined)) {
      warnings.push(
        `A provider rule forbids ${r.provider.name ?? r.provider.id} for this name, but a record still exists there. TrafegoDNS will not remove it; delete it at the provider if it should go.`
      );
    }
  }
  if (rulePolicy.onlyTo) {
    for (const id of rulePolicy.onlyTo.providerIds) {
      const p = providerView(ctx, id);
      if (!p.enabled || p.zone === null) {
        warnings.push(`${p.name ?? id} is the only provider allowed for this name and is ${!p.enabled ? 'disabled' : 'not loaded'}, so TrafegoDNS writes no record for it.`);
      }
    }
  }
  const preservedBy = matchPattern(name, ctx.preserved);
  const overrideRow =
    ctx.overrides.find((o) => o.enabled && o.hostname === name) ??
    ctx.overrides.find((o) => o.enabled && matchPattern(name, [o.hostname]) !== null);

  if (trace?.decision === 'excluded' || (!trace && excludedBy)) {
    for (const r of otherRecords) {
      warnings.push(
        `Excluded, but a record still exists at ${r.provider.name ?? r.provider.id}. TrafegoDNS will not remove it; delete it at the provider if it should go.`
      );
    }
  }
  for (const r of otherRecords) {
    if (r.orphan?.actAt && r.orphan.action === 'delete' && !preservedBy) {
      warnings.push(`The record at ${r.provider.name ?? r.provider.id} is orphaned and will be deleted at ${r.orphan.actAt}.`);
    }
  }

  let decision: ExplainDecision;
  let reason: string;
  if (trace) {
    decision = trace.decision;
    reason = trace.reason;
    if (decision === 'no_allowed_provider') {
      // Records from before the rule are left alone, so the name may still resolve
      const still = [
        ...targets.filter((t) => t.record).map((t) => t.provider.name ?? t.provider.id),
        ...otherRecords.map((r) => r.provider.name ?? r.provider.id),
      ];
      if (still.length > 0) {
        reason += ` A record written before the rule still exists at ${[...new Set(still)].join(', ')} and is left as it is, so the name still resolves there.`;
      }
    }
  } else {
    decision = 'not_seen';
    reason = otherRecords.length > 0
      ? 'Not seen in the last sync. Records on file are listed under otherRecords.'
      : 'Not seen in the last sync, and TrafegoDNS has no record for this name.';
    if (excludedBy) reason += ` If it appears it will be excluded (pattern ${excludedBy}).`;
  }

  return {
    hostname: name,
    lastSyncAt: ctx.trace ? ctx.trace.syncedAt.toISOString() : null,
    seen: trace !== undefined,
    decision,
    reason,
    ...(trace?.pattern ? { pattern: trace.pattern } : {}),
    routing: trace?.routing ?? { via: 'none' },
    origins: trace?.origins ?? [],
    labels: trace?.labels ?? {},
    ...(trace?.tunnel ? { tunnel: trace.tunnel } : {}),
    targets,
    otherRecords,
    policy: {
      excludedBy,
      onlyTo: rulePolicy.onlyTo
        ? { patterns: rulePolicy.onlyTo.patterns, providers: [...rulePolicy.onlyTo.providerIds].map((id) => providerView(ctx, id)) }
        : null,
      excludedFrom: [...rulePolicy.excludedFrom].map(([id, pattern]) => ({ pattern, provider: providerView(ctx, id) })),
      preservedBy,
      override: overrideRow ? { id: overrideRow.id, hostname: overrideRow.hostname } : null,
    },
    cleanup: { enabled: ctx.cleanupEnabled, gracePeriodMinutes: ctx.gracePeriodMinutes },
    warnings,
  };
}
