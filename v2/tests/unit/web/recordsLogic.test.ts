import { describe, it, expect } from 'vitest';
import type { DNSRecord } from '../../../web/src/api/dns';
import {
  EMPTY_FORM, activeFilterCount, buildCreate, buildUpdate, bulkDeleteSentence, canPreserve, createdSentence, defaultTtl,
  emptyText, exportFilters, exportScopeText, ownershipText, extraFields, formFromRecord, graceRemaining, parseImportText, rangeText, recordState,
  resolveForProvider, syncSentence, toFilters, ttlLabel, ttlShort, validateForm, visibleColumns, zonesOf,
  type ListState, type ProviderInfo,
} from '../../../web/src/next/recordsLogic';

const NOW = Date.parse('2026-12-18T12:00:00Z');

const rec = (over: Partial<DNSRecord> = {}): DNSRecord => ({
  id: 'r1', hostname: 'app.example.com', type: 'A', content: '192.0.2.10', ttl: 300, providerId: 'p1', source: 'traefik',
  status: 'active', managed: true, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...over,
});

const state = (over: Partial<ListState> = {}): ListState => ({
  scope: 'all', providerId: 'all', type: 'all', zone: 'all', source: 'all', search: '', sort: 'hostname', direction: 'asc', page: 1, limit: 20, ...over,
});

const pub: ProviderInfo = { id: 'p1', name: 'Public', type: 'cloudflare', settings: { zoneName: 'example.com' }, features: { proxied: true, ttlMin: 1, ttlMax: 86400, ttlDefault: 1, supportedTypes: ['A', 'CNAME', 'MX', 'SRV', 'CAA'] } };
const lan: ProviderInfo = { id: 'p2', name: 'Home', type: 'technitium', settings: { zone: 'home.example.org' }, features: { proxied: false, ttlMin: 60, ttlMax: 3600, ttlDefault: 300, supportedTypes: ['A', 'CNAME'] } };

describe('type fields', () => {
  it('knows which extra fields a type needs', () => {
    expect(extraFields('A')).toEqual([]);
    expect(extraFields('MX')).toEqual(['priority']);
    expect(extraFields('SRV')).toEqual(['priority', 'weight', 'port']);
    expect(extraFields('CAA')).toEqual(['flags', 'tag']);
  });
});

describe('ttl', () => {
  it('words and shortens', () => {
    expect(ttlLabel(1)).toBe('Auto');
    expect(ttlLabel(1)).toBe('Auto');
    expect(ttlLabel(60)).toBe('1 minute');
    expect(ttlLabel(7200)).toBe('2 hours');
    expect(ttlShort(300)).toBe('5m');
    expect(ttlShort(86400)).toBe('1d');
  });
  it('starts from the provider default, or the clamped global value', () => {
    expect(defaultTtl(lan, false, 120)).toBe(300);
    expect(defaultTtl(lan, true, 10)).toBe(60);
    expect(defaultTtl(lan, true, 99999)).toBe(3600);
    expect(defaultTtl(undefined, false, 120)).toBe(300);
  });
});

describe('orphans and status', () => {
  it('counts down the grace period', () => {
    const at = new Date(NOW - 5 * 60_000).toISOString();
    expect(graceRemaining(at, 15, NOW)?.text).toBe('10 min left');
    expect(graceRemaining(new Date(NOW - 60 * 60_000).toISOString(), 15, NOW)?.text).toBe('Deleting soon');
    expect(graceRemaining(new Date(NOW).toISOString(), 135, NOW)?.text).toBe('2 h 15 min left');
    expect(graceRemaining(undefined, 15, NOW)).toBeNull();
  });
  it('gives one status per record', () => {
    expect(recordState(rec(), 15, NOW)).toMatchObject({ tone: 'ok', label: 'Active' });
    const o = recordState(rec({ status: 'orphaned', orphanedAt: new Date(NOW - 60_000).toISOString() }), 15, NOW);
    expect(o).toMatchObject({ tone: 'att', label: 'Orphaned, 14 min left' });
    expect(recordState(rec({ status: 'orphaned', managed: false, orphanedAt: new Date(NOW).toISOString() }), 15, NOW).detail).toMatch(/left alone/);
    expect(recordState(rec({ forbiddenAt: '2026-12-18T00:00:00Z', forbiddenBy: '*.example.com' }), 15, NOW)).toMatchObject({ tone: 'bad', label: 'Being removed' });
  });
});

