import { describe, it, expect, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDatabase, closeDatabase, getSqliteDatabase } from '../../../src/database/connection.js';
import { migrateRelativePreservedNames } from '../../../src/database/preservedNamesMigration.js';

let dir: string | undefined;
afterEach(() => {
  closeDatabase();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function seeded() {
  dir = mkdtempSync(join(tmpdir(), 'trafego-preserved-'));
  initDatabase({ path: join(dir, 'db.sqlite') });
  const db = getSqliteDatabase();
  db.prepare("INSERT INTO providers (id, name, type, credentials, created_at, updated_at) VALUES ('cf','cf','cloudflare','{}',0,0)").run();
  const rec = db.prepare("INSERT INTO dns_records (id, provider_id, type, name, content, source, created_at, updated_at) VALUES (?, 'cf', ?, ?, 'x', ?, 0, 0)");
  for (const [id, type, name, source] of [
    ['1', 'CNAME', '*.example.com', 'api'], ['2', 'CNAME', '*.home.example.net', 'api'],
    ['3', 'A', 'www.example.com', 'traefik'],
    ['4', 'A', 'api.example.com', 'traefik'], ['5', 'A', 'api.example.net', 'traefik'],
    ['6', 'A', 'mail.example.com', 'traefik'],
  ]) rec.run(id, type, name, source);
  const pres = db.prepare('INSERT INTO preserved_hostnames (id, hostname, reason, created_at, updated_at) VALUES (?, ?, ?, 0, 0)');
  for (const [id, h] of [['p1', '*'], ['p2', 'www'], ['p3', 'api'], ['p4', '@'], ['p5', 'mail'], ['p6', 'mail.example.com'], ['p7', 'ghost'], ['p8', 'auth.example.com']]) {
    pres.run(id, h, 'test');
  }
  return db;
}
const preserved = (db: Database.Database) =>
  (db.prepare('SELECT hostname FROM preserved_hostnames ORDER BY hostname').all() as Array<{ hostname: string }>).map((r) => r.hostname);

describe('migrateRelativePreservedNames', () => {
  it('deletes "*", rewrites only unambiguous names, leaves the rest, and never adds a *.zone pattern', () => {
    const db = seeded();
    const changes = migrateRelativePreservedNames(db);
    expect(Object.fromEntries(changes.map((c) => [c.entry, [c.action, c.to ?? null]]))).toEqual({
      '*': ['deleted', null],
      www: ['rewritten', 'www.example.com'],
      api: ['left', null], // api.example.com and api.example.net
      '@': ['left', null],
      mail: ['deleted', 'mail.example.com'], // already preserved
      ghost: ['left', null],
    });
    expect(preserved(db)).toEqual(['@', 'api', 'auth.example.com', 'ghost', 'mail.example.com', 'www.example.com']);
    expect(preserved(db).filter((h) => h.startsWith('*'))).toEqual([]);
    const audit = db.prepare("SELECT action, details FROM audit_logs WHERE resource_type = 'preserved_hostname' ORDER BY action").all() as Array<{ action: string; details: string }>;
    expect(audit.map((a) => [a.action, JSON.parse(a.details).hostname])).toEqual([['delete', '*'], ['delete', 'mail'], ['update', 'www']]);
    // Running again changes nothing
    expect(migrateRelativePreservedNames(db).every((c) => c.action === 'left')).toBe(true);
    expect(preserved(db)).toEqual(['@', 'api', 'auth.example.com', 'ghost', 'mail.example.com', 'www.example.com']);
  });

  it('never adds a *.zone pattern, whatever the records and entries are', () => {
    const db = seeded();
    const labels = ['*', 'www', 'api', 'x', '@', 'mail', 'home'];
    const zones = ['example.com', 'example.net', 'home.example.org'];
    let seed = 7;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 50; round++) {
      db.exec('DELETE FROM preserved_hostnames; DELETE FROM dns_records;');
      const rec = db.prepare("INSERT INTO dns_records (id, provider_id, type, name, content, source, created_at, updated_at) VALUES (?, 'cf', 'A', ?, 'x', 'api', 0, 0)");
      for (let i = 0; i < 6; i++) {
        const name = rand(3) === 0 ? `${labels[rand(labels.length)]}.${labels[rand(labels.length)]}.${zones[rand(3)]}` : `${labels[rand(labels.length)]}.${zones[rand(3)]}`;
        rec.run(`r${i}`, name);
      }
      const pres = db.prepare('INSERT OR IGNORE INTO preserved_hostnames (id, hostname, created_at, updated_at) VALUES (?, ?, 0, 0)');
      for (let i = 0; i < 4; i++) pres.run(`p${i}`, labels[rand(labels.length)]);
      const before = new Set(preserved(db));
      migrateRelativePreservedNames(db);
      const added = preserved(db).filter((h) => !before.has(h));
      expect(added.filter((h) => h.startsWith('*.') || h === '*')).toEqual([]);
      expect(preserved(db)).not.toContain('*');
    }
  });
});
