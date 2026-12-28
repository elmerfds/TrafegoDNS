import { describe, it, expect } from 'vitest';
import {
  cleanupPreview, formatMs, pendingChanges, problem, tabsFor, ttlAdjustments, settingText, sourceText,
} from '../../../web/src/next/settingsView';
import type { SettingValue } from '../../../web/src/api/settings';
import type { HostnameExplanation } from '../../../web/src/api/hostnames';

const base = { description: '', default: '', category: 'general', restartRequired: false, source: 'default' as const };
const num = (key: string, value: number): SettingValue => ({ ...base, key, label: key, type: 'number', value });
const sel = (key: string, value: string, options: string[]): SettingValue => ({ ...base, key, label: key, type: 'select', options, value });

describe('settings validation and changes', () => {
  it('accepts whole numbers only, 0 or more', () => {
    const s = num('poll_interval', 1000);
    expect(problem(s, '60000')).toBeNull();
    expect(problem(s, '1.5')).toMatch(/whole number/);
    expect(problem(s, '')).toMatch(/whole number/);
    expect(problem(s, '-5')).toMatch(/0 or more/);
  });
  it('accepts only listed options', () => {
    const s = sel('log_level', 'info', ['error', 'info']);
    expect(problem(s, 'info')).toBeNull();
    expect(problem(s, 'loud')).toMatch(/one of/);
  });
  it('drops edits that put the saved value back', () => {
    const list = [num('a', 5), sel('b', 'x', ['x', 'y'])];
    expect(pendingChanges(list, { a: '5', b: 'y' })).toEqual({ b: 'y' });
    expect(pendingChanges(list, {})).toEqual({});
  });
  it('says where a value comes from', () => {
    expect(sourceText({ ...num('a', 1), source: 'env', envVar: 'POLL_INTERVAL' })).toContain('POLL_INTERVAL');
    expect(sourceText({ ...num('a', 1), source: 'database' })).toBe('Saved here.');
  });
  it('falls back to the server wording for unknown keys', () => {
    expect(settingText({ ...num('zzz', 1), label: 'Zed', description: 'Does zed' })).toMatchObject({ label: 'Zed', desc: 'Does zed' });
  });
  it('formats milliseconds for people', () => {
    expect(formatMs(60000)).toBe('1 minute');
    expect(formatMs(3_600_000)).toBe('1 hour');
    expect(formatMs(5000)).toBe('5 seconds');
    expect(formatMs(1500)).toBe('1500 milliseconds');
  });
  it('lists only tabs that have settings, plus unknown categories', () => {
    const tabs = tabsFor({ general: [num('a', 1)], odd: [num('b', 1)], dns: [] });
    expect(tabs.map((t) => t.id)).toEqual(['general', 'odd']);
  });
});

describe('ttl clamping', () => {
  const providers = [{ name: 'A', features: { ttlMin: 60, ttlMax: 86400 } }, { name: 'B', features: { ttlMin: 1, ttlMax: 100 } }, { name: 'C' }];
  it('names providers that will adjust', () => {
    expect(ttlAdjustments(30, true, providers)).toEqual([{ name: 'A', used: 60, why: 'min', limit: 60 }]);
    expect(ttlAdjustments(300, true, providers)).toEqual([{ name: 'B', used: 100, why: 'max', limit: 100 }]);
  });
  it('says nothing when the override is off or the value is not a number', () => {
    expect(ttlAdjustments(30, false, providers)).toEqual([]);
    expect(ttlAdjustments(NaN, true, providers)).toEqual([]);
  });
});

function host(name: string, over: Partial<HostnameExplanation> & { orphanedAt?: string; action?: 'delete' | 'release' } = {}): HostnameExplanation {
  const { orphanedAt, action, ...rest } = over;
  return {
    hostname: name, lastSyncAt: null, seen: true, decision: 'published', reason: '', routing: { via: '' }, origins: [], labels: {},
    targets: orphanedAt ? [{ record: { orphan: { orphanedAt, actAt: null, action: action ?? 'delete' } } } as never] : [],
    otherRecords: [],
    policy: { excludedBy: null, onlyTo: null, excludedFrom: [], preservedBy: null, override: null },
    cleanup: { enabled: true, gracePeriodMinutes: 15, removeForbidden: false }, tunnelRemoval: [], removedByRule: [], warnings: [],
    ...rest,
  } as HostnameExplanation;
}

describe('cleanup preview', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const names = [
    host('old-wiki.example.com', { orphanedAt: '2026-01-01T11:50:00Z' }),
    host('status.example.com', { policy: { excludedBy: null, onlyTo: null, excludedFrom: [], preservedBy: 'status.*', override: null } }),
    host('printer.example.com', { policy: { excludedBy: 'printer.*', onlyTo: null, excludedFrom: [], preservedBy: null, override: null } }),
    host('plain.example.com'),
  ];
  it('counts down from the real orphan time using the typed wait', () => {
    const p = cleanupPreview({ enabled: true, graceMinutes: 15 }, names, now);
    expect(p.cases[0]).toMatchObject({ sub: 'old-wiki', zone: '.example.com', out: 'Removed in 5 minutes' });
    expect(p.sentence).toContain('15 minutes');
    expect(p.cases.map((c) => c.out)).toEqual(['Removed in 5 minutes', 'Kept, preserved', 'Not touched, excluded']);
    expect(p).toMatchObject({ preserved: 1, excluded: 1, waiting: 1 });
  });
  it('is due now once the wait has passed and follows a shorter wait', () => {
    expect(cleanupPreview({ enabled: true, graceMinutes: 5 }, names, now).cases[0]!.out).toBe('Removal due now');
  });
  it('keeps everything when cleanup is off', () => {
    const p = cleanupPreview({ enabled: false, graceMinutes: 15 }, names, now);
    expect(p.cases[0]!.out).toBe('Kept');
    expect(p.sentence).toMatch(/stay until you remove/);
  });
  it('invents nothing when there are no names', () => {
    const p = cleanupPreview({ enabled: true, graceMinutes: 15 }, [], now);
    expect(p.cases).toEqual([]);
    expect(cleanupPreview({ enabled: true, graceMinutes: null }, names, now).sentence).toMatch(/whole number/);
  });
});
