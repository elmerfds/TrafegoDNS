/**
 * One-off clean-up of preserved hostnames that are not full names ("*", "@", "www"), run once
 * providers are loaded so their zones are known. Such an entry matched nothing, unless a record
 * has exactly that name (Pi-hole and AdGuard can keep names as typed), in which case it is left.
 * For every other relative entry:
 *  - a bare "*": deleted, because its full form "*.zone" is a pattern that would protect every
 *    name in the zone. Wildcard records made by hand are never changed or removed anyway.
 *  - "<entry>.<zone>" (the zone itself for "@") is an existing record name in exactly one
 *    configured zone: rewritten to that name, or deleted when it is already preserved.
 *  - otherwise (no such record, or several zones): left as is; explain warns about it.
 * Names are only ever built as entry + "." + a configured zone, never by prefix, so the
 * clean-up cannot widen protection, and it never adds a "*." pattern. Each change is written to
 * the audit log. Safe to run on every start.
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { logger } from '../core/Logger.js';

export interface PreservedNameChange {
  entry: string;
  action: 'deleted' | 'rewritten' | 'left';
  to?: string;
  reason: string;
}

export function migrateRelativePreservedNames(sqliteDb: Database.Database, zones: readonly string[]): PreservedNameChange[] {
  const tables = new Set(
    (sqliteDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((t) => t.name)
  );
  if (!tables.has('preserved_hostnames') || !tables.has('dns_records')) return [];

  const entries = sqliteDb
    .prepare("SELECT id, hostname FROM preserved_hostnames WHERE instr(hostname, '.') = 0")
    .all() as Array<{ id: string; hostname: string }>;
  if (entries.length === 0) return [];

  const recordNames = new Set(
    (sqliteDb.prepare('SELECT DISTINCT lower(name) AS name FROM dns_records').all() as Array<{ name: string }>).map((r) => r.name)
  );
  const zoneList = [...new Set(zones.map((z) => z.trim().toLowerCase().replace(/\.+$/, '')).filter(Boolean))];
  const preserved = new Set(
    (sqliteDb.prepare('SELECT lower(hostname) AS h FROM preserved_hostnames').all() as Array<{ h: string }>).map((r) => r.h)
  );
  const del = sqliteDb.prepare('DELETE FROM preserved_hostnames WHERE id = ?');
  const rewrite = sqliteDb.prepare('UPDATE preserved_hostnames SET hostname = ?, updated_at = unixepoch() WHERE id = ?');
  const audit = tables.has('audit_logs')
    ? sqliteDb.prepare(
        "INSERT INTO audit_logs (id, user_id, action, resource_type, resource_id, details, ip_address, user_agent) VALUES (?, NULL, ?, 'preserved_hostname', ?, ?, 'system', 'TrafegoDNS/migration')"
      )
    : null;

  const changes: PreservedNameChange[] = [];
  for (const { id, hostname } of entries) {
    const entry = hostname.trim().toLowerCase();
    let change: PreservedNameChange;
    if (recordNames.has(entry)) {
      // A record has exactly this name (a provider that keeps relative names): it works today
      change = { entry, action: 'left', reason: 'A record has exactly this name, so it already protects that record.' };
    } else if (entry === '*') {
      change = {
        entry,
        action: 'deleted',
        reason:
          'It matched nothing, and its full form would be a "*.zone" pattern protecting every name in the zone. ' +
          'Wildcard records made by hand are never changed or removed by TrafegoDNS.',
      };
      del.run(id);
    } else {
      const candidates = zoneList.map((z) => (entry === '@' ? z : `${entry}.${z}`)).filter((n) => recordNames.has(n));
      const full = candidates[0];
      if (candidates.length === 1 && full && !full.startsWith('*')) {
        if (preserved.has(full)) {
          change = { entry, action: 'deleted', to: full, reason: `It matched nothing, and ${full} is already preserved.` };
          del.run(id);
        } else {
          change = { entry, action: 'rewritten', to: full, reason: `It matched nothing; ${full} is the only record with that name in a configured zone.` };
          rewrite.run(full, id);
          preserved.add(full);
        }
      } else {
        change = {
          entry,
          action: 'left',
          reason:
            candidates.length > 1
              ? `Several zones have a record with that name (${candidates.join(', ')}).`
              : 'No configured zone has a record with that name.',
        };
      }
    }
    changes.push(change);
    if (change.action !== 'left') {
      audit?.run(randomUUID(), change.action === 'deleted' ? 'delete' : 'update', id, JSON.stringify({ hostname: entry, ...change }));
    }
    logger.info({ entry, action: change.action, to: change.to }, `Preserved hostname clean-up: ${change.reason}`);
  }
  return changes;
}