describe('listing', () => {
  it('builds filters', () => {
    expect(toFilters(state())).toEqual({ page: 1, limit: 20, orderBy: 'name', direction: 'asc' });
    expect(toFilters(state({ scope: 'unmanaged', providerId: 'p1', type: 'MX', zone: 'example.com', source: 'api', search: ' app ', sort: 'lastSynced', direction: 'desc', page: 3 })))
      .toEqual({ page: 3, limit: 20, orderBy: 'last_synced_at', direction: 'desc', managed: false, providerId: 'p1', type: 'MX', zone: 'example.com', source: 'api', search: 'app' });
    expect(toFilters(state({ scope: 'orphaned' })).status).toBe('orphaned');
    expect(toFilters(state({ scope: 'managed' })).managed).toBe(true);
  });
  it('counts filters and lists zones', () => {
    expect(activeFilterCount(state({ type: 'A', source: 'api' }))).toBe(2);
    expect(zonesOf([pub, lan, { id: 'x', name: 'x' }])).toEqual(['example.com', 'home.example.org']);
  });
  it('keeps hostname on and falls back to defaults', () => {
    expect(visibleColumns(undefined)).toContain('provider');
    expect(visibleColumns([{ id: 'type', visible: true }, { id: 'ttl', visible: false }])).toEqual(['hostname', 'type']);
  });
  it('words ranges and empty states', () => {
    expect(rangeText(2, 20, 45, 20)).toBe('Showing 21 to 40 of 45');
    expect(rangeText(1, 20, 0, 0)).toBe('No records');
    expect(emptyText(state({ scope: 'orphaned', providerId: 'p1', search: 'x' }), { p1: 'Public' })).toBe('No orphaned records on Public matching “x”.');
    expect(emptyText(state({ type: 'MX' }), {})).toBe('No MX records.');
  });
  it('says what an export contains', () => {
    expect(exportScopeText(state({ scope: 'managed', type: 'A', providerId: 'p1' }), { p1: 'Public' })).toBe('Downloads managed A records on Public.');
    expect(exportScopeText(state(), {})).toBe('Downloads records on every provider.');
  });
});

describe('form checks', () => {
  const targets = [{ providerId: 'p2', ttl: '30', proxied: false }];
  it('needs a name, content and a provider to add', () => {
    const e = validateForm(EMPTY_FORM, { mode: 'create', targets: [], providers: [pub] });
    expect(e.hostname).toBeTruthy();
    expect(e.content).toBeTruthy();
    expect(e.providers).toBeTruthy();
  });
  it('checks the TTL range and type support per provider', () => {
    const e = validateForm({ ...EMPTY_FORM, hostname: 'a.example.com', content: 'x', type: 'MX', priority: '10' }, { mode: 'create', targets, providers: [pub, lan] });
    expect(e['ttl:p2']).toMatch(/60 to 3600/);
    expect(e['type:p2']).toMatch(/does not support MX/);
  });
  it('requires the type-specific fields when adding', () => {
    const f = { ...EMPTY_FORM, hostname: 'a.example.com', content: 't.example.com', type: 'SRV' as const };
    const e = validateForm(f, { mode: 'create', targets: [{ providerId: 'p1', ttl: '300', proxied: false }], providers: [pub] });
    expect(Object.keys(e).sort()).toEqual(['port', 'priority', 'weight']);
    const caa = validateForm({ ...f, type: 'CAA', content: 'letsencrypt.org' }, { mode: 'create', targets: [{ providerId: 'p1', ttl: '300', proxied: false }], providers: [pub] });
    expect(caa.tag).toBeTruthy();
    expect(caa.flags).toBeUndefined();
  });
  it('rejects non-numbers and a zero port', () => {
    const e = validateForm({ ...formFromRecord(rec({ type: 'SRV' })), priority: 'x', port: '0', ttl: '1.5' }, { mode: 'edit' });
    expect(e.priority).toBeTruthy();
    expect(e.port).toBeTruthy();
    expect(e.ttl).toBeTruthy();
  });
});

describe('requests', () => {
  it('builds a create request, only sending per-provider overrides that differ', () => {
    const form = { ...EMPTY_FORM, hostname: 'app.example.com', content: 'proxy.example.com', type: 'CNAME' as const, comment: ' note ' };
    const body = buildCreate(form, [
      { providerId: 'p1', ttl: '1', proxied: true, hostname: 'app.example.com', content: 'proxy.example.com' },
      { providerId: 'p2', ttl: '300', proxied: true, hostname: 'app.home.example.org', content: 'proxy.home.example.org' },
    ]);
    expect(body.baseHostname).toBe('app.example.com');
    expect(body.preserved).toBeUndefined();
    expect(body.providers[0]).toMatchObject({ providerId: 'p1', ttl: 1, proxied: true, hostname: undefined, content: undefined, comment: 'note' });
    expect(body.providers[1]).toMatchObject({ providerId: 'p2', hostname: 'app.home.example.org', content: 'proxy.home.example.org' });
  });
  it('sends SRV and CAA fields and drops them for other types', () => {
    const t = [{ providerId: 'p1', ttl: '300', proxied: false }];
    const srv = buildCreate({ ...EMPTY_FORM, hostname: '_sip._tcp.example.com', content: 'sip.example.com', type: 'SRV', priority: '10', weight: '5', port: '5060', tag: 'ignored' }, t);
    expect(srv.providers[0]).toMatchObject({ priority: 10, weight: 5, port: 5060 });
    expect(srv.providers[0]?.tag).toBeUndefined();
    const caa = buildCreate({ ...EMPTY_FORM, hostname: 'example.com', content: 'letsencrypt.org', type: 'CAA', flags: '0', tag: 'issue' }, t);
    expect(caa.providers[0]).toMatchObject({ flags: 0, tag: 'issue' });
    const a = buildCreate({ ...EMPTY_FORM, hostname: 'a.example.com', content: '192.0.2.1', priority: '5' }, t);
    expect(a.providers[0]?.priority).toBeUndefined();
  });
  it('builds an update with only the changes', () => {
    const r = rec({ type: 'MX', content: 'mail.example.com', priority: 10 });
    const f = formFromRecord(r);
    expect(buildUpdate(r, f)).toEqual({});
    expect(buildUpdate(r, { ...f, ttl: '600', priority: '20' })).toEqual({ ttl: 600, priority: 20 });
    expect(buildUpdate(rec(), { ...formFromRecord(rec()), proxied: true, content: '192.0.2.11' })).toEqual({ content: '192.0.2.11', proxied: true });
    expect(buildUpdate(rec({ type: 'TXT', content: 'x' }), { ...formFromRecord(rec({ type: 'TXT', content: 'x' })), proxied: true })).toEqual({});
  });
});

