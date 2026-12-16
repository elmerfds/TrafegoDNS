/**
 * Rules for preserved hostnames.
 *
 * A preserved entry is a full name (app.example.com) or a pattern (*.example.com, which covers
 * every name under example.com). A bare "*", "@" or a name without a dot never matched anything,
 * because names are compared in full; such entries used to be stored when a record was created
 * with "preserve" ticked and a relative name was typed.
 */
import { isValidExclusionPattern, normalizeHostname } from './hostnameExclusion.js';

/** Why a preserved entry is refused, or null when it is fine. */
export function preservedEntryProblem(raw: string): string | null {
  const p = normalizeHostname(raw);
  if (p === '' ) return 'Enter a hostname.';
  if (p === '*') {
    return 'A bare "*" matches nothing: preserved names are compared in full. Use "*.example.com" to preserve every name under example.com.';
  }
  if (p === '@') return 'Enter the zone name itself (for example "example.com") instead of "@".';
  if (!p.includes('.')) {
    return `"${p}" is not a full name, so it would match nothing. Enter the full name, for example "${p}.example.com".`;
  }
  if (!isValidExclusionPattern(p)) {
    return `"${p}" is not a valid hostname or "*.domain" pattern.`;
  }
  return null;
}

/** True for a record name such as *.example.com (a wildcard DNS record). */
export function isWildcardRecordName(fqdn: string): boolean {
  return normalizeHostname(fqdn).startsWith('*.');
}

export const WILDCARD_ALREADY_PROTECTED =
  'Not added to preserved hostnames: a wildcard record made by hand is never changed or removed by TrafegoDNS, ' +
  'and preserving "*.zone" would protect every name in the zone instead.';

/**
 * What to store in preserved hostnames for a record just created by hand: its full name,
 * or nothing for a wildcard record (see WILDCARD_ALREADY_PROTECTED).
 */
export function preservedNameForCreatedRecord(fullName: string): string | null {
  const name = normalizeHostname(fullName);
  if (!name || isWildcardRecordName(name) || preservedEntryProblem(name)) return null;
  return name;
}
