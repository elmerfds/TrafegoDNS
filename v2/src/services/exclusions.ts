/**
 * Excluded hostnames: the editable list in the excluded_hostnames table plus read-only
 * patterns from EXCLUDED_HOSTNAMES in the environment. Both apply; neither replaces the other.
 */
import { getDatabase } from '../database/connection.js';
import { excludedHostnames, settings } from '../database/schema/index.js';
import { eq } from 'drizzle-orm';
import { parseExclusionPatterns } from '../utils/hostnameExclusion.js';
import type { ProviderRule } from './providerRules.js';
import { INVALID_PROVIDER_LIST } from '../database/schema/index.js';
import { createChildLogger } from '../core/Logger.js';

const logger = createChildLogger({ service: 'Exclusions' });
const warned = new Set<string>();

const isInvalid = (list: string[] | null): boolean => list !== null && list[0] === INVALID_PROVIDER_LIST[0];

/**
 * A provider list that could not be read makes the entry publish nowhere (onlyTo []),
 * rather than failing open or stopping the sync. Saving the entry again repairs it.
 */
function failClosedLists(
  pattern: string,
  onlyTo: string[] | null,
  excludeFrom: string[] | null
): { onlyTo: string[] | null; excludeFrom: string[] | null; invalid?: true } {
  if (!isInvalid(onlyTo) && !isInvalid(excludeFrom)) return { onlyTo, excludeFrom };
  if (!warned.has(pattern)) {
    warned.add(pattern);
    logger.warn({ pattern }, 'Exclusion entry has an unreadable provider list; matching names are published nowhere until it is saved again');
  }
  return { onlyTo: [], excludeFrom: null, invalid: true };
}

export interface ExclusionRule {
  /** null for patterns from the environment. */
  id: string | null;
  pattern: string;
  /** Publish matching names only to these provider ids (fail closed). null: not a provider rule. */
  onlyTo: string[] | null;
  /** Never publish matching names to these provider ids. null: not a provider rule. */
  excludeFrom: string[] | null;
  /** The stored provider list could not be read (publishes nowhere until saved again). */
  invalid?: true;
  note: string | null;
  createdBy: string | null;
  /** list: editable through the API. env: from EXCLUDED_HOSTNAMES, read-only. */
  source: 'list' | 'env';
  createdAt: string | null;
  updatedAt: string | null;
}

/** Patterns from EXCLUDED_HOSTNAMES (read live, so tests and restarts see changes). */
export function envExclusions(): { patterns: string[]; invalid: string[] } {
  return parseExclusionPatterns(process.env.EXCLUDED_HOSTNAMES);
}

/** Every rule: list rows first (sorted by pattern), then environment patterns not already listed. */
export async function loadExclusionRules(): Promise<ExclusionRule[]> {
  const rows = await getDatabase().select().from(excludedHostnames).orderBy(excludedHostnames.pattern);
  const rules: ExclusionRule[] = rows.map((r) => ({
    id: r.id,
    pattern: r.pattern,
    ...failClosedLists(r.pattern, r.onlyTo ?? null, r.excludeFrom ?? null),
    note: r.note,
    createdBy: r.createdBy,
    source: 'list',
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
  const listed = new Set(rules.filter((r) => !r.onlyTo && !r.excludeFrom).map((r) => r.pattern));
  for (const pattern of envExclusions().patterns) {
    if (listed.has(pattern)) continue;
    rules.push({ id: null, pattern, onlyTo: null, excludeFrom: null, note: null, createdBy: null, source: 'env', createdAt: null, updatedAt: null });
  }
  return rules;
}

/** Rules split for matching: patterns excluded everywhere, and per-provider rules. */
export async function loadExclusionPolicy(): Promise<{ globalPatterns: string[]; providerRules: ProviderRule[] }> {
  const rules = await loadExclusionRules();
  return {
    globalPatterns: rules.filter((r) => !r.onlyTo && !r.excludeFrom).map((r) => r.pattern),
    providerRules: rules
      .filter((r) => r.onlyTo || r.excludeFrom)
      .map((r) => ({ pattern: r.pattern, onlyTo: r.onlyTo, excludeFrom: r.excludeFrom, ...(r.invalid ? { invalid: true } : {}) })),
  };
}

const UNMIGRATED_KEY = 'excluded_hostnames_unmigrated';

/** Saved patterns from the old setting that were not valid, so were not moved to the list. */
export async function unmigratedPatterns(): Promise<string[]> {
  const [row] = await getDatabase().select().from(settings).where(eq(settings.key, UNMIGRATED_KEY)).limit(1);
  if (!row) return [];
  try {
    const value: unknown = JSON.parse(row.value);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Forget the unmigrated patterns once someone has dealt with them. */
export async function clearUnmigratedPatterns(): Promise<string[]> {
  const patterns = await unmigratedPatterns();
  await getDatabase().delete(settings).where(eq(settings.key, UNMIGRATED_KEY));
  return patterns;
}

let policyChain: Promise<unknown> = Promise.resolve();

/**
 * Serialise exclusion-list writes against a running sync. A sync holds this from the moment
 * it reads the rules until its last write, so a rule added mid-sync can never let a record be
 * created at a provider the rule now forbids (and then be left alone there for good).
 */
export function withExclusionLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = policyChain.then(fn, fn);
  policyChain = run.catch(() => undefined);
  return run;
}
