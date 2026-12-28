/**
 * Records: every DNS record TrafegoDNS knows about across providers. Filter, sort, select one to
 * see who owns it and what can be done, add and edit records, import, export and sync.
 */
import { useEffect, useMemo, useState } from 'react';
import { urlParam } from './urlParam';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dnsApi, type DNSRecord } from '../api/dns';
import { providersApi } from '../api/providers';
import { settingsApi } from '../api/settings';
import { preservedHostnamesApi } from '../api/preservedHostnames';
import { preferencesApi, DEFAULT_DNS_TABLE_PREFERENCES, type TableViewPreference } from '../api/preferences';
import { useAuthStore } from '../stores';
import { TopBar } from './NextLayout';
import { Confirm, Dialog, Empty, Toggle } from './ui';
import { useToast } from './toast';
import { errorText } from './errorText';
import { SYNC_KEY } from './keys';
import { RecordDialog } from './recordsForm';
import { ImportDialog, SyncDialog } from './recordsImport';
import { RecordDetail } from './recordsDetail';
import {
  COLUMNS, RECORD_TYPES, SOURCES, activeFilterCount, bulkDeleteSentence, emptyText, exportFileName, exportScopeText,
  graceRemaining, plural, providerMono, rangeText, recordState, toFilters, ttlShort, visibleColumns, zonesOf,
  type ListState, type ProviderInfo, type Scope, type SortId,
} from './recordsLogic';

const TONE: Record<string, string> = { ok: 'var(--ok)', att: 'var(--att)', bad: 'var(--bad)', off: 'var(--off)' };
const PREF_KEY = 'dns_records_view';
const START: ListState = {
  scope: 'all', providerId: 'all', type: 'all', zone: 'all', source: 'all', search: '',
  sort: 'hostname', direction: 'asc', page: 1, limit: 20,
};

function when(iso: string | undefined): string {
  return iso ? new Date(iso).toLocaleString() : 'Never';
}

