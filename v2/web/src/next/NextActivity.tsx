/**
 * Activity: what changed and who signed in, grouped by day, plus the application's own log.
 * Admins only, same as the page it replaces.
 */
import { useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import { healthApi } from '../api/health';
import { securityApi } from '../api/security';
import { useAuthStore } from '../stores';
import { TopBar } from './NextLayout';
import { Empty } from './ui';
import { useToast } from './toast';
import { errorText } from './errorText';
import {
  auditEntry, entryJson, factRows, filterLog, groupByDay, initialOf, levelKind, parseLogLine, securityEntry,
  type Entry, type Kind, type LogLine,
} from './activityView';
import './activity.css';

const KC: Record<Kind, string> = { ok: 'var(--ok)', att: 'var(--att)', bad: 'var(--bad)', tun: 'var(--tun)', off: 'var(--off)' };
const PAGE = 50;
type Tab = 'changes' | 'sign' | 'app';

const ACTIONS: Array<[string, string]> = [
  ['all', 'Every action'], ['create', 'Created'], ['update', 'Changed'], ['delete', 'Deleted'],
  ['login', 'Signed in'], ['logout', 'Signed out'], ['sync', 'Syncs'], ['deploy', 'Deploys'],
];
const EVENTS: Array<[string, string]> = [
  ['all', 'Every event'], ['login_success', 'Sign-ins'], ['login_failure', 'Failed sign-ins'], ['logout', 'Sign-outs'],
  ['session_revoked', 'Revoked sessions'], ['oidc_success', 'SSO sign-ins'], ['oidc_failure', 'Failed SSO sign-ins'],
  ['password_change', 'Password changes'], ['token_rejected', 'Rejected tokens'],
];
const RESULTS: Array<[string, string]> = [['all', 'Any result'], ['true', 'Worked'], ['false', 'Failed']];
const LEVELS: Array<[string, string]> = [['all', 'Every level'], ['trace', 'Trace'], ['debug', 'Debug'], ['info', 'Info'], ['warn', 'Warnings'], ['error', 'Errors']];

export function NextActivity() {
  const { user } = useAuthStore();
  if (user?.role !== 'admin') {
    return (
      <>
        <TopBar crumb="Automation" title="Activity" subtitle="Only admins can see what changed and who signed in." />
        <main className="page"><div className="card"><Empty title="Activity is for admins" body="Ask an admin if you need to know who changed something." /></div></main>
      </>
    );
  }
  return <ActivityBody />;
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]> }) {
  return (
    <select className="sel ac-sel" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

function ActivityBody() {
  const [tab, setTab] = useState<Tab>('changes');
  const [action, setAction] = useState('all');
  const [event, setEvent] = useState('all');
  const [result, setResult] = useState('all');
  const [selected, setSelected] = useState<string | null>(null);

  const audit = useInfiniteQuery({
    queryKey: ['next', 'activity', 'audit', action],
    enabled: tab === 'changes',
    initialPageParam: 1,
    queryFn: ({ pageParam }) => healthApi.getAuditLogs({ page: pageParam, limit: PAGE, action: action === 'all' ? undefined : action }),
    getNextPageParam: (last) => (last.pagination.page < last.pagination.totalPages ? last.pagination.page + 1 : undefined),
    refetchInterval: 30_000,
  });
  const security = useInfiniteQuery({
    queryKey: ['next', 'activity', 'security', event, result],
    enabled: tab === 'sign',
    initialPageParam: 1,
    queryFn: ({ pageParam }) => securityApi.getSecurityLogs({
      page: pageParam, limit: PAGE,
      eventType: event === 'all' ? undefined : event,
      success: result === 'all' ? undefined : result,
    }),
    getNextPageParam: (last) => (last.pagination.page < last.pagination.totalPages ? last.pagination.page + 1 : undefined),
    refetchInterval: 30_000,
  });

  const q = tab === 'sign' ? security : audit;
  const entries: Entry[] = useMemo(() => {
    const seen = new Set<string>();
    const out: Entry[] = [];
    if (tab === 'changes') {
      for (const p of audit.data?.pages ?? []) for (const l of p.logs) if (!seen.has(l.id)) { seen.add(l.id); out.push(auditEntry(l)); }
    } else if (tab === 'sign') {
      for (const p of security.data?.pages ?? []) for (const l of p.logs) if (!seen.has(l.id)) { seen.add(l.id); out.push(securityEntry(l)); }
    }
    return out;
  }, [tab, audit.data, security.data]);
  const groups = useMemo(() => groupByDay(entries), [entries]);
  const current = entries.find((e) => e.id === selected) ?? entries[0] ?? null;
  const total = q.data?.pages[0]?.pagination.total ?? 0;

  const subtitle = tab === 'app'
    ? 'What TrafegoDNS itself is logging right now.'
    : 'Every change, who or what made it, and who signed in.';

  return (
    <>
      <TopBar crumb="Automation" title="Activity" subtitle={subtitle} />
      <main className="page">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
          <section aria-label="Activity" className="card" style={{ flex: '999 1 620px', minWidth: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, padding: 10, borderBottom: '1px solid var(--line2)' }}>
              {([['changes', 'Changes'], ['sign', 'Sign-ins'], ['app', 'Application log']] as const).map(([k, l]) => (
                <button key={k} type="button" className={tab === k ? 'tab on' : 'tab'} aria-pressed={tab === k} onClick={() => { setTab(k); setSelected(null); }}>{l}</button>
              ))}
              {tab === 'changes' && (
                <span style={{ marginLeft: 'auto' }}><Select label="Filter by action" value={action} onChange={(v) => { setAction(v); setSelected(null); }} options={ACTIONS} /></span>
              )}
              {tab === 'sign' && (
                <span style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <Select label="Filter by event" value={event} onChange={(v) => { setEvent(v); setSelected(null); }} options={EVENTS} />
                  <Select label="Filter by result" value={result} onChange={(v) => { setResult(v); setSelected(null); }} options={RESULTS} />
                </span>
              )}
            </div>

            {tab === 'app' ? <AppLog /> : (
              <>
                {q.isLoading && (
                  <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
                    {Array.from({ length: 6 }, (_, i) => <div key={i} className="skel" style={{ width: `${70 - i * 6}%`, height: 16 }} />)}
                  </div>
                )}
                {q.isError && <div className="note bad" role="alert" style={{ margin: 16 }}>Couldn’t load activity: {errorText(q.error)}</div>}
                {!q.isLoading && !q.isError && entries.length === 0 && (
                  <p className="muted" style={{ padding: '20px 18px' }}>
                    {tab === 'changes' ? (action === 'all' ? 'Nothing has changed yet.' : 'No changes match this filter.') : 'No sign-in events match.'}
                  </p>
                )}
                <ol style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                  {groups.map((g) => (
                    <li key={g.key}>
                      <div style={{ padding: '16px 18px 6px', display: 'flex', gap: 8, alignItems: 'baseline' }}>
                        <h2 style={{ fontSize: 15 }}>{g.label}</h2><span className="faint" style={{ fontSize: 13 }}>{g.sub}</span>
                      </div>
                      <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                        {g.items.map((e) => (
                          <li key={e.id}>
                            <button type="button" className="ac-item" aria-current={e.id === current?.id} onClick={() => setSelected(e.id)}>
                              <span className="faint" style={{ width: 42, flexShrink: 0, paddingTop: 3 }}>{format(e.at, 'HH:mm')}</span>
                              <span className={e.auto ? 'ac-av auto' : 'ac-av'} aria-hidden="true">{e.auto ? 'T' : initialOf(e.actor)}</span>
                              <span style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: 1, minWidth: 0 }}>
                                <span style={{ lineHeight: 1.45 }}>{e.say}</span>
                                <span className="faint" style={{ fontSize: 13 }}>{e.meta}</span>
                              </span>
                              <span className="dot" style={{ background: KC[e.kind], marginTop: 8 }} title={e.kind} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ol>
                {entries.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 18px', borderTop: '1px solid var(--line2)' }}>
                    <span className="faint" style={{ fontSize: 13, flex: 1 }}>Showing {entries.length} of {total}. Newest first.</span>
                    {q.hasNextPage && (
                      <button type="button" className="btn" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                        {q.isFetchingNextPage ? 'Loading' : 'Load older'}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </section>

          {tab !== 'app' && current && <Detail e={current} />}
        </div>
      </main>
    </>
  );
}

function Detail({ e }: { e: Entry }) {
  const toast = useToast();
  const facts = factRows(e.details);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(entryJson(e));
      toast.push('Copied as JSON');
    } catch {
      toast.push('Couldn’t copy. Your browser blocked clipboard access.', true);
    }
  };
  return (
    <aside aria-label="Selected entry" className="card" style={{ flex: '1 1 380px', maxWidth: 540, boxSizing: 'border-box', padding: 22, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <div className="faint" style={{ fontSize: 13 }}>{format(e.at, 'EEEE d MMMM yyyy, HH:mm:ss')}</div>
        <div style={{ fontSize: 18, fontWeight: 600, letterSpacing: '-0.02em', marginTop: 4, lineHeight: 1.35 }}>{e.say}</div>
      </div>
      {e.note && <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>{e.note}</p>}
      {e.diff.length > 0 && (
        <div className="inner" style={{ padding: 4 }}>
          <table className="tbl" style={{ fontSize: 13 }}>
            <thead><tr><th scope="col">What</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
            <tbody>
              {e.diff.map((d) => (
                <tr key={d.field}><td style={{ padding: '9px 12px' }}>{d.field}</td><td className="faint" style={{ padding: '9px 12px' }}>{d.before}</td><td style={{ padding: '9px 12px' }}>{d.after}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <dl className="ac-kv">
        <dt>Who</dt><dd>{e.auto ? 'TrafegoDNS, on its own' : e.actor}</dd>
        <dt>From</dt><dd>{e.from}</dd>
        <dt>What</dt><dd>{e.what}</dd>
        {facts.map((f) => (<FactRow key={f.k} k={f.k} v={f.v} />))}
      </dl>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {e.href && <a className="btn p" href={e.href}>{e.open}</a>}
        <button type="button" className="btn" onClick={() => void copy()}>Copy as JSON</button>
      </div>
    </aside>
  );
}

function FactRow({ k, v }: { k: string; v: string }) {
  return (<><dt>{k}</dt><dd>{v}</dd></>);
}

function AppLog() {
  const [paused, setPaused] = useState(false);
  const [level, setLevel] = useState('all');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const logs = useQuery({
    queryKey: ['next', 'activity', 'app'],
    queryFn: () => healthApi.getApplicationLogs({ lines: 500 }),
    refetchInterval: paused ? false : 2000,
  });
  const lines: LogLine[] = useMemo(() => (logs.data?.logs ?? []).map(parseLogLine).reverse(), [logs.data]);
  const shown = useMemo(() => filterLog(lines, level, search), [lines, level, search]);

  const download = () => {
    const blob = new Blob([[...shown].reverse().map((l) => l.raw).join('\n')], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trafegodns-logs-${new Date().toISOString().split('T')[0]}.log`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', padding: 12 }}>
        <Select label="Filter by level" value={level} onChange={setLevel} options={LEVELS} />
        <label className="search" style={{ flex: '1 1 200px' }}>
          <span style={{ position: 'absolute', left: -9999 }}>Search the log</span>
          <input type="search" placeholder="Search the log" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <button type="button" className="btn" aria-pressed={paused} onClick={() => setPaused(!paused)}>{paused ? 'Resume' : 'Pause'}</button>
        <button type="button" className="btn" onClick={() => void logs.refetch()}>Refresh</button>
        <button type="button" className="btn" disabled={shown.length === 0} onClick={download}>Download</button>
      </div>
      {logs.isError && <div className="note bad" role="alert" style={{ margin: '0 12px 12px' }}>Couldn’t load the log: {errorText(logs.error)}</div>}
      {logs.isLoading && <div style={{ padding: 18 }}><div className="skel" style={{ width: '60%', height: 16 }} /></div>}
      {!logs.isLoading && !logs.isError && shown.length === 0 && <p className="muted" style={{ padding: '8px 18px 20px' }}>{lines.length === 0 ? 'The log is empty.' : 'No lines match.'}</p>}
      <div className="ac-log">
        {shown.map((l, i) => {
          const rich = !!l.context || !!l.error;
          const head = (
            <>
              <span className="faint" style={{ width: 64, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>{l.at ? format(l.at, 'HH:mm:ss') : ''}</span>
              <span className="st" style={{ width: 56, flexShrink: 0 }}><span className="dot" style={{ background: KC[levelKind(l.level)] }} />{l.level}</span>
              {l.service && <span className="faint" style={{ flexShrink: 0 }}>{l.service}</span>}
              <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{l.message}</span>
            </>
          );
          return (
            <div key={`${l.raw}-${i}`}>
              {rich
                ? <button type="button" className="ac-line" aria-expanded={open === l.raw} onClick={() => setOpen(open === l.raw ? null : l.raw)}>{head}</button>
                : <div className="ac-line">{head}</div>}
              {open === l.raw && (
                <div className="ac-ctx">
                  {l.context && Object.entries(l.context).map(([k, v]) => (
                    <FactRow key={k} k={k} v={typeof v === 'string' ? v : JSON.stringify(v)} />
                  ))}
                  {l.error?.message && <FactRow k="Error" v={l.error.message} />}
                  {l.error?.type && <FactRow k="Type" v={l.error.type} />}
                  {l.error?.stack && <pre className="ac-stack">{l.error.stack}</pre>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="faint" style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '12px 18px', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
        <span>{shown.length} of {lines.length} lines, newest first{level !== 'all' ? `, ${level} only` : ''}{search ? `, matching “${search}”` : ''}</span>
        <span>{paused ? 'Paused' : 'Updating every 2 seconds'}</span>
      </div>
    </>
  );
}
