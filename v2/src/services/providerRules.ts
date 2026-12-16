/**
 * Per-provider exclusion rules.
 *
 * An exclusions-list entry can carry one of two provider lists instead of excluding a name
 * everywhere:
 *   onlyTo       publish matching names only to these providers. Fail closed: when none of
 *                them is available (disabled, failed to load, zone does not match), the name
 *                is published nowhere. Other routing (labels, zones, fallback) cannot widen it.
 *   excludeFrom  never publish matching names to these providers; routing is otherwise normal.
 *
 * Records that already exist at a provider a rule forbids are left alone (never updated or
 * deleted), the same as globally excluded names.
 */
import { findExclusionMatch } from '../utils/hostnameExclusion.js';

export interface ProviderRule {
  pattern: string;
  onlyTo: string[] | null;
  excludeFrom: string[] | null;
  /** The stored provider list could not be read: treated as onlyTo [] (publish nowhere), never as a reason to delete. */
  invalid?: boolean;
}

export interface ProviderPolicy {
  /** Set when one or more onlyTo rules match: the providers allowed by all of them (intersection). */
  onlyTo: { providerIds: Set<string>; patterns: string[] } | null;
  /** Provider id → the excludeFrom pattern that forbids it. */
  excludedFrom: Map<string, string>;
}

const matches = (name: string, pattern: string): boolean => findExclusionMatch(name, [pattern]) !== undefined;

/** Combine every rule that matches the name. */
export function providerPolicyFor(name: string, rules: readonly ProviderRule[]): ProviderPolicy {
  const intersect = (a: Set<string>, b: Set<string>): Set<string> => new Set([...a].filter((id) => b.has(id)));
  let allowed = null as Set<string> | null;
  const onlyToPatterns: string[] = [];
  const excludedFrom = new Map<string, string>();
  for (const rule of rules) {
    if (!matches(name, rule.pattern)) continue;
    if (rule.onlyTo) {
      const ids = new Set(rule.onlyTo);
      allowed = allowed ? intersect(allowed, ids) : ids;
      onlyToPatterns.push(rule.pattern);
    }
    for (const id of rule.excludeFrom ?? []) {
      if (!excludedFrom.has(id)) excludedFrom.set(id, rule.pattern);
    }
  }
  return { onlyTo: allowed ? { providerIds: allowed, patterns: onlyToPatterns } : null, excludedFrom };
}

/**
 * Whether rules forbid this provider for this name. Returns the pattern of the rule that
 * forbids it, or undefined when it is allowed.
 */
export function ruleForbidding(name: string, providerId: string, rules: readonly ProviderRule[]): string | undefined {
  const policy = providerPolicyFor(name, rules);
  if (policy.onlyTo && !policy.onlyTo.providerIds.has(providerId)) return policy.onlyTo.patterns.join(', ');
  return policy.excludedFrom.get(providerId);
}
