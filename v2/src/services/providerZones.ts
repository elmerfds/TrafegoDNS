/**
 * The zone of every provider on file, enabled or not, read from its stored credentials, without
 * loading it. Used where a complete list matters more than a live connection.
 */
import { decryptCredentials } from '../utils/credentialCrypto.js';

/** Credential field holding the zone, by provider type. Pi-hole and AdGuard: an optional domain. */
const ZONE_FIELD: Record<string, string> = {
  cloudflare: 'zoneName',
  route53: 'zoneName',
  digitalocean: 'domain',
  technitium: 'zone',
  rfc2136: 'zone',
  pihole: 'domain',
  adguard: 'domain',
};

export interface ProviderRow {
  id: string;
  type: string;
  credentials: string;
}

/** Zones of the given providers; `open` lists those whose zone is not fixed or cannot be read. */
export function providerZones(rows: readonly ProviderRow[]): { zones: string[]; open: string[] } {
  const zones = new Set<string>();
  const open: string[] = [];
  for (const row of rows) {
    let zone = '';
    try {
      const field = ZONE_FIELD[row.type];
      zone = field ? String(decryptCredentials(row.credentials)[field] ?? '') : '';
    } catch {
      zone = '';
    }
    zone = zone.trim().toLowerCase().replace(/\.+$/, '');
    if (zone) zones.add(zone);
    else open.push(row.id);
  }
  return { zones: [...zones], open };
}
