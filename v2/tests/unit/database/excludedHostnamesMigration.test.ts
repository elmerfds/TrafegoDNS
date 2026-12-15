/**
 * The old excluded_hostnames setting moves into the excluded_hostnames table on startup.
 */
import { describe, it, expect, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDatabase, closeDatabase } from '../../../src/database/connection.js';

let dir: string | undefined;
afterEach(() => { closeDatabase(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function dbWithSetting(value: string): string {
  dir = mkdtempSync(join(tmpdir(), 'trafego-excl-'));
  const path = join(dir, 'old.db');
  initDatabase({ path });
  closeDatabase();
  const raw = new Database(path);
  raw.prepare("INSERT INTO settings (key, value) VALUES ('excluded_hostnames', ?)").run(value);
  raw.close();
  return path;
}

describe('excluded_hostnames setting migration', () => {
  it('copies valid patterns into the table and removes the setting', () => {
    const path = dbWithSetting('*.home.example.com, Grafana.example.com., foo*.bad, *.home.example.com');
    initDatabase({ path });
    closeDatabase();
    const raw = new Database(path);
    const rows = raw.prepare('SELECT pattern, created_by, note FROM excluded_hostnames ORDER BY pattern').all();
    expect(rows).toEqual([
      { pattern: '*.home.example.com', created_by: 'migration', note: 'Moved from the excluded_hostnames setting' },
      { pattern: 'grafana.example.com', created_by: 'migration', note: 'Moved from the excluded_hostnames setting' },
    ]);
    expect(raw.prepare("SELECT 1 FROM settings WHERE key = 'excluded_hostnames'").get()).toBeUndefined();
    // The invalid entry is kept for someone to fix, not dropped
    expect(raw.prepare("SELECT value FROM settings WHERE key = 'excluded_hostnames_unmigrated'").get()).toEqual({ value: '["foo*.bad"]' });
    raw.close();
  });

  it('is a no-op on the next start', () => {
    const path = dbWithSetting('a.example.com');
    initDatabase({ path });
    closeDatabase();
    initDatabase({ path });
    closeDatabase();
    const raw = new Database(path);
    expect(raw.prepare('SELECT COUNT(*) AS n FROM excluded_hostnames').get()).toEqual({ n: 1 });
    raw.close();
  });
});
