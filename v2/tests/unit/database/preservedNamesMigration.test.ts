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

const ZONES = ['example.com', 'example.net'];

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
    ['7', 'A', 'nas', 'traefik'], // a provider that keeps relative names
    ['7b', 'A', 'nas.example.com', 'traefik'], // must not pull the "nas" entry away from the "nas" record
    ['8', 'A', 'dev.staging.other.org', 'traefik'], // outside the configured zones
    ['9', 'A', 'example.com', 'traefik'],
  ]) rec.run(id, type, name, source);
  const pres = db.prepare('INSERT INTO preserved_hostnames (id, hostname, reason, created_at, updated_at) VALUES (?, ?, ?, 0, 0)');
  for (const [id, h] of [['p1', '*'], ['p2', 'www'], ['p3', 'api'], ['p4', '@'], ['p5', 'mail'], ['p6', 'mail.example.com'], ['p7', 'ghost'], ['p8', 'auth.example.com'], ['p9', 'nas'], ['p10', 'dev']]) {
    pres.run(id, h, 'test');
  }
  return db;
}
const preserved = (db: Database.Database) =>
  (db.prepare('SELECT hostname FROM preserved_hostnames ORDER BY hostname').all() as Array<{ hostname: string }>).map((r) => r.hostname);

describe('migrateRelativePreservedNames', () => {
  it('deletes "*", rewrites only entry.<configured zone> when exactly one record has it, leaves the rest', () => {
    const db = seeded();
    const changes = migrateRelativePreservedNames(db, { zones: ZONES });
    expect(Object.fromEntries(changes.map((c) => [c.entry, [c.action, c.to ?? null]]))).toEqual({
      '*': ['deleted', null],
      www: ['rewritten', 'www.example.com'],
      api: ['left', null], // api.example.com and api.example.net
      '@': ['rewritten', 'example.com'], // only example.com has an apex record
      mail: ['deleted', 'mail.example.com'], // already preserved
      ghost: ['left', null],
      nas: ['left', null], // a record is named exactly "nas": it works today
      dev: ['left', null], // never rewritten by prefix to dev.staging.other.org
    });
    expect(preserved(db)).toEqual(['api', 'auth.example.com', 'dev', 'example.com', 'ghost', 'mail.example.com', 'nas', 'www.example.com']);
    const audit = db.prepare("SELECT action, details FROM audit_logs WHERE resource_type = 'preserved_hostname' ORDER BY action, details").all() as Array<{ action: string; details: string }>;
    expect(audit.map((a) => [a.action, JSON.parse(a.details).hostname]).sort()).toEqual([['delete', '*'], ['delete', 'mail'], ['update', '@'], ['update', 'www']]);
    // Running again changes nothing
    expect(migrateRelativePreservedNames(db, { zones: ZONES }).every((c) => c.action === 'left')).toBe(true);
    expect(preserved(db)).toEqual(['api', 'auth.example.com', 'dev', 'example.com', 'ghost', 'mail.example.com', 'nas', 'www.example.com']);
  });

  it('with rewrites off, only deletes a bare "*"', () => {
    const db = seeded();
    const changes = migrateRelativePreservedNames(db, { zones: ZONES, rewrites: false });
    expect(changes.filter((c) => c.action !== 'left').map((c) => c.entry)).toEqual(['*']);
  });

  it('with no zones known, rewrites nothing', () => {
    const db = seeded();
    const changes = migrateRelativePreservedNames(db, { zones: [] });
    expect(changes.filter((c) => c.action === 'rewritten')).toEqual([]);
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
      const changes = migrateRelativePreservedNames(db, { zones });
      for (const c of changes.filter((x) => x.action === 'rewritten')) {
        expect(zones.map((z) => (c.entry === '@' ? z : `${c.entry}.${z}`))).toContain(c.to);
      }
      const added = preserved(db).filter((h) => !before.has(h));
      expect(added.filter((h) => h.startsWith('*.') || h === '*')).toEqual([]);
      expect(preserved(db)).not.toContain('*');
    }
  });
});
