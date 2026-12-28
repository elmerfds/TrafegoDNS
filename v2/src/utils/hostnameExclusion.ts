/**
 * Excluded hostnames: patterns for names TrafegoDNS must never create, update or delete.
 *
 * Pattern forms (case-insensitive, trailing dot ignored):
 *   - exact:            grafana.home.example.com
 *   - leading wildcard: *.home.example.com  (any depth below home.example.com, not home.example.com itself)
 */

/** Lowercase, trim and drop trailing dots. */
export function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.+$/, '');
}

const LABEL = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?$/;

/** A pattern is valid if it is a dotted hostname, optionally prefixed with "*.". */
export function isValidExclusionPattern(pattern: string): boolean {
  const p = normalizeHostname(pattern);
  const body = p.startsWith('*.') ? p.slice(2) : p;
  if (!body) return false;
  return body.split('.').every((label) => LABEL.test(label));
}

export interface ParsedExclusions {
  patterns: string[];
  invalid: string[];
}

/** Parse a comma- or newline-separated list. Empty entries are dropped; invalid ones are reported. */
export function parseExclusionPatterns(raw: string | undefined | null): ParsedExclusions {
  const patterns: string[] = [];
  const invalid: string[] = [];
  if (!raw) return { patterns, invalid };
  for (const entry of raw.split(/[,\n]/)) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (!isValidExclusionPattern(trimmed)) {
      invalid.push(trimmed);
      continue;
    }
    const normalized = normalizeHostname(trimmed);
    if (!patterns.includes(normalized)) patterns.push(normalized);
  }
  return { patterns, invalid };
}

/** Return the first pattern that excludes the hostname, or undefined. Patterns must already be normalized. */
export function findExclusionMatch(hostname: string, patterns: readonly string[]): string | undefined {
  if (patterns.length === 0) return undefined;
  const name = normalizeHostname(hostname);
  if (!name) return undefined;
  for (const pattern of patterns) {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1); // ".home.example.com"
      if (name.endsWith(suffix) && name.length > suffix.length) return pattern;
    } else if (pattern === name) {
      return pattern;
    }
  }
  return undefined;
}
