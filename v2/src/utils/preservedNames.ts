/**
 * Rules for preserved hostnames.
 *
 * A preserved entry is compared in full with record names: a full name (app.example.com), a
 * pattern (*.example.com, which covers every name under example.com), or the exact name a
 * provider stores (Pi-hole and AdGuard can keep relative names such as "nas"). A bare "*", "@"
 * or a name without a dot matches nothing unless a record has exactly that name; such entries
 * used to be stored when a record was created with "preserve" ticked and a relative name typed.
 */
import { isValidExclusionPattern, normalizeHostname } from './hostnameExclusion.js';

/**
 * Why a preserved entry is refused, or null when it is fine. `isRecordName` says whether a
 * record has exactly this name; such names are always accepted.
 */
export function preservedEntryProblem(raw: string, isRecordName: (name: string) => boolean = () => false): string | null {
  const p = normalizeHostname(raw);
  if (p === '') return 'Enter a hostname.';
  if (isRecordName(p)) return null;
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
export function isWildcardRecordName(name: string): boolean {
  return normalizeHostname(name).startsWith('*');
}

export const WILDCARD_ALREADY_PROTECTED =
  'Not added to preserved hostnames: a wildcard record made by hand is never changed or removed by TrafegoDNS, ' +
  'and preserving "*.zone" would protect every name in the zone instead.';

/**
 * What to store in preserved hostnames for a record just created by hand: the name exactly as
 * the provider stored it (full, or relative for providers that keep relative names), or nothing
 * for a wildcard record (see WILDCARD_ALREADY_PROTECTED).
 */
export function preservedNameForCreatedRecord(storedName: string): string | null {
  const name = normalizeHostname(storedName);
  if (!name || isWildcardRecordName(name)) return null;
  return name;
}

/**
 * A note when a preserved entry is neither under a configured zone nor the exact name of a
 * record, so it likely matches nothing (for example "app.home" in zone example.com).
 */
export function preservedEntryNote(raw: string, zones: readonly string[], isRecordName: (name: string) => boolean): string | null {
  const p = normalizeHostname(raw);
  if (isRecordName(p) || zones.length === 0) return null;
  const body = p.startsWith('*.') ? p.slice(2) : p;
  const underZone = zones.some((z) => body === z || body.endsWith(`.${z}`));
  if (underZone) return null;
  return `"${p}" is not under any configured zone (${zones.join(', ')}) and no record has that name, so it may match nothing.`;
}