describe('zones across providers', () => {
  it('moves the name and the target into the provider zone', () => {
    const r = resolveForProvider({ hostname: 'app.example.com', content: 'proxy.example.com', type: 'CNAME' }, lan, [pub, lan]);
    expect(r).toEqual({ hostname: 'app.home.example.org', content: 'proxy.home.example.org', hostnameConverted: true, contentConverted: true });
  });
  it('leaves other targets and the same zone alone', () => {
    expect(resolveForProvider({ hostname: 'app.example.com', content: 'elsewhere.net', type: 'CNAME' }, lan, [pub, lan]).contentConverted).toBe(false);
    expect(resolveForProvider({ hostname: 'app.example.com', content: '192.0.2.1', type: 'A' }, pub, [pub, lan]).hostnameConverted).toBe(false);
  });
});

describe('sentences', () => {
  it('describes results', () => {
    expect(createdSentence({ total: 3, created: 1, failed: 1, duplicates: 1 })).toBe('Created 1 record of 3, 1 already existed, 1 failed.');
    expect(syncSentence({ total: 10, updated: 0, errors: 0 })).toBe('Checked 10 records. All are already up to date.');
    expect(syncSentence({ total: 10, updated: 2, errors: 1 })).toMatch(/updated 2\. 1 record could not be synced/);
    expect(bulkDeleteSentence({ deleted: 2, failed: 0 })).toBe('Deleted 2 records.');
    expect(bulkDeleteSentence({ deleted: 1, failed: 2 })).toBe('Deleted 1 record. 2 could not be deleted.');
  });
});

describe('import', () => {
  it('accepts a bare list or an export file', () => {
    expect(parseImportText('[{"hostname":"a.example.com","type":"A","content":"192.0.2.1"}]')).toMatchObject({ ok: true });
    expect(parseImportText('{"records":[{"hostname":"a"}]}')).toMatchObject({ ok: true });
  });
  it('explains what is wrong', () => {
    expect(parseImportText('nope')).toMatchObject({ ok: false, error: expect.stringContaining('not valid JSON') });
    expect(parseImportText('{"a":1}')).toMatchObject({ ok: false });
    expect(parseImportText('[]')).toMatchObject({ ok: false });
    expect(parseImportText(JSON.stringify(Array.from({ length: 501 }, () => ({}))))).toMatchObject({ ok: false, error: expect.stringContaining('500') });
  });
});

describe('preserve', () => {
  it('refuses wildcards', () => {
    expect(canPreserve('*.example.com')).toBe(false);
    expect(canPreserve('app.example.com')).toBe(true);
  });
});

describe('export follows the view', () => {
  it('sends every list filter except paging and sort', () => {
    const f = exportFilters(state({ scope: 'orphaned', zone: 'example.com', source: 'api', search: ' app ', type: 'A', providerId: 'p1', page: 3 }));
    expect(f).toEqual({ status: 'orphaned', zone: 'example.com', source: 'api', search: 'app', type: 'A', providerId: 'p1' });
  });

  it('says what the file will hold', () => {
    expect(exportScopeText(state({ scope: 'orphaned', zone: 'example.com', source: 'api', search: 'app' }), {}))
      .toBe('Downloads orphaned records on every provider, in example.com, from the app or API, matching “app”.');
  });
});

describe('ownershipText', () => {
  it('only promises deletion for records made for containers', () => {
    expect(ownershipText(rec({ managed: true, ownership: 'created', source: 'traefik' })).detail).toMatch(/deletes the record when its name stops being used/);
    expect(ownershipText(rec({ managed: true, ownership: 'created', source: 'managed' })).detail).toMatch(/Clean-up never deletes it/);
  });
});
