/**
 * One-off clean-up of preserved hostnames that are not full names ("*", "@", "www"). Such an entry
 * never matched anything. For each one:
 *  - it would become a wildcard (a bare "*", or the only matching records are wildcard records):
 *    deleted, because a "*.zone" pattern would protect every name in the zone. Wildcard records
 *    made by hand are never changed or removed anyway.
 *  - exactly one record has the matching full name: rewritten to that name (or deleted when the
 *    full name is already preserved).
 *  - otherwise (no record, several zones, "@"): left as is; explain warns about it.
 * Never adds a "*." pattern. Each change is written to the audit log. Safe to run on every start.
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

export function migrateRelativePreservedNames(sqliteDb: Database.Database): PreservedNameChange[] {
  const tables = new Set(
    (sqliteDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((t) => t.name)
  );
  if (!tables.has('preserved_hostnames') || !tables.has('dns_records')) return [];

  const entries = sqliteDb
    .prepare("SELECT id, hostname FROM preserved_hostnames WHERE instr(hostname, '.') = 0")
    .all() as Array<{ id: string; hostname: string }>;
  if (entries.length === 0) return [];

  const allNames = (sqliteDb.prepare('SELECT DISTINCT lower(name) AS name FROM dns_records').all() as Array<{ name: string }>).map((r) => r.name);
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
    const matches = entry === '@' ? [] : [...new Set(allNames.filter((n) => n.startsWith(`${entry}.`)))];
    let change: PreservedNameChange;
    if (entry === '*' || (matches.length > 0 && matches.every((n) => n.startsWith('*.')))) {
      change = {
        entry,
        action: 'deleted',
        reason:
          'It matched nothing, and its full form would be a "*.zone" pattern protecting every name in the zone. ' +
          'Wildcard records made by hand are never changed or removed by TrafegoDNS.',
      };
      del.run(id);
    } else if (matches.length === 1 && !matches[0]!.startsWith('*')) {
      const full = matches[0]!;
      if (preserved.has(full)) {
        change = { entry, action: 'deleted', to: full, reason: `It matched nothing, and ${full} is already preserved.` };
        del.run(id);
      } else {
        change = { entry, action: 'rewritten', to: full, reason: `It matched nothing; ${full} is the only record with that name.` };
        rewrite.run(full, id);
        preserved.add(full);
      }
    } else {
      change = {
        entry,
        action: 'left',
        reason: matches.length > 1 ? `Several records could be meant (${matches.join(', ')}).` : 'No record has a matching full name.',
      };
    }
    changes.push(change);
    if (change.action !== 'left') {
      audit?.run(randomUUID(), change.action === 'deleted' ? 'delete' : 'update', id, JSON.stringify({ hostname: entry, ...change }));
    }
    logger.info({ entry, action: change.action, to: change.to }, `Preserved hostname clean-up: ${change.reason}`);
  }
  return changes;
}
