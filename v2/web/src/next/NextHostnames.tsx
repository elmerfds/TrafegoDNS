/**
 * Hostnames: every name TrafegoDNS saw, where it went, and why. Selecting one shows the
 * route it took through your rules and what public DNS answers for it right now.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { urlParam } from './urlParam';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNowStrict } from 'date-fns';
import { isAxiosError } from 'axios';
import { hostnamesApi, type PublicDnsReport, type PublicVerdict } from '../api/hostnames';
import { useAuthStore } from '../stores';
import { describeHostname, providerName, type Group, type HostnameView, type Kind, type RouteBranch } from './hostnameStatus';
import { TopBar } from './NextLayout';
import { SYNC_KEY } from './keys';

const KC: Record<Kind, string> = { ok: 'var(--ok)', att: 'var(--att)', bad: 'var(--bad)', tun: 'var(--tun)', off: 'var(--off)' };
type Filter = 'all' | Group;

function ago(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return `${formatDistanceToNowStrict(new Date(iso))} ago`;
}

function listOf(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function NextHostnames() {
  const qc = useQueryClient();
  const { user } = useAuthStore();
  const canSync = user?.role !== 'readonly';
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState(() => urlParam('q'));
  const [selected, setSelected] = useState<string | null>(() => urlParam('q') || null);

  const list = useQuery({ queryKey: ['next', 'hostnames'], queryFn: hostnamesApi.list, refetchInterval: 30_000 });
  const views = useMemo(() => (list.data ?? []).map((h) => describeHostname(h)), [list.data]);

  const sync = useMutation({
    mutationKey: SYNC_KEY,
    mutationFn: hostnamesApi.refresh,
    onSettled: () => qc.invalidateQueries({ queryKey: ['next'] }),
  });

  const counts = useMemo(() => {
    const c = { all: views.length, need: 0, ok: 0, off: 0 };
    for (const v of views) c[v.group]++;
    return c;
  }, [views]);

  const shown = views.filter((v) =>
    (filter === 'all' || v.group === filter) && (!search || v.hostname.includes(search.trim().toLowerCase())));

  const current = views.find((v) => v.hostname === selected)
    ?? shown.find((v) => v.group === 'need') ?? shown[0] ?? null;

  const lastSync = list.data?.[0]?.lastSyncAt;
  const subtitle = list.isLoading
    ? 'Loading names'
    : list.isError
      ? 'Couldn’t load names. TrafegoDNS may be restarting; this page tries again every 30 seconds.'
      : `${counts.all} names, ${counts.need} need attention. ${sync.isPending ? 'Syncing now.' : lastSync ? `Last synced ${ago(lastSync)}.` : 'No sync has run yet.'}`;

  return (
    <>
      <TopBar crumb="DNS" title="Hostnames" subtitle={subtitle}>
        <label className="search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span style={{ position: 'absolute', left: -9999 }}>Search names</span>
          <input type="search" placeholder="Search names" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        {canSync && (
          <button type="button" className="btn p" style={{ minWidth: 104 }} disabled={sync.isPending} onClick={() => sync.mutate()}>
            {sync.isPending ? 'Syncing' : 'Sync now'}
          </button>
        )}
      </TopBar>
      <main className="page">
        {sync.isError && (
          <div className="note bad" role="alert">
            Sync didn’t run: {errorText(sync.error)}
          </div>
        )}
        <Summary views={views} loading={list.isLoading} />
        <Distribution views={views} />

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
          <section aria-label="Hostnames" className="card" style={{ flex: '999 1 620px', minWidth: 0, overflow: 'hidden' }}>
            <div role="group" aria-label="Show" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, padding: 10 }}>
              {([['all', 'All'], ['need', 'Needs attention'], ['ok', 'Published'], ['off', 'Not published']] as const).map(([k, l]) => (
                <button key={k} type="button" className={filter === k ? 'tab on' : 'tab'} aria-pressed={filter === k} onClick={() => setFilter(k)}>
                  {l}<span className="n">{counts[k]}</span>
                </button>
              ))}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="tbl" style={{ minWidth: 560 }}>
                <thead>
                  <tr>
                    <th scope="col" style={{ width: 44 }}><span style={{ position: 'absolute', left: -9999 }}>Route</span></th>
                    <th scope="col">Name</th>
                    <th scope="col">Published to</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {list.isLoading && Array.from({ length: 6 }, (_, i) => (
                    <tr key={i}><td /><td><div className="skel" style={{ width: 180 }} /></td><td><div className="skel" style={{ width: 90 }} /></td><td><div className="skel" style={{ width: 70 }} /></td></tr>
                  ))}
                  {shown.map((v) => (
                    <tr key={v.hostname} className={v === current ? 'row sel' : 'row'} onClick={() => setSelected(v.hostname)}>
                      <td style={{ paddingRight: 0 }}><MiniRoute v={v} /></td>
                      <td>
                        <button type="button" onClick={() => setSelected(v.hostname)} aria-pressed={v === current} style={{ all: 'unset', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <span style={{ fontWeight: 500, wordBreak: 'break-all' }}>{v.sub}<span className="zone">{v.zone}</span></span>
                          <span className="faint" style={{ fontSize: 13 }}>{v.source}</span>
                        </button>
                      </td>
                      <td><span className="prov"><span className="mono">{v.mono}</span>{v.provider}</span></td>
                      <td><span className="st"><span className="dot" style={{ background: KC[v.kind] }} />{v.label}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!list.isLoading && shown.length === 0 && (
                <p className="muted" style={{ padding: '20px 16px' }}>
                  {views.length === 0
                    ? 'No names yet. Once Traefik or Docker reports a router or labelled container, it shows up here after the next sync.'
                    : search ? `No names contain “${search}”.` : 'Nothing in this group.'}
                </p>
              )}
            </div>
            <div className="faint" style={{ padding: '12px 16px', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
              Showing {shown.length} of {views.length}
            </div>
          </section>

          {current && <Detail v={current} />}
        </div>
      </main>
    </>
  );
}

function errorText(err: unknown): string {
  if (isAxiosError(err)) {
    const msg = (err.response?.data as { error?: { message?: string } } | undefined)?.error?.message;
    if (msg) return msg;
  }
  return err instanceof Error ? err.message : 'unknown error';
}

function Summary({ views, loading }: { views: HostnameView[]; loading: boolean }) {
  const pub = views.filter((v) => v.group === 'ok');
  const need = views.filter((v) => v.group === 'need');
  const off = views.filter((v) => v.group === 'off');
  const where = [...new Set(pub.map((v) => v.provider.replace(/ \+\d+$/, '')).filter((p) => p !== 'Nowhere'))];
  const bad = need.filter((v) => v.kind === 'bad').length;
  const excluded = off.filter((v) => v.raw.decision === 'excluded').length;
  const stats = [
    { label: 'Published', value: pub.length, sub: where.length ? `on ${listOf(where.slice(0, 3))}${where.length > 3 ? ' and more' : ''}` : 'nowhere yet', c: KC.ok },
    { label: 'Need attention', value: need.length, sub: need.length ? `${bad} failing, ${need.length - bad} to check` : 'Nothing to do', c: KC.att },
    { label: 'Not published', value: off.length, sub: off.length ? `${excluded} excluded, ${off.length - excluded} other` : 'Every name is published', c: KC.off },
  ];
  return (
    <section aria-label="Summary" className="card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', overflow: 'hidden' }}>
      {stats.map((k) => (
        <div key={k.label} style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 4, borderRight: '1px solid var(--line2)' }}>
          <span className="muted st" style={{ fontSize: 13 }}><span className="dot" style={{ background: k.c }} />{k.label}</span>
          <span style={{ fontSize: 26, fontWeight: 600, letterSpacing: '-0.03em' }}>{loading ? '–' : k.value}</span>
          <span className="faint" style={{ fontSize: 12 }}>{loading ? ' ' : k.sub}</span>
        </div>
      ))}
    </section>
  );
}

function Distribution({ views }: { views: HostnameView[] }) {
  const buckets = new Map<string, { label: string; mono: string; n: number; zones: Set<string>; c: string }>();
  const tone = ['var(--t2)', 'var(--t3)', 'var(--off)', 'var(--line)'];
  for (const v of views) {
    if (v.raw.decision === 'tunnel' && v.raw.tunnel) {
      const b = buckets.get('tunnel') ?? { label: 'Tunnels', mono: 'TU', n: 0, zones: new Set<string>(), c: 'var(--tun)' };
      b.n++; b.zones.add(v.raw.tunnel.name); buckets.set('tunnel', b);
      continue;
    }
    for (const t of v.raw.targets) {
      if (t.decision !== 'publish') continue;
      const key = t.provider.id;
      const b = buckets.get(key) ?? { label: providerName(t.provider), mono: '', n: 0, zones: new Set<string>(), c: '' };
      b.n++;
      if (t.provider.zone && t.provider.zone !== 'all') b.zones.add(t.provider.zone);
      if (!b.mono) b.mono = describeHostname({ ...v.raw, targets: [t], otherRecords: [] }).mono;
      buckets.set(key, b);
    }
  }
  const items = [...buckets.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, b], i) => ({ key: k, ...b, c: b.c || tone[Math.min(i, tone.length - 1)] }));
  if (items.length === 0) return null;
  const total = items.reduce((s, i) => s + i.n, 0);
  return (
    <section aria-label="Where names are published" className="card" style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <h2>Where names are published</h2>
        <span className="faint" style={{ fontSize: 13 }}>{total} records across {items.length} {items.length === 1 ? 'place' : 'places'}</span>
      </div>
      <div className="bar" aria-hidden="true">
        {items.map((d) => <span key={d.key} style={{ flex: `${d.n} 1 0`, background: d.c }} />)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
        {items.map((d) => (
          <div key={d.key} style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingLeft: 12, borderLeft: '1px solid var(--line)' }}>
            <span style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em' }}>{d.n}</span>
            <span className="prov" style={{ fontSize: 13 }}><span className="mono">{d.mono}</span>{d.label}</span>
            <span className="faint" style={{ fontSize: 12 }}>
              {d.key === 'tunnel' ? `through ${listOf([...d.zones])}` : d.zones.size ? `in ${listOf([...d.zones])}` : 'every zone'}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

const branchColor = (b: RouteBranch | undefined) => (!b ? 'var(--line)' : b.kind === 'no' ? 'var(--line)' : b.kind === 'off' ? 'var(--line)' : KC[b.kind]);

function MiniRoute({ v }: { v: HostnameView }) {
  const [t, m, b] = [v.route.branches[0], v.route.branches[1], v.route.branches[2]];
  return (
    <svg width="44" height="22" viewBox="0 0 44 22" aria-hidden="true">
      <g fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M24 11 L30 4 H40" stroke={branchColor(t)} />
        <path d="M24 11 H40" stroke={branchColor(m)} />
        <path d="M24 11 L30 18 H40" stroke={branchColor(b)} />
        <path d="M4 11 H24" stroke={v.kind === 'off' ? 'var(--line)' : KC[v.kind]} />
      </g>
      <circle cx="4" cy="11" r="2.5" fill="var(--att)" />
      <circle cx="14" cy="11" r="3.5" fill="var(--hub)" />
    </svg>
  );
}

function RouteDiagram({ v }: { v: HostnameView }) {
  const { route } = v;
  const n = Math.max(route.branches.length, 1);
  const gap = 50;
  const height = Math.max(172, n * gap + 22);
  const mid = height / 2;
  const ys = route.branches.map((_, i) => mid + (i - (n - 1) / 2) * gap);
  const aria = `${route.src} ${route.srcSub}, ${route.hub} ${route.hubSub}: ${route.branches.map((b) => `${b.name} ${b.sub}`).join(', ') || 'no provider'}`;
  return (
    <svg viewBox={`0 0 500 ${height}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label={aria}>
      <g fontFamily="'Onest Variable', system-ui, sans-serif" fontSize="16">
        {route.branches.map((b, i) => {
          const y = ys[i];
          const col = b.kind === 'no' ? 'var(--bad)' : b.kind === 'off' ? 'var(--line)' : KC[b.kind];
          const path = y === mid ? `M210 ${mid} H340` : `M210 ${mid} L250 ${y} H340`;
          return (
            <g key={`${b.name}-${i}`}>
              <path d={path} fill="none" stroke={col} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={b.kind === 'no' ? '2 8' : undefined} opacity={b.kind === 'no' ? 0.7 : 1} />
              {b.kind === 'no'
                ? <g stroke="var(--bad)" strokeWidth="2.5" strokeLinecap="round"><path d={`M334 ${y - 6} l12 12 M346 ${y - 6} l-12 12`} /></g>
                : b.kind === 'off'
                  ? <circle cx="340" cy={y} r="6" fill="none" stroke="var(--line)" strokeWidth="2.5" />
                  : <circle cx="340" cy={y} r="7" fill={col} />}
              <text x="356" y={y - 2} fill={b.kind === 'off' ? 'var(--t3)' : 'var(--t1)'} fontWeight="500">{b.name}</text>
              <text x="356" y={y + 16} fill="var(--t3)" fontSize="13.5">{b.sub}</text>
            </g>
          );
        })}
        <path d={`M24 ${mid} H210`} fill="none" stroke={route.trunk === 'off' ? 'var(--line)' : KC[route.trunk]} strokeWidth="3" strokeLinecap="round" />
        <circle cx="24" cy={mid} r="9" fill="var(--att)" />
        <circle cx="24" cy={mid} r="3.5" fill="var(--sunk)" />
        <circle cx="120" cy={mid} r="12" fill="var(--hub)" />
        <circle cx="120" cy={mid} r="5" fill="var(--sunk)" />
        <text x="12" y={mid - 35} fill="var(--t1)" fontWeight="500">{route.src}</text>
        <text x="12" y={mid - 19} fill="var(--t3)" fontSize="13.5">{clip(route.srcSub, 22)}</text>
        <text x="120" y={mid + 35} textAnchor="middle" fill="var(--t1)" fontWeight="500">{route.hub}</text>
        <text x="120" y={mid + 52} textAnchor="middle" fill="var(--t3)" fontSize="13.5">{clip(route.hubSub, 24)}</text>
      </g>
    </svg>
  );
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

const VERDICT: Record<PublicVerdict, Kind> = {
  matches: 'ok', proxied: 'ok', differs: 'att', mixed: 'att', not_found: 'bad',
  cannot_check: 'off', unknown: 'off', not_applicable: 'off',
};

function Detail({ v }: { v: HostnameView }) {
  const h = v.raw;
  const hasPublic = h.targets.some((t) => t.provider.public && t.decision === 'publish') || h.otherRecords.some((r) => r.provider.public);
  const pub = useQuery({
    queryKey: ['next', 'public', v.hostname],
    queryFn: () => hostnamesApi.publicDns(v.hostname),
    enabled: hasPublic,
    staleTime: 60_000,
    retry: false,
  });

  return (
    <aside aria-label="Why this name is where it is" className="card" style={{ flex: '1 1 420px', maxWidth: 540, boxSizing: 'border-box', padding: 22, display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', wordBreak: 'break-all' }}>
          {v.sub}<span className="zone" style={{ fontWeight: 500 }}>{v.zone}</span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span className={`pill ${v.kind}`}>{v.label}</span>
          <span className="prov"><span className="mono">{v.mono}</span>{v.provider}</span>
        </div>
        <p className="muted" style={{ lineHeight: 1.55 }}>{v.headline}</p>
        {h.warnings.length > 0 && (
          <ul className="note att" style={{ margin: 0, paddingLeft: 30, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {h.warnings.map((w) => <li key={w}>{w}</li>)}
          </ul>
        )}
      </div>

      <div className="inner" style={{ padding: '12px 10px 6px' }}><RouteDiagram v={v} /></div>

      <div>
        <h2 style={{ fontSize: 14, marginBottom: 10 }}>What the internet sees</h2>
        {!hasPublic
          ? <PlainLine kind="off" text="Not on public DNS: no public provider holds this name." />
          : pub.isLoading
            ? <PlainLine kind="off" text="Asking public DNS" />
            : pub.isError
              ? <PlainLine kind="off" text={isAxiosError(pub.error) && pub.error.response?.status === 503 ? 'The public DNS check is turned off (PUBLIC_DNS_RESOLVERS=off).' : `Couldn’t check public DNS: ${errorText(pub.error)}`} />
              : pub.data && <PublicResult report={pub.data} />}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {hasPublic && (
          <button type="button" className="btn" disabled={pub.isFetching} onClick={() => pub.refetch()}>
            {pub.isFetching ? 'Checking' : 'Check public DNS again'}
          </button>
        )}
        <Link className="btn" to="/next/records" search={{ q: h.hostname }}>Open records</Link>
      </div>
    </aside>
  );
}

function PlainLine({ kind, text }: { kind: Kind; text: string }) {
  return (
    <p className="muted" style={{ display: 'flex', gap: 8, alignItems: 'baseline', lineHeight: 1.5 }}>
      <span className="dot" style={{ background: KC[kind], transform: 'translateY(-1px)' }} /><span>{text}</span>
    </p>
  );
}

function PublicResult({ report }: { report: PublicDnsReport }) {
  const differing = report.comparisons.filter((c) => c.verdict === 'differs' || c.verdict === 'mixed');
  const when = ago(report.checkedAt);
  const asked = report.resolvers.length ? `Checked ${listOf(report.resolvers)} ${when}.` : '';
  if (differing.length === 0) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <PlainLine kind={VERDICT[report.verdict]} text={report.reason} />
        {asked && <p className="faint" style={{ fontSize: 13, paddingLeft: 15 }}>{asked}</p>}
      </div>
    );
  }
  return (
    <div className="inner" style={{ padding: '4px 4px 12px' }}>
      <table className="tbl" style={{ fontSize: 13 }}>
        <thead><tr><th /><th>Type</th><th>Answer</th></tr></thead>
        <tbody>
          {differing.map((c) => {
            const [type, ...rest] = (c.answered[0] ?? '–').split(' ');
            return (
              <FragmentRows key={c.provider.id + c.fqdn}
                wanted={[c.wanted.type, c.wanted.content]}
                got={[type, rest.join(' ') || '–']}
                diffType={c.differences.includes('type')}
                diffContent={c.differences.includes('content')}
                label={providerName(c.provider)}
                multi={differing.length > 1}
              />
            );
          })}
        </tbody>
      </table>
      <p className="muted" style={{ margin: '8px 12px 0', fontSize: 13 }}>{asked} Only the parts that differ are marked.</p>
    </div>
  );
}

function FragmentRows({ wanted, got, diffType, diffContent, label, multi }: {
  wanted: [string, string]; got: [string, string]; diffType: boolean; diffContent: boolean; label: string; multi: boolean;
}) {
  const cell = { padding: '9px 12px', wordBreak: 'break-all' as const };
  return (
    <>
      <tr>
        <td className="muted" style={cell}>TrafegoDNS wants{multi ? ` at ${label}` : ''}</td>
        <td style={cell}>{wanted[0]}</td>
        <td style={cell}>{wanted[1]}</td>
      </tr>
      <tr>
        <td className="muted" style={cell}>Public DNS answers</td>
        <td style={cell}>{diffType ? <span className="diff">{got[0]}</span> : got[0]}</td>
        <td style={cell}>{diffContent ? <span className="diff">{got[1]}</span> : got[1]}</td>
      </tr>
    </>
  );
}
