/**
 * Optional removal of records that a provider rule now forbids.
 *
 * By default (remove_forbidden_records off) a record that already exists at a provider a rule
 * forbids stays live, and explain warns about it. With the setting on, TrafegoDNS removes such a
 * record after the cleanup grace period, and only when every check below holds, so a mistake can
 * at worst keep a record, never delete one it should not:
 *  - TrafegoDNS created the record from a monitor (Traefik or container labels): never adopted,
 *    released or hand-made (API, UI, managed hostnames) records; never preserved or globally
 *    excluded names.
 *  - Only rules that loaded correctly count. A rule whose provider list cannot be read still
 *    blocks publishing (fail closed) but never causes a deletion, and any such rule matching the
 *    name stops removal for that name.
 *  - The name is published, in sync, at another provider the rules allow and that is loaded, so
 *    removing the forbidden record never removes the last one.
 *  - The record's own provider is loaded.
 *  - No more than the per-sync cap is due at once; above it nothing is removed that sync.
 */
import { createHash } from 'node:crypto';
import { findExclusionMatch } from '../utils/hostnameExclusion.js';
import { ruleForbidding, type ProviderRule } from './providerRules.js';
import type { SyncTrace } from './hostnameDecisions.js';

export const REMOVE_FORBIDDEN_SETTING = 'remove_forbidden_records';
export const REMOVE_FORBIDDEN_CAP_SETTING = 'remove_forbidden_max_per_sync';

const AUTO_SOURCES = new Set(['traefik', 'direct']);

export interface RemovableRecordFields {
  managed: boolean;
  ownership: string | null;
  source: string;
}

/** Whether TrafegoDNS may remove this record when a rule forbids its provider. */
export function removableWhenForbidden(r: RemovableRecordFields): boolean {
  return r.managed && r.ownership !== 'adopted' && r.ownership !== 'released' && AUTO_SOURCES.has(r.source);
}

const matches = (name: string, pattern: string): boolean => findExclusionMatch(name, [pattern]) !== undefined;

/** Patterns of rules that failed to load and match this name. */
export function invalidRulesFor(name: string, rules: readonly ProviderRule[]): string[] {
  return rules.filter((r) => r.invalid && matches(name, r.pattern)).map((r) => r.pattern);
}

export interface Forbidding {
  /** Pattern(s) of the rule that forbids the provider, for people. */
  pattern: string;
  /** Changes whenever a matching rule is edited (pattern or provider lists), restarting the grace period. */
  key: string;
}

/**
 * The valid rule that forbids this provider for this name, or undefined. Undefined as well when
 * a rule that failed to load matches the name: such a rule never leads to a deletion.
 */
export function forbiddingForRemoval(name: string, providerId: string, rules: readonly ProviderRule[]): Forbidding | undefined {
  if (invalidRulesFor(name, rules).length > 0) return undefined;
  const pattern = ruleForbidding(name, providerId, rules);
  if (pattern === undefined) return undefined;
  const matching = rules
    .filter((r) => matches(name, r.pattern))
    .map((r) => ({
      p: r.pattern,
      o: r.onlyTo ? [...r.onlyTo].sort() : null,
      e: r.excludeFrom ? [...r.excludeFrom].sort() : null,
    }))
    .sort((a, b) => a.p.localeCompare(b.p));
  const key = createHash('sha256').update(`${providerId}\n${JSON.stringify(matching)}`).digest('hex').slice(0, 16);
  return { pattern, key };
}

const WRITTEN = new Set(['created', 'updated', 'unchanged']);

/**
 * Where the name is published in the last sync, other than at `providerId`: providers with a
 * publish target for the name whose write succeeded and that are loaded. Empty means removing
 * the record at `providerId` could leave the name with no record at all.
 */
export function publishedElsewhere(
  trace: SyncTrace | null,
  name: string,
  providerId: string,
  loaded: (providerId: string) => boolean
): string[] {
  if (!trace) return [];
  const n = name.toLowerCase();
  const out = new Set<string>();
  for (const t of trace.hostnames.values()) {
    const covers = t.hostname.toLowerCase() === n || t.targets.some((x) => x.fqdn.toLowerCase() === n);
    if (!covers) continue;
    for (const x of t.targets) {
      if (x.providerId === providerId || x.decision !== 'publish') continue;
      if (x.outcome && WRITTEN.has(x.outcome) && loaded(x.providerId)) out.add(x.providerId);
    }
  }
  return [...out];
}

/** The per-sync cap: the setting when above 0, otherwise max(5, 10% of managed records). */
export function removalCap(setting: number | undefined, managedRecords: number): number {
  if (setting && setting > 0) return Math.floor(setting);
  return Math.max(5, Math.ceil(managedRecords * 0.1));
}
