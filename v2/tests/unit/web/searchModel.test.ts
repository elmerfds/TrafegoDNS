import { describe, it, expect } from 'vitest';
import { cycleScope, highlight, listFor, parseQuery, scoreText, search, type Sources } from '../../../web/src/next/searchModel';
import { buildRules } from '../../../web/src/next/rulesModel';
import type { HostnameExplanation } from '../../../web/src/api/hostnames';
import type { Provider } from '../../../web/src/api/providers';

const provider: Provider = { id: 'p1', name: 'dns29', type: 'rfc2136', isDefault: true, enabled: true, createdAt: '', updatedAt: '' };
const host = (hostname: string): HostnameExplanation => ({
  hostname, lastSyncAt: null, seen: true, decision: 'published', reason: '', routing: { via: 'zone' }, origins: [{ kind: 'traefik', router: 'r@file' }],
  labels: {}, targets: [{
    provider: { id: 'p1', name: 'dns29', type: 'rfc2136', zone: 'example.com', enabled: true, public: false },
    fqdn: hostname, decision: 'publish', expected: { type: 'A', content: '192.0.2.1' }, outcome: 'unchanged', state: 'in_sync', record: null,
  }],
  otherRecords: [], policy: { excludedBy: null, onlyTo: null, excludedFrom: [], preservedBy: null, override: null },
  cleanup: { enabled: true, gracePeriodMinutes: 1, removeForbidden: false }, tunnelRemoval: [], removedByRule: [], warnings: [],
});
const rules = buildRules([{ id: 'e1', pattern: '*.home.example.com', onlyTo: ['p1'], excludeFrom: null, note: 'Home stays private', createdBy: 'sam', source: 'list', createdAt: null, updatedAt: null }], [], []);
const src = (role = { admin: true, canWrite: true }): Sources => ({
  hostnames: [host('grafana.home.example.com'), host('nas.home.example.com'), host('vpn.example.com')],
  rules, records: [], providers: [provider], settings: [], role, zones: ['example.com'],
});

describe('parseQuery', () => {
  it('treats a leading > as actions only', () => {
    expect(parseQuery('  > sync now')).toMatchObject({ actionsOnly: true, text: 'sync now', words: ['sync', 'now'] });
    expect(parseQuery('graf')).toMatchObject({ actionsOnly: false, words: ['graf'] });
  });
});

describe('scoreText and highlight', () => {
  it('prefers the start of the title, then word starts, then the rest', () => {
    expect(scoreText('grafana.home', '', ['graf'])).toBeLessThan(scoreText('my-grafana', '', ['graf'])!);
    expect(scoreText('my-grafana', '', ['graf'])).toBeLessThan(scoreText('mygrafana', '', ['graf'])!);
    expect(scoreText('nas', 'storage', ['graf'])).toBeNull();
    expect(scoreText('nas', 'storage', ['stor'])).not.toBeNull();
  });
  it('marks the first match', () => {
    expect(highlight('Grafana', ['graf'])).toEqual({ before: '', hit: 'Graf', after: 'ana' });
  });
});

describe('search', () => {
  it('finds hostnames, rules and providers', () => {
    const r = search('home', src());
    expect(r.all.host.map((h) => h.id)).toEqual(['host:grafana.home.example.com', 'host:nas.home.example.com']);
    expect(r.all.rule).toHaveLength(1);
    expect(r.all.rule[0].preview.sentence).toContain('dns29');
    expect(search('dns', src()).all.provider.map((h) => h.title)).toEqual(['dns29']);
  });
  it('shows only actions and screens before anything is typed', () => {
    const r = search('', src());
    expect(r.counts.host).toBe(0);
    expect(r.all.action.map((a) => a.title)).toContain('Sync now');
    expect(r.all.action.map((a) => a.title)).toContain('Go to Hostnames');
  });
  it('searches actions only after >', () => {
    const r = search('> sync', src());
    expect(r.counts.host).toBe(0);
    expect(r.all.action[0].title).toBe('Sync now');
    expect(r.all.action[0].go).toEqual({ type: 'sync' });
  });
  it('hides writes from read-only people and admin screens from non-admins', () => {
    const r = search('', src({ admin: false, canWrite: false }));
    const titles = r.all.action.map((a) => a.title);
    expect(titles).not.toContain('Sync now');
    expect(titles).not.toContain('Add exclusion');
    expect(titles).not.toContain('Go to Users');
    expect(titles).toContain('Go to Rules');
  });
  it('matches actions by their other words', () => {
    expect(search('> exclude', src()).all.action.map((a) => a.title)).toContain('Add exclusion');
  });
  it('caps each kind in All but not when one kind is chosen', () => {
    const many = { ...src(), hostnames: Array.from({ length: 12 }, (_, i) => host(`app${i}.example.com`)) };
    const r = search('app', many);
    expect(listFor(r.all, 'all').filter((h) => h.kind === 'host')).toHaveLength(6);
    expect(listFor(r.all, 'host')).toHaveLength(12);
  });
});

describe('cycleScope', () => {
  const counts = { all: 5, host: 3, rule: 0, record: 0, provider: 1, action: 1 };
  it('skips kinds with no hits and wraps', () => {
    expect(cycleScope('all', counts)).toBe('host');
    expect(cycleScope('host', counts)).toBe('provider');
    expect(cycleScope('action', counts)).toBe('all');
    expect(cycleScope('all', counts, true)).toBe('action');
  });
});
