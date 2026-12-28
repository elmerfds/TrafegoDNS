import { describe, it, expect, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDatabase, closeDatabase, getSqliteDatabase } from '../../../src/database/connection.js';

let dir: string | undefined;
afterEach(() => {
  closeDatabase();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe('providers.public_dns migration', () => {
  it('survives the providers table rebuild on an older database', () => {
    dir = mkdtempSync(join(tmpdir(), 'trafego-mig-'));
    const path = join(dir, 'old.db');
    // An older providers table: the type CHECK predates rfc2136, so the rebuild runs
    const old = new Database(path);
    old.exec(`CREATE TABLE providers (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK (type IN ('cloudflare','digitalocean','route53','technitium')),
      is_default INTEGER NOT NULL DEFAULT 0, credentials TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}',
      enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    old.prepare("INSERT INTO providers VALUES ('cf','cf','cloudflare',1,'{}','{}',1,0,0)").run();
    old.close();

    initDatabase({ path });
    const cols = (getSqliteDatabase().prepare('PRAGMA table_info(providers)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('public_dns');
    const sql = (getSqliteDatabase().prepare("SELECT sql FROM sqlite_master WHERE name='providers'").get() as { sql: string }).sql;
    expect(sql).toContain("'rfc2136'");
    expect(getSqliteDatabase().prepare('SELECT id, public_dns FROM providers').all()).toEqual([{ id: 'cf', public_dns: null }]);
  });
});