export function NextRecords() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuthStore();
  const canWrite = user?.role !== 'readonly';

  const [list, setList] = useState<ListState>(() => ({ ...START, search: urlParam('q') }));
  const [searchText, setSearchText] = useState(() => urlParam('q'));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [formFor, setFormFor] = useState<DNSRecord | 'new' | null>(null);
  const [toDelete, setToDelete] = useState<DNSRecord | null>(null);
  const [bulk, setBulk] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [syncResult, setSyncResult] = useState<Awaited<ReturnType<typeof dnsApi.syncRecords>> | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  /** Change a filter, sort or page size: back to the first page, nothing ticked. */
  const change = (patch: Partial<ListState>) => {
    setList((l) => ({ ...l, page: 1, ...patch }));
    setTicked(new Set());
  };
  const goTo = (page: number) => {
    setList((l) => ({ ...l, page }));
    setTicked(new Set());
  };

  useEffect(() => {
    const t = setTimeout(() => {
      setList((l) => (l.search === searchText ? l : { ...l, page: 1, search: searchText }));
      setTicked(new Set());
    }, 300);
    return () => clearTimeout(t);
  }, [searchText]);

  const providersQ = useQuery({ queryKey: ['next', 'records-providers'], queryFn: () => providersApi.listProviders(), staleTime: 60_000 });
  const providers: ProviderInfo[] = useMemo(() => providersQ.data ?? [], [providersQ.data]);
  const providerById = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  const providerNames = useMemo(() => Object.fromEntries(providers.map((p) => [p.id, p.name])), [providers]);
  const zones = useMemo(() => zonesOf(providers), [providers]);

  const graceQ = useQuery({
    queryKey: ['next', 'cleanup-grace'],
    queryFn: async () => {
      try { return Number((await settingsApi.getSetting('cleanup_grace_period')).value) || 15; } catch { return 15; }
    },
    staleTime: 5 * 60_000,
  });
  const grace = graceQ.data ?? 15;

  // The column choice is saved under the same preference the current UI uses, so both agree.
  const prefsQ = useQuery({
    queryKey: ['next', 'records-columns'],
    queryFn: async (): Promise<TableViewPreference | null> => {
      try { return (await preferencesApi.getPreference<TableViewPreference>(PREF_KEY))?.value ?? null; } catch { return null; }
    },
    staleTime: 5 * 60_000,
  });
  const savePrefs = useMutation({
    mutationFn: (p: TableViewPreference | null) => (p ? preferencesApi.updatePreference(PREF_KEY, p).then(() => undefined) : preferencesApi.deletePreference(PREF_KEY)),
    onSuccess: (_d, p) => qc.setQueryData(['next', 'records-columns'], p),
    onError: (e) => toast.push(errorText(e, 'Could not save your column choice.'), true),
  });
  const cols = visibleColumns(prefsQ.data?.columns);

  const filters = useMemo(() => toFilters(list), [list]);
  const recordsQ = useQuery({
    queryKey: ['next', 'records', filters],
    queryFn: () => dnsApi.listRecords(filters),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const totalQ = useQuery({ queryKey: ['next', 'records-count', 'all'], queryFn: () => dnsApi.listRecords({ limit: 1 }), refetchInterval: 30_000 });
  const unmanagedQ = useQuery({ queryKey: ['next', 'records-count', 'unmanaged'], queryFn: () => dnsApi.listRecords({ limit: 1, managed: false }), refetchInterval: 30_000 });
  const orphanQ = useQuery({ queryKey: ['next', 'records-count', 'orphaned'], queryFn: () => dnsApi.listRecords({ limit: 1, status: 'orphaned' }), refetchInterval: 30_000 });

  const total = totalQ.data?.pagination.total;
  const unmanaged = unmanagedQ.data?.pagination.total;
  const orphaned = orphanQ.data?.pagination.total;
  const managed = total !== undefined && unmanaged !== undefined ? total - unmanaged : undefined;

  const records = recordsQ.data?.records ?? [];
  const pageInfo = recordsQ.data?.pagination;
  const current = records.find((r) => r.id === selectedId) ?? records[0] ?? null;
  const filtered = activeFilterCount(list) > 0 || list.search.trim() !== '' || list.scope !== 'all';

  const refresh = () => qc.invalidateQueries({ queryKey: ['next'] });

  const sync = useMutation({
    mutationKey: SYNC_KEY,
    mutationFn: () => dnsApi.syncRecords(list.providerId !== 'all' ? list.providerId : undefined),
    onSuccess: (r) => { setSyncResult(r); },
    onError: (e) => toast.push(errorText(e, 'Sync did not run. Check that the provider is reachable.'), true),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => dnsApi.deleteRecord(id),
    onSuccess: () => { toast.push('Record deleted'); setToDelete(null); },
    onError: (e) => { toast.push(errorText(e, 'The record was not deleted.'), true); setToDelete(null); },
    onSettled: refresh,
  });
  const removeMany = useMutation({
    mutationFn: (ids: string[]) => dnsApi.bulkDeleteRecords(ids),
    onSuccess: (r) => { toast.push(bulkDeleteSentence(r), r.failed > 0); setTicked(new Set()); setBulk(false); },
    onError: (e) => { toast.push(errorText(e, 'The records were not deleted.'), true); setBulk(false); },
    onSettled: refresh,
  });
  const extend = useMutation({
    mutationFn: ({ id, minutes }: { id: string; minutes: number }) => dnsApi.extendGracePeriod(id, minutes),
    onSuccess: () => toast.push('Grace period extended'),
    onError: (e) => toast.push(errorText(e, 'The grace period was not extended.'), true),
    onSettled: refresh,
  });
  const preserve = useMutation({
    mutationFn: (hostname: string) => preservedHostnamesApi.create({ hostname, reason: 'Preserved from the Records screen' }),
    onSuccess: () => toast.push('Name preserved'),
    onError: (e) => toast.push(errorText(e, 'The name was not preserved.'), true),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['preserved-hostnames'] }); return refresh(); },
  });
  const setManaged = useMutation({
    mutationFn: ({ id, managed: m }: { id: string; managed: boolean }) => dnsApi.setManaged(id, m),
    onSuccess: (_d, v) => toast.push(v.managed ? 'Record is now managed' : 'Record released'),
    onError: (e) => toast.push(errorText(e, 'Ownership was not changed.'), true),
    onSettled: refresh,
  });
  const busy = extend.isPending || preserve.isPending || setManaged.isPending;

  const download = useMutation({
    mutationFn: async (format: 'json' | 'csv') => {
      const args = {
        format,
        providerId: list.providerId !== 'all' ? list.providerId : undefined,
        type: list.type !== 'all' ? (list.type as DNSRecord['type']) : undefined,
        managed: list.scope === 'managed' ? true : list.scope === 'unmanaged' ? false : undefined,
      };
      const data = await dnsApi.exportRecords(args);
      const text = format === 'csv' ? (data as string) : JSON.stringify(data, null, 2);
      const url = URL.createObjectURL(new Blob([text], { type: format === 'csv' ? 'text/csv' : 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = exportFileName(format, new Date());
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    onSuccess: () => { toast.push('Export downloaded'); setExporting(false); },
    onError: () => toast.push('The export did not download. Check your connection and try again.', true),
  });

  const sortBy = (id: SortId) => change(list.sort === id
    ? { direction: list.direction === 'asc' ? 'desc' : 'asc' }
    : { sort: id, direction: 'asc' });
  const toggleColumn = (id: string, on: boolean) => {
    const next = COLUMNS.map((c) => c.id).filter((c) => (c === id ? on : cols.includes(c)));
    const base = prefsQ.data ?? DEFAULT_DNS_TABLE_PREFERENCES;
    const columns = [
      { id: 'select', visible: true },
      ...COLUMNS.map((c) => ({ id: c.id, visible: next.includes(c.id) })),
      { id: 'actions', visible: true },
    ];
    savePrefs.mutate({ ...base, columns, columnOrder: columns.map((c) => c.id) });
  };

  const allTicked = records.length > 0 && records.every((r) => ticked.has(r.id));
  const tickAll = () => setTicked(allTicked ? new Set() : new Set(records.map((r) => r.id)));
  const tick = (id: string) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const subtitle = totalQ.isError
    ? 'Couldn’t load records. TrafegoDNS may be restarting; this page tries again every 30 seconds.'
    : total === undefined
      ? 'Loading records'
      : `${plural(total, 'record')} across ${plural(providers.length, 'provider')}.${sync.isPending ? ' Syncing now.' : ''}`;

  const tabs: Array<[Scope, string, number | undefined]> = [
    ['all', 'All', total], ['managed', 'Managed', managed], ['unmanaged', 'Unmanaged', unmanaged], ['orphaned', 'Orphaned', orphaned],
  ];
  const stats = [
    { label: 'Managed', value: managed, sub: 'Kept in sync by TrafegoDNS', c: TONE.ok },
    { label: 'Unmanaged', value: unmanaged, sub: unmanaged ? 'Seen at providers, never changed' : 'Nothing left alone', c: TONE.off },
    { label: 'Orphaned', value: orphaned, sub: orphaned ? `Deleted after ${grace} min unless extended` : 'Nothing waiting to be deleted', c: TONE.att },
  ];
  const ticks = records.filter((r) => ticked.has(r.id));

  return (
    <>
      <TopBar crumb="DNS" title="Records" subtitle={subtitle}>
        <label className="search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span style={{ position: 'absolute', left: -9999 }}>Search names and content</span>
          <input type="search" placeholder="Search names and content" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
        </label>
        <button type="button" className="btn" onClick={() => setExporting(true)}>Export</button>
        {canWrite && <button type="button" className="btn" onClick={() => setImporting(true)}>Import</button>}
        {canWrite && (
          <button type="button" className="btn" disabled={sync.isPending} onClick={() => sync.mutate()}
            title={list.providerId !== 'all' ? `Syncs ${providerNames[list.providerId] ?? 'the chosen provider'} only` : 'Syncs every provider'}>
            {sync.isPending ? 'Syncing' : list.providerId !== 'all' ? 'Sync this provider' : 'Sync now'}
          </button>
        )}
        {canWrite && <button type="button" className="btn p" onClick={() => setFormFor('new')}>Add record</button>}
      </TopBar>

      <main className="page">
        <section aria-label="Summary" className="card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', overflow: 'hidden' }}>
          {stats.map((k) => (
            <div key={k.label} style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 4, borderRight: '1px solid var(--line2)' }}>
              <span className="muted st" style={{ fontSize: 13 }}><span className="dot" style={{ background: k.c }} />{k.label}</span>
              <span style={{ fontSize: 26, fontWeight: 600, letterSpacing: '-0.03em' }}>{k.value ?? '–'}</span>
              <span className="faint" style={{ fontSize: 12 }}>{k.value === undefined ? ' ' : k.sub}</span>
            </div>
          ))}
        </section>

        {(orphaned ?? 0) > 0 && list.scope !== 'orphaned' && (
          <div className="note att" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, justifyContent: 'space-between' }}>
            <span>
              {plural(orphaned ?? 0, 'orphaned record')} no longer {orphaned === 1 ? 'has' : 'have'} a container asking for {orphaned === 1 ? 'it' : 'them'}. Managed ones are deleted when the {grace} minute grace period ends.
            </span>
            <button type="button" className="btn sm" onClick={() => change({ scope: 'orphaned' })}>Show orphaned</button>
          </div>
        )}
        {sync.isError && <div className="note bad" role="alert">Sync didn’t run: {errorText(sync.error)}</div>}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
          <section aria-label="Records" className="card" style={{ flex: '999 1 620px', minWidth: 0, overflow: 'hidden' }}>
            <div role="group" aria-label="Show" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, padding: 10 }}>
              {tabs.map(([k, l, n]) => (
                <button key={k} type="button" className={list.scope === k ? 'tab on' : 'tab'} aria-pressed={list.scope === k} onClick={() => change({ scope: k })}>
                  {l}<span className="n">{n ?? '–'}</span>
                </button>
              ))}
              <button type="button" className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => setColumnsOpen(true)}>Columns</button>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, padding: '0 10px 12px', alignItems: 'flex-end' }}>
              <FilterSelect label="Provider" value={list.providerId} onChange={(v) => change({ providerId: v })}
                options={[['all', 'All providers'], ...providers.map((p) => [p.id, p.name] as [string, string])]} />
              <FilterSelect label="Type" value={list.type} onChange={(v) => change({ type: v })}
                options={[['all', 'All types'], ...RECORD_TYPES.map((t) => [t.value, t.value] as [string, string])]} />
              <FilterSelect label="Zone" value={list.zone} onChange={(v) => change({ zone: v })}
                options={[['all', 'All zones'], ...zones.map((z) => [z, z] as [string, string])]} />
              <FilterSelect label="Source" value={list.source} onChange={(v) => change({ source: v })}
                options={[['all', 'All sources'], ...SOURCES.map((s) => [s, s[0]?.toUpperCase() + s.slice(1)] as [string, string])]} />
              {filtered && (
                <button type="button" className="btn sm" onClick={() => { setSearchText(''); change({ ...START, sort: list.sort, direction: list.direction, limit: list.limit }); }}>
                  Clear filters
                </button>
              )}
            </div>

            {ticked.size > 0 && canWrite && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '10px 16px', borderTop: '1px solid var(--line2)', background: 'var(--sel)' }}>
                <span style={{ fontWeight: 500 }}>{ticked.size} selected</span>
                <button type="button" className="btn sm danger" onClick={() => setBulk(true)}>Delete selected</button>
                <button type="button" className="btn sm" onClick={() => setTicked(new Set())}>Clear selection</button>
              </div>
            )}

            <div style={{ overflowX: 'auto' }}>
              <table className="tbl" style={{ minWidth: 560 }}>
                <thead>
                  <tr>
                    {canWrite && (
                      <th scope="col" style={{ width: 40, paddingRight: 0 }}>
                        <input type="checkbox" aria-label="Select all records on this page" checked={allTicked} onChange={tickAll} style={{ width: 16, height: 16 }} />
                      </th>
                    )}
                    {COLUMNS.filter((c) => cols.includes(c.id)).map((c) => (
                      <th key={c.id} scope="col" aria-sort={c.sort && list.sort === c.sort ? (list.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
                        {c.sort ? (
                          <button type="button" onClick={() => sortBy(c.sort as SortId)} style={{ all: 'unset', cursor: 'pointer', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                            {c.label}
                            <span aria-hidden="true" style={{ opacity: list.sort === c.sort ? 1 : 0.35 }}>{list.sort === c.sort ? (list.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
                          </button>
                        ) : c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {recordsQ.isLoading && Array.from({ length: 6 }, (_, i) => (
                    <tr key={i}>{canWrite && <td />}{cols.map((c) => <td key={c}><div className="skel" style={{ width: c === 'hostname' ? 180 : 70 }} /></td>)}</tr>
                  ))}
                  {records.map((r) => {
                    const st = recordState(r, grace, now);
                    const g = r.status === 'orphaned' ? graceRemaining(r.orphanedAt, grace, now) : null;
                    const p = providerById.get(r.providerId);
                    return (
                      <tr key={r.id} className={r.id === current?.id ? 'row sel' : 'row'} onClick={() => setSelectedId(r.id)}>
                        {canWrite && (
                          <td style={{ paddingRight: 0 }} onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" aria-label={`Select ${r.hostname} (${r.type})`} checked={ticked.has(r.id)} onChange={() => tick(r.id)} style={{ width: 16, height: 16 }} />
                          </td>
                        )}
                        {cols.map((c) => (
                          <td key={c} style={c === 'content' ? { wordBreak: 'break-all', maxWidth: 260 } : undefined}>
                            {c === 'hostname' && (
                              <button type="button" onClick={() => setSelectedId(r.id)} aria-pressed={r.id === current?.id} style={{ all: 'unset', cursor: 'pointer', fontWeight: 500, wordBreak: 'break-all' }}>
                                {r.hostname}
                              </button>
                            )}
                            {c === 'type' && <span className="pill off">{r.type}</span>}
                            {c === 'content' && <span title={r.content}>{r.content}</span>}
                            {c === 'ttl' && <span title={`${r.ttl} seconds`}>{ttlShort(r.ttl)}</span>}
                            {c === 'proxied' && (p?.features?.proxied && ['A', 'AAAA', 'CNAME'].includes(r.type) ? (r.proxied ? 'Yes' : 'No') : <span className="faint">n/a</span>)}
                            {c === 'status' && <span className="st"><span className="dot" style={{ background: TONE[st.tone] }} />{g ? `Orphaned, ${g.text.toLowerCase()}` : st.label}</span>}
                            {c === 'provider' && <span className="prov"><span className="mono">{providerMono(p)}</span>{p?.name ?? 'Unknown'}</span>}
                            {c === 'managed' && (r.managed ? 'Managed' : 'Unmanaged')}
                            {c === 'source' && <span className="muted">{r.source}</span>}
                            {c === 'lastSynced' && <span className="muted">{when(r.lastSyncedAt)}</span>}
                            {c === 'created' && <span className="muted">{when(r.createdAt)}</span>}
                            {c === 'updated' && <span className="muted">{when(r.updatedAt)}</span>}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {recordsQ.isError && <p className="muted" style={{ padding: '20px 16px' }}>Couldn’t load records: {errorText(recordsQ.error)}</p>}
              {!recordsQ.isLoading && !recordsQ.isError && records.length === 0 && (
                filtered
                  ? <p className="muted" style={{ padding: '20px 16px' }}>{emptyText(list, providerNames)}</p>
                  : <Empty title="No records yet" body="Records appear here after the first sync, or once you add one."
                      action={canWrite ? <button type="button" className="btn p" onClick={() => setFormFor('new')}>Add record</button> : undefined} />
              )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '12px 16px', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
              <span className="faint">{pageInfo ? rangeText(pageInfo.page, pageInfo.limit, pageInfo.total, records.length) : ' '}</span>
              <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <label className="faint" htmlFor="rec-size">Per page</label>
                <select id="rec-size" className="sel" style={{ width: 'auto', minHeight: 30 }} value={list.limit} onChange={(e) => change({ limit: Number(e.target.value) })}>
                  {[20, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
                <button type="button" className="btn sm" disabled={!pageInfo || pageInfo.page <= 1} onClick={() => goTo(list.page - 1)}>Previous</button>
                <span className="faint">{pageInfo ? `Page ${pageInfo.page} of ${Math.max(pageInfo.totalPages, 1)}` : ''}</span>
                <button type="button" className="btn sm" disabled={!pageInfo || pageInfo.page >= pageInfo.totalPages} onClick={() => goTo(list.page + 1)}>Next</button>
              </span>
            </div>
          </section>

          {current && (
            <RecordDetail
              record={current}
              provider={providerById.get(current.providerId)}
              graceMinutes={grace}
              now={now}
              canWrite={canWrite}
              actions={{
                busy,
                onEdit: () => setFormFor(current),
                onDelete: () => setToDelete(current),
                onExtend: (minutes) => extend.mutate({ id: current.id, minutes }),
                onPreserve: () => preserve.mutate(current.hostname),
                onManaged: (m) => setManaged.mutate({ id: current.id, managed: m }),
              }}
            />
          )}
        </div>
      </main>

      <RecordDialog key={formFor === 'new' ? 'new' : formFor?.id ?? 'none'} open={formFor !== null} record={formFor === 'new' ? null : formFor} providers={providers} onClose={() => setFormFor(null)} />
      <ImportDialog open={importing} providers={providers} onClose={() => setImporting(false)} />
      <SyncDialog result={syncResult} onClose={() => setSyncResult(null)} />

      <Confirm open={!!toDelete} danger busy={remove.isPending} title="Delete this record?" confirm="Delete record"
        onClose={() => setToDelete(null)} onConfirm={() => toDelete && remove.mutate(toDelete.id)}
        body={toDelete && <>The {toDelete.type} record for <strong>{toDelete.hostname}</strong> is removed from TrafegoDNS and from {providerNames[toDelete.providerId] ?? 'the provider'}. This can’t be undone.</>} />
      <Confirm open={bulk} danger busy={removeMany.isPending} title={`Delete ${plural(ticked.size, 'record')}?`} confirm={`Delete ${plural(ticked.size, 'record')}`}
        onClose={() => setBulk(false)} onConfirm={() => removeMany.mutate([...ticked])}
        body={
          <>
            <p>These records are removed from TrafegoDNS and from their providers. This can’t be undone.</p>
            <ul style={{ margin: '10px 0 0', paddingLeft: 18, maxHeight: 160, overflow: 'auto' }}>
              {ticks.slice(0, 10).map((r) => <li key={r.id} style={{ wordBreak: 'break-all' }}>{r.hostname} ({r.type})</li>)}
              {ticked.size > 10 && <li>and {ticked.size - 10} more</li>}
            </ul>
          </>
        } />

      <Dialog open={exporting} title="Export records" subtitle={exportScopeText(list, providerNames)} onClose={() => setExporting(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setExporting(false)}>Cancel</button>
            <button type="button" className="btn" disabled={download.isPending} onClick={() => download.mutate('csv')}>Download CSV</button>
            <button type="button" className="btn p" disabled={download.isPending} onClick={() => download.mutate('json')}>Download JSON</button>
          </>
        }>
        <p className="muted" style={{ lineHeight: 1.5 }}>
          The export follows the provider, type and ownership you have chosen. JSON files can be imported again.
        </p>
      </Dialog>

      <Dialog open={columnsOpen} title="Columns" subtitle="Choose what the table shows. This is saved to your account." onClose={() => setColumnsOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => savePrefs.mutate(null)}>Reset to default</button>
            <button type="button" className="btn p" onClick={() => setColumnsOpen(false)}>Done</button>
          </>
        }>
        {COLUMNS.map((c) => (
          <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 12, cursor: c.id === 'hostname' ? 'default' : 'pointer' }}>
            <Toggle checked={cols.includes(c.id)} disabled={c.id === 'hostname'} label={c.label} onChange={(v) => toggleColumn(c.id, v)} />
            <span>{c.label}</span>
          </label>
        ))}
      </Dialog>
    </>
  );
}

function FilterSelect({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]>;
}) {
  const id = `rec-f-${label.toLowerCase()}`;
  return (
    <div className="fld" style={{ minWidth: 130, flex: '0 1 170px' }}>
      <label htmlFor={id} className="faint" style={{ fontWeight: 400, fontSize: 12 }}>{label}</label>
      <select id={id} className="sel" style={{ minHeight: 34 }} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}
