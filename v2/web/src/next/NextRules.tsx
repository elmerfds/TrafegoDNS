/**
 * Rules: what TrafegoDNS is told to do with names. Exclusions, routing rules (provider lists
 * on an exclusion), record overrides and preserved names, in the order a name meets them.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { excludedHostnamesApi, type ExcludedHostname } from '../api/excludedHostnames';
import { overridesApi, type DNSRecordType, type HostnameOverride } from '../api/overrides';
import { preservedHostnamesApi } from '../api/preservedHostnames';
import { providersApi, type Provider } from '../api/providers';
import { hostnamesApi } from '../api/hostnames';
import { useAuthStore } from '../stores';
import { TopBar } from './NextLayout';
import { Confirm, Dialog, Empty, Field, Toggle } from './ui';
import { useToast } from './toast';
import { errorText } from './errorText';
import type { Kind, RouteBranch } from './hostnameStatus';
import {
  SECTIONS, buildRules, doesText, exampleNames, filterRules, kindLabel, listOf, matchingNames, providerList,
  providerZones, ruleRoute, ruleSentence, sourceLabel, splitPattern, testSteps, testableName, overrideChanges,
  type Rule, type RuleKind, type RuleRoute,
} from './rulesModel';
import './rules.css';

const KC: Record<Kind, string> = { ok: 'var(--ok)', att: 'var(--att)', bad: 'var(--bad)', tun: 'var(--tun)', off: 'var(--off)' };

type Editing =
  | { form: 'exclusion'; rule: Rule | null; scope: Scope }
  | { form: 'override'; rule: Rule | null }
  | { form: 'preserved'; rule: Rule | null };

export function NextRules() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuthStore();
  const canWrite = user?.role !== 'readonly';

  const excluded = useQuery({ queryKey: ['next', 'rules', 'excluded'], queryFn: excludedHostnamesApi.list });
  const overrides = useQuery({ queryKey: ['next', 'rules', 'overrides'], queryFn: overridesApi.listOverrides });
  const preserved = useQuery({ queryKey: ['next', 'rules', 'preserved'], queryFn: preservedHostnamesApi.list });
  const providersQ = useQuery({ queryKey: ['next', 'providers'], queryFn: providersApi.listProviders });
  const hostnamesQ = useQuery({ queryKey: ['next', 'hostnames'], queryFn: hostnamesApi.list, staleTime: 30_000 });

  const providers = useMemo(() => providersQ.data ?? [], [providersQ.data]);
  const hostnames = useMemo(() => (hostnamesQ.data ?? []).map((h) => h.hostname), [hostnamesQ.data]);
  const zones = useMemo(() => providerZones(hostnamesQ.data ?? [], providers), [hostnamesQ.data, providers]);
  const zoneList = useMemo(() => [...zones.values()].filter((z): z is string => !!z), [zones]);

  const loading = excluded.isLoading || overrides.isLoading || preserved.isLoading;
  const failed = excluded.error ?? overrides.error ?? preserved.error;
  const all = useMemo(
    () => buildRules(excluded.data ?? [], overrides.data ?? [], preserved.data ?? []),
    [excluded.data, overrides.data, preserved.data],
  );

  const [search, setSearch] = useState('');
  // Links from the search palette: /next/rules?add=exclusion|routing|override|preserved and ?rule=<pattern>
  const [link] = useState(() => readLink(canWrite));
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(link.editing);
  useEffect(() => {
    if (link.seen) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [link]);
  const [deleting, setDeleting] = useState<Rule | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState(false);

  const shown = useMemo(
    () => filterRules(all, search, (ids) => providerList(ids, providers)),
    [all, search, providers],
  );
  const bySection = (k: RuleKind) => shown.filter((r) => r.kind === k);
  const linked = link.rule ? shown.find((r) => r.pattern === link.rule) : undefined;
  const current = shown.find((r) => r.key === selectedKey) ?? linked ?? shown[0] ?? null;
  const checkedRules = all.filter((r) => checked.has(r.key));

  const refresh = () => qc.invalidateQueries({ queryKey: ['next'] });

  const remove = useMutation({
    mutationFn: async (r: Rule) => {
      if (r.exclusion?.id) await excludedHostnamesApi.delete(r.exclusion.id);
      else if (r.override) await overridesApi.deleteOverride(r.override.id);
      else if (r.preserved) await preservedHostnamesApi.delete(r.preserved.id);
    },
    onSuccess: (_d, r) => {
      toast.push(`${cap(nounOf(r))} deleted`);
      setDeleting(null);
      setChecked((c) => { const n = new Set(c); n.delete(r.key); return n; });
      refresh();
    },
    onError: (e) => { toast.push(errorText(e), true); setDeleting(null); },
  });

  const bulkRemove = useMutation({
    mutationFn: async (rules: Rule[]) => {
      const ov = rules.flatMap((r) => (r.override ? [r.override.id] : []));
      const pr = rules.flatMap((r) => (r.preserved ? [r.preserved.id] : []));
      let failedCount = 0;
      let deleted = 0;
      if (ov.length) { const res = await overridesApi.bulkDeleteOverrides(ov); failedCount += res.failed; deleted += res.deleted; }
      if (pr.length) { const res = await preservedHostnamesApi.bulkDelete(pr); failedCount += res.failed; deleted += res.deleted; }
      return { deleted, failed: failedCount };
    },
    onSuccess: ({ deleted, failed: f }) => {
      toast.push(f ? `${deleted} deleted, ${f} could not be deleted. Try those again.` : `${deleted} ${deleted === 1 ? 'rule' : 'rules'} deleted`, f > 0);
      setBulk(false);
      setChecked(new Set());
      refresh();
    },
    onError: (e) => { toast.push(errorText(e), true); setBulk(false); },
  });

  const copyHere = useMutation({
    mutationFn: (r: Rule) => excludedHostnamesApi.create({
      pattern: r.pattern, note: r.note ?? undefined, onlyTo: r.onlyTo, excludeFrom: r.excludeFrom,
    }),
    onSuccess: (_d, r) => { toast.push(`${cap(nounOf(r))} copied here`); refresh(); },
    onError: (e) => toast.push(errorText(e), true),
  });

  const counts = {
    exclusion: all.filter((r) => r.kind === 'exclusion').length,
    routing: all.filter((r) => r.kind === 'routing').length,
    override: all.filter((r) => r.kind === 'override').length,
    preserved: all.filter((r) => r.kind === 'preserved').length,
  };
  const subtitle = loading
    ? 'Loading rules'
    : failed
      ? 'Couldn’t load every rule. TrafegoDNS may be restarting; reload in a moment.'
      : 'Every name runs down this list: exclusions first, then routing, then record overrides. Preserved names are only about clean-up.';

  const toggleChecked = (keys: string[], on: boolean) =>
    setChecked((c) => { const n = new Set(c); for (const k of keys) { if (on) n.add(k); else n.delete(k); } return n; });

  return (
    <>
      <TopBar crumb="DNS" title="Rules" subtitle={subtitle}>
        <label className="search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span style={{ position: 'absolute', left: -9999 }}>Search rules</span>
          <input type="search" placeholder="Search rules" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </TopBar>
      <main className="page">
        {failed && <div className="note bad" role="alert">Couldn’t load the rules: {errorText(failed)}</div>}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
          <section aria-label="Rules" className="card" style={{ flex: '999 1 620px', minWidth: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '14px 16px', borderBottom: '1px solid var(--line2)' }}>
              <p className="muted" style={{ flex: '1 1 300px' }}>
                {defaultRouteLine(providers, zoneList)}
              </p>
              {canWrite && (
                <>
                  <button type="button" className="btn sm" onClick={() => setEditing({ form: 'exclusion', rule: null, scope: 'everywhere' })}>Add exclusion</button>
                  <button type="button" className="btn sm p" onClick={() => setEditing({ form: 'exclusion', rule: null, scope: 'onlyTo' })}>Add routing rule</button>
                  <button type="button" className="btn sm" onClick={() => setEditing({ form: 'override', rule: null })}>Add override</button>
                  <button type="button" className="btn sm" onClick={() => setEditing({ form: 'preserved', rule: null })}>Preserve a name</button>
                </>
              )}
            </div>
            {canWrite && checkedRules.length > 0 && (
              <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 16px', background: 'var(--sel)', borderBottom: '1px solid var(--line2)' }}>
                <span>{checkedRules.length} selected</span>
                <button type="button" className="btn sm danger" onClick={() => setBulk(true)}>Delete {checkedRules.length} {checkedRules.length === 1 ? 'rule' : 'rules'}</button>
                <button type="button" className="btn sm" onClick={() => setChecked(new Set())}>Clear selection</button>
              </div>
            )}
            <div style={{ overflowX: 'auto' }}>
              <table className="tbl" style={{ minWidth: 640 }}>
                <thead>
                  <tr>
                    {canWrite && <th scope="col" style={{ width: 36, paddingRight: 0 }}><span style={{ position: 'absolute', left: -9999 }}>Select</span></th>}
                    <th scope="col" style={{ width: 44 }}><span style={{ position: 'absolute', left: -9999 }}>Route</span></th>
                    <th scope="col">Pattern</th>
                    <th scope="col">What it does</th>
                    <th scope="col" style={{ textAlign: 'right' }}>Names</th>
                    <th scope="col">Set in</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && Array.from({ length: 4 }, (_, i) => (
                    <tr key={i}>
                      {canWrite && <td />}<td />
                      <td><div className="skel" style={{ width: 160 }} /></td>
                      <td><div className="skel" style={{ width: 110 }} /></td>
                      <td><div className="skel" style={{ width: 24, marginLeft: 'auto' }} /></td>
                      <td><div className="skel" style={{ width: 70 }} /></td>
                    </tr>
                  ))}
                  {!loading && SECTIONS.map((sec) => {
                    const rows = bySection(sec.kind);
                    if (rows.length === 0 && (search || all.length === 0 || !canWrite)) return null;
                    const selectable = canWrite && (sec.kind === 'override' || sec.kind === 'preserved');
                    const keys = rows.map((r) => r.key);
                    const allOn = keys.length > 0 && keys.every((k) => checked.has(k));
                    return (
                      <SectionRows key={sec.kind} title={sec.title} blurb={sec.blurb} canWrite={canWrite}
                        selectAll={selectable && rows.length > 0 ? { on: allOn, set: (on) => toggleChecked(keys, on) } : null}
                        empty={rows.length === 0 ? emptyLine(sec.kind) : null}>
                        {rows.map((r) => {
                          const n = matchingNames(r, hostnames).length;
                          const route = ruleRoute(r, providers, n);
                          const split = splitPattern(r.pattern, zoneList);
                          const sel = current?.key === r.key;
                          return (
                            <tr key={r.key} className={sel ? 'row sel' : 'row'} onClick={() => setSelectedKey(r.key)}>
                              {canWrite && (
                                <td style={{ paddingRight: 0, width: 36 }} onClick={(e) => e.stopPropagation()}>
                                  {selectable && (
                                    <input type="checkbox" className="chk" aria-label={`Select ${r.pattern}`} checked={checked.has(r.key)} onChange={(e) => toggleChecked([r.key], e.target.checked)} />
                                  )}
                                </td>
                              )}
                              <td style={{ paddingRight: 0, width: 44 }}><MiniRoute route={route} /></td>
                              <td>
                                <button type="button" className="rlink" aria-pressed={sel} onClick={() => setSelectedKey(r.key)}>
                                  {split.sub}<span className="zone" style={{ fontWeight: 400 }}>{split.zone}</span>
                                </button>
                                {r.disabled && <span className="pill off" style={{ marginLeft: 8 }}>Off</span>}
                              </td>
                              <td className="muted">{doesText(r, providers)}</td>
                              <td style={{ textAlign: 'right' }}>{hostnamesQ.isLoading ? '–' : n}</td>
                              <td className="faint">{sourceLabel(r)}</td>
                            </tr>
                          );
                        })}
                      </SectionRows>
                    );
                  })}
                </tbody>
              </table>
              {!loading && all.length === 0 && !failed && (
                <Empty
                  title="No rules yet"
                  body="Without rules, every name follows the default route and nothing is excluded. Add an exclusion to keep a name off every provider, or a routing rule to pick which providers may hold it."
                  action={canWrite ? <button type="button" className="btn p" onClick={() => setEditing({ form: 'exclusion', rule: null, scope: 'everywhere' })}>Add exclusion</button> : undefined}
                />
              )}
              {!loading && all.length > 0 && shown.length === 0 && (
                <p className="muted" style={{ padding: '20px 16px' }}>No rules match “{search}”.</p>
              )}
            </div>
            <div className="faint" style={{ padding: '12px 16px', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
              {counts.exclusion} {counts.exclusion === 1 ? 'exclusion' : 'exclusions'}, {counts.routing} routing, {counts.override} {counts.override === 1 ? 'override' : 'overrides'}, {counts.preserved} preserved
            </div>
          </section>

          <div style={{ flex: '1 1 420px', maxWidth: 540, display: 'flex', flexDirection: 'column', gap: 20 }}>
            {current && (
              <Detail
                rule={current} providers={providers} hostnames={hostnames} namesLoading={hostnamesQ.isLoading} zones={zoneList}
                canWrite={canWrite} copying={copyHere.isPending}
                onEdit={() => setEditing(editorFor(current))}
                onDelete={() => setDeleting(current)}
                onCopy={() => copyHere.mutate(current)}
              />
            )}
            <TestPanel rules={all} providers={providers} hostnames={hostnames} zones={zones} overrides={overrides.data ?? []} />
          </div>
        </div>
      </main>

      {editing?.form === 'exclusion' && (
        <ExclusionDialog key={editing.rule?.key ?? `new-${editing.scope}`} editing={editing} providers={providers}
          onClose={() => setEditing(null)} onSaved={(rule) => { setEditing(null); setSelectedKey(rule); refresh(); }} />
      )}
      {editing?.form === 'override' && (
        <OverrideDialog key={editing.rule?.key ?? 'new'} rule={editing.rule} providers={providers}
          onClose={() => setEditing(null)} onSaved={(rule) => { setEditing(null); setSelectedKey(rule); refresh(); }} />
      )}
      {editing?.form === 'preserved' && (
        <PreservedDialog key={editing.rule?.key ?? 'new'} rule={editing.rule}
          onClose={() => setEditing(null)} onSaved={(rule) => { setEditing(null); setSelectedKey(rule); refresh(); }} />
      )}

      <Confirm open={deleting !== null} title={deleting ? `Delete ${nounOf(deleting)}` : 'Delete'} danger busy={remove.isPending}
        confirm={deleting ? `Delete ${nounOf(deleting)}` : 'Delete'}
        body={deleting && <DeleteBody rule={deleting} />}
        onClose={() => setDeleting(null)} onConfirm={() => deleting && remove.mutate(deleting)} />

      <Confirm open={bulk} title={`Delete ${checkedRules.length} ${checkedRules.length === 1 ? 'rule' : 'rules'}`} danger busy={bulkRemove.isPending}
        confirm={`Delete ${checkedRules.length} ${checkedRules.length === 1 ? 'rule' : 'rules'}`}
        body={(
          <>
            <p>Overrides stop applying at the next sync, and preserved names can be cleaned up again if their container goes away. DNS records are not deleted.</p>
            <ul style={{ margin: '10px 0 0', paddingLeft: 18, maxHeight: 160, overflowY: 'auto' }}>
              {checkedRules.slice(0, 10).map((r) => <li key={r.key} style={{ wordBreak: 'break-all' }}>{r.pattern}</li>)}
              {checkedRules.length > 10 && <li>and {checkedRules.length - 10} more</li>}
            </ul>
          </>
        )}
        onClose={() => setBulk(false)} onConfirm={() => bulkRemove.mutate(checkedRules)} />
    </>
  );
}

function readLink(canWrite: boolean): { editing: Editing | null; rule: string | null; seen: boolean } {
  const params = new URLSearchParams(window.location.search);
  const add = params.get('add');
  const rule = params.get('rule');
  let editing: Editing | null = null;
  if (add && canWrite) {
    if (add === 'override') editing = { form: 'override', rule: null };
    else if (add === 'preserved') editing = { form: 'preserved', rule: null };
    else editing = { form: 'exclusion', rule: null, scope: add === 'routing' ? 'onlyTo' : 'everywhere' };
  }
  return { editing, rule, seen: !!(add || rule) };
}

function cap(s: string): string { return s ? s[0].toUpperCase() + s.slice(1) : s; }

function nounOf(r: Rule): string {
  return r.kind === 'routing' ? 'routing rule' : r.kind === 'override' ? 'override' : r.kind === 'preserved' ? 'preserved name' : 'exclusion';
}

function editorFor(r: Rule): Editing {
  if (r.kind === 'override') return { form: 'override', rule: r };
  if (r.kind === 'preserved') return { form: 'preserved', rule: r };
  return { form: 'exclusion', rule: r, scope: r.onlyTo ? 'onlyTo' : r.excludeFrom ? 'excludeFrom' : 'everywhere' };
}

function emptyLine(k: RuleKind): string {
  switch (k) {
    case 'exclusion': return 'No exclusions. Every name can be published.';
    case 'routing': return 'No routing rules. Names go where their zone and default route say.';
    case 'override': return 'No overrides. Records use the defaults.';
    case 'preserved': return 'No preserved names. Records of stopped containers are cleaned up after the grace period.';
  }
}

function defaultRouteLine(providers: Provider[], zones: string[]): string {
  const def = providers.find((p) => p.isDefault && p.enabled);
  if (!def) return 'Names that no rule claims follow your routing settings. No default provider is set.';
  const zone = zones.length && providers.length === 1 ? ` for anything inside ${zones[0]}` : '';
  return `Names that no rule claims follow the default route: ${def.name}${zone}.`;
}

function SectionRows({ title, blurb, canWrite, selectAll, empty, children }: {
  title: string; blurb: string; canWrite: boolean; selectAll: { on: boolean; set: (on: boolean) => void } | null;
  empty: string | null; children: React.ReactNode;
}) {
  return (
    <>
      <tr className="sect">
        {canWrite && (
          <td style={{ paddingRight: 0, width: 36 }}>
            {selectAll && <input type="checkbox" className="chk" aria-label={`Select every ${title.toLowerCase()} row`} checked={selectAll.on} onChange={(e) => selectAll.set(e.target.checked)} />}
          </td>
        )}
        <td colSpan={5}><span style={{ fontWeight: 600 }}>{title}</span><span className="faint" style={{ marginLeft: 8, fontSize: 13 }}>{blurb}</span></td>
      </tr>
      {empty && <tr><td colSpan={canWrite ? 6 : 5} className="faint" style={{ borderTop: 0, paddingTop: 4 }}>{empty}</td></tr>}
      {children}
    </>
  );
}

const lineColor = (b: RouteBranch | undefined) => (!b || b.kind === 'no' || b.kind === 'off' ? 'var(--line)' : KC[b.kind]);

function MiniRoute({ route }: { route: RuleRoute | null }) {
  const [t, m, b] = route?.branches ?? [];
  const trunk = route ? (route.trunk === 'off' ? 'var(--line)' : KC[route.trunk]) : 'var(--ok)';
  return (
    <svg width="44" height="22" viewBox="0 0 44 22" aria-hidden="true">
      <g fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M24 11 L30 4 H40" stroke={lineColor(t)} />
        <path d="M24 11 H40" stroke={lineColor(m)} />
        <path d="M24 11 L30 18 H40" stroke={lineColor(b)} />
        <path d="M4 11 H24" stroke={trunk} />
      </g>
      <circle cx="4" cy="11" r="2.5" fill="var(--att)" />
      <circle cx="14" cy="11" r="3.5" fill="var(--hub)" />
    </svg>
  );
}

function RuleDiagram({ route }: { route: RuleRoute }) {
  const n = Math.max(route.branches.length, 1);
  const gap = 50;
  const height = Math.max(172, n * gap + 22);
  const mid = height / 2;
  const ys = route.branches.map((_, i) => mid + (i - (n - 1) / 2) * gap);
  const clip = (s: string, k: number) => (s.length > k ? `${s.slice(0, k - 1)}…` : s);
  const aria = `${route.src} ${route.srcSub}, ${route.hub}: ${route.branches.map((b) => `${b.name} ${b.sub}`).join(', ')}`;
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
              <text x="356" y={y - 2} fill={b.kind === 'off' ? 'var(--t3)' : 'var(--t1)'} fontWeight="500">{clip(b.name, 18)}</text>
              <text x="356" y={y + 16} fill="var(--t3)" fontSize="13.5">{clip(b.sub, 24)}</text>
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

function Detail({ rule, providers, hostnames, namesLoading, zones, canWrite, copying, onEdit, onDelete, onCopy }: {
  rule: Rule; providers: Provider[]; hostnames: string[]; namesLoading: boolean; zones: string[]; canWrite: boolean; copying: boolean;
  onEdit: () => void; onDelete: () => void; onCopy: () => void;
}) {
  const matches = matchingNames(rule, hostnames);
  const route = ruleRoute(rule, providers, matches.length);
  const split = splitPattern(rule.pattern, zones);
  const o = rule.override;
  const changes = o ? overrideChanges(o, providers) : [];
  const why = rule.note
    ?? (rule.kind === 'preserved' ? 'No reason written down.' : rule.kind === 'override' ? 'No reason written down.' : 'No note written down.');
  const by = rule.source === 'env'
    ? 'The EXCLUDED_HOSTNAMES variable in your compose file'
    : `Added here${rule.createdBy ? ` by ${rule.createdBy}` : ''}${rule.createdAt && sourceLabel(rule).startsWith('Here,') ? ` on ${sourceLabel(rule).slice(6)}` : ''}`;
  return (
    <aside aria-label="Selected rule" className="card" style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <div style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', wordBreak: 'break-all' }}>
          {split.sub}<span className="zone" style={{ fontWeight: 500 }}>{split.zone}</span>
        </div>
        <p className="muted" style={{ marginTop: 8, lineHeight: 1.55 }}>{ruleSentence(rule, providers)}</p>
      </div>
      {route && <div className="inner" style={{ padding: '12px 10px 6px' }}><RuleDiagram route={route} /></div>}
      <dl className="kv">
        <dt>Kind</dt><dd>{kindLabel(rule)}</dd>
        {o && changes.length > 0 && (<><dt>Changes</dt><dd>{listOf(changes)}</dd></>)}
        {o && <><dt>Status</dt><dd>{o.enabled ? 'On' : 'Off'}</dd></>}
        <dt>Matches now</dt>
        <dd>{namesLoading ? 'Counting' : matchSummary(matches)}</dd>
        <dt>Why it exists</dt><dd>{why}</dd>
        <dt>Set in</dt><dd>{by}</dd>
      </dl>
      {rule.readOnly && (
        <p className="inner muted" style={{ padding: '12px 14px', lineHeight: 1.5, fontSize: 13 }}>
          This one comes from the EXCLUDED_HOSTNAMES variable in your compose file, so it can’t be changed here.
          Change the variable and restart, or copy it here to manage it in the app.
        </p>
      )}
      {canWrite && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {rule.readOnly
            ? <button type="button" className="btn p" disabled={copying} onClick={onCopy}>{copying ? 'Copying' : 'Copy here to manage it'}</button>
            : (
              <>
                <button type="button" className="btn p" onClick={onEdit}>Edit {nounOf(rule)}</button>
                <button type="button" className="btn" onClick={onDelete}>Delete {nounOf(rule)}</button>
              </>
            )}
        </div>
      )}
    </aside>
  );
}

function matchSummary(matches: string[]): string {
  if (matches.length === 0) return 'No current names';
  const first = matches.slice(0, 3);
  const rest = matches.length - first.length;
  return rest > 0 ? `${first.join(', ')} and ${rest} more` : listOf(first);
}

function DeleteBody({ rule }: { rule: Rule }) {
  const name = <strong style={{ wordBreak: 'break-all' }}>{rule.pattern}</strong>;
  switch (rule.kind) {
    case 'exclusion':
      return <>Delete the exclusion for {name}? Matching names are published again at the next sync. Records that exist stay as they are.</>;
    case 'routing':
      return <>Delete the routing rule for {name}? Matching names follow normal routing again at the next sync.</>;
    case 'override':
      return <>Delete the override for {name}? Future syncs use the default settings for it. The DNS record itself is not deleted.</>;
    case 'preserved':
      return <>Delete the preserved name {name}? Its DNS record may be deleted automatically if its container goes offline.</>;
  }
}

/* ---- Test a hostname ---- */

function TestPanel({ rules, providers, hostnames, zones, overrides }: {
  rules: Rule[]; providers: Provider[]; hostnames: string[]; zones: Map<string, string | null>; overrides: HostnameOverride[];
}) {
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const id = useId();
  useEffect(() => {
    const t = setTimeout(() => setName(text), 350);
    return () => clearTimeout(t);
  }, [text]);
  const testable = testableName(name);
  const explain = useQuery({
    queryKey: ['next', 'rules', 'explain', testable],
    queryFn: () => hostnamesApi.explain(testable!),
    enabled: testable !== null,
    staleTime: 15_000,
    retry: false,
  });
  const examples = useMemo(() => exampleNames(rules, hostnames), [rules, hostnames]);
  const steps = explain.data && testable
    ? testSteps({ name: testable, explanation: explain.data, providers, zones, overrides })
    : [];
  return (
    <section aria-label="Test a hostname" className="card" style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <h2>Test a hostname</h2>
        <p className="faint" style={{ marginTop: 2, fontSize: 13 }}>See which rule wins and where the name would go. Nothing is written.</p>
      </div>
      {examples.length > 0 && (
        <div className="seg" role="group" aria-label="Example names" style={{ flexWrap: 'wrap' }}>
          {examples.map((e) => (
            <button key={e} type="button" className={text === e ? 'on' : ''} aria-pressed={text === e} onClick={() => { setText(e); setName(e); }}>{e}</button>
          ))}
        </div>
      )}
      <Field id={id} label="Hostname" hint="A full name, such as app.example.com.">
        <input id={id} className="inp" value={text} placeholder="app.example.com" autoComplete="off" spellCheck={false}
          onChange={(e) => setText(e.target.value)} />
      </Field>
      {name.trim() !== '' && testable === null && (
        <p className="err" role="alert">That isn’t a name to test. Use a full name such as app.example.com, without a wildcard.</p>
      )}
      {testable && explain.isLoading && <p className="muted">Checking the rules</p>}
      {testable && explain.isError && <p className="err" role="alert">Couldn’t check that name: {errorText(explain.error)}</p>}
      {steps.length > 0 && (
        <>
          <ol className="rtest-steps" aria-live="polite">
            {steps.map((s) => (
              <li key={s.title}>
                <span className="dot" style={{ background: KC[s.kind], transform: 'translateY(-1px)' }} />
                <span><span style={{ fontWeight: 500 }}>{s.title}</span> <span className="muted">{s.body}</span></span>
              </li>
            ))}
          </ol>
          {explain.data?.warnings.length ? (
            <ul className="note att" style={{ margin: 0, paddingLeft: 30 }}>{explain.data.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          ) : null}
          <p className="faint" style={{ fontSize: 12, lineHeight: 1.5 }}>
            Which rule wins is TrafegoDNS’s own answer. Where the name goes is an estimate from provider zones; labels on a container or a tunnel can send it elsewhere.
          </p>
        </>
      )}
    </section>
  );
}

/* ---- Forms ---- */

type Scope = 'everywhere' | 'onlyTo' | 'excludeFrom';

function ExclusionDialog({ editing, providers, onClose, onSaved }: {
  editing: Extract<Editing, { form: 'exclusion' }>; providers: Provider[]; onClose: () => void; onSaved: (key: string) => void;
}) {
  const toast = useToast();
  const existing: ExcludedHostname | null = editing.rule?.exclusion ?? null;
  const [pattern, setPattern] = useState(existing?.pattern ?? '');
  const [note, setNote] = useState(existing?.note ?? '');
  const [scope, setScope] = useState<Scope>(editing.scope);
  const [picked, setPicked] = useState<Set<string>>(new Set(existing?.onlyTo ?? existing?.excludeFrom ?? []));
  const [error, setError] = useState<string | null>(null);
  const pid = useId();
  const nid = useId();

  const save = useMutation({
    mutationFn: () => {
      const lists = {
        onlyTo: scope === 'onlyTo' ? [...picked] : null,
        excludeFrom: scope === 'excludeFrom' ? [...picked] : null,
      };
      return existing?.id
        ? excludedHostnamesApi.update(existing.id, { pattern: pattern.trim(), note: note.trim() || null, ...lists })
        : excludedHostnamesApi.create({ pattern: pattern.trim(), note: note.trim() || undefined, ...lists });
    },
    onSuccess: (saved) => {
      toast.push(`${scope === 'everywhere' ? 'Exclusion' : 'Routing rule'} ${existing ? 'saved' : 'added'}`);
      onSaved(`ex:${saved.id}`);
    },
    onError: (e) => setError(errorText(e, 'Couldn’t save the rule. Check the pattern and try again.')),
  });

  const noun = scope === 'everywhere' ? 'exclusion' : 'routing rule';
  const submit = () => {
    if (!pattern.trim()) { setError('Enter a hostname or pattern, such as grafana.example.com or *.home.example.com.'); return; }
    if (scope !== 'everywhere' && picked.size === 0) { setError('Choose at least one provider.'); return; }
    setError(null);
    save.mutate();
  };
  const toggle = (pidv: string) => setPicked((p) => { const n = new Set(p); if (n.has(pidv)) n.delete(pidv); else n.add(pidv); return n; });

  return (
    <Dialog open title={existing ? `Edit ${noun}` : `Add ${noun}`}
      subtitle="Use an exact name, or *. at the start to match every name below a domain (not the domain itself)."
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn p" disabled={save.isPending} onClick={submit}>{existing ? `Save ${noun}` : `Add ${noun}`}</button>
        </>
      )}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }} style={{ display: 'contents' }}>
        {error && <div className="note bad" role="alert">{error}</div>}
        <Field id={pid} label="Hostname or pattern">
          <input id={pid} className="inp" value={pattern} placeholder="*.home.example.com" autoComplete="off" spellCheck={false} onChange={(e) => setPattern(e.target.value)} />
        </Field>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <legend style={{ fontWeight: 500, fontSize: 13, padding: 0, marginBottom: 8 }}>What it does</legend>
          {([
            ['everywhere', 'Never publish', 'Matching names are not written to any provider. Records already there are frozen, not deleted.'],
            ['onlyTo', 'Only to these providers', 'If none of them is available, the name is published nowhere.'],
            ['excludeFrom', 'Never to these providers', 'Routing is otherwise normal.'],
          ] as const).map(([v, label, help]) => (
            <label key={v} className="scope">
              <input type="radio" name="rule-scope" checked={scope === v} onChange={() => setScope(v)} />
              <span>{label}<span className="faint" style={{ display: 'block', fontSize: 13 }}>{help}</span></span>
            </label>
          ))}
        </fieldset>
        {scope !== 'everywhere' && (
          providers.length === 0
            ? <p className="muted">No providers yet. Add one under Providers first.</p>
            : (
              <div className="inner provgrid" role="group" aria-label="Providers">
                {providers.map((p) => (
                  <label key={p.id}>
                    <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                    <span>{p.name}{!p.enabled && <span className="faint"> (disabled)</span>}</span>
                  </label>
                ))}
              </div>
            )
        )}
        <Field id={nid} label="Note (optional)" hint="Why this rule exists. Shown under “Why it exists”.">
          <input id={nid} className="inp" value={note} placeholder="Only reachable on the LAN" onChange={(e) => setNote(e.target.value)} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

const RECORD_TYPES: DNSRecordType[] = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS'];

function OverrideDialog({ rule, providers, onClose, onSaved }: {
  rule: Rule | null; providers: Provider[]; onClose: () => void; onSaved: (key: string) => void;
}) {
  const toast = useToast();
  const o = rule?.override;
  const [hostname, setHostname] = useState(o?.hostname ?? '');
  const [proxied, setProxied] = useState<'inherit' | 'true' | 'false'>(o?.proxied == null ? 'inherit' : o.proxied ? 'true' : 'false');
  const [ttl, setTtl] = useState(o?.ttl != null ? String(o.ttl) : '');
  const [type, setType] = useState<string>(o?.recordType ?? 'inherit');
  const [provider, setProvider] = useState<string>(o?.providerId ?? 'inherit');
  const [content, setContent] = useState(o?.content ?? '');
  const [reason, setReason] = useState(o?.reason ?? '');
  const [enabled, setEnabled] = useState(o?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const ids = { host: useId(), proxy: useId(), ttl: useId(), type: useId(), prov: useId(), content: useId(), reason: useId() };

  const save = useMutation({
    mutationFn: () => {
      const body = {
        hostname: hostname.trim(),
        proxied: proxied === 'inherit' ? null : proxied === 'true',
        ttl: ttl ? parseInt(ttl, 10) : null,
        recordType: type === 'inherit' ? null : (type as DNSRecordType),
        providerId: provider === 'inherit' ? null : provider,
        content: content.trim() || null,
        reason: reason.trim() || null,
        enabled,
      };
      return o ? overridesApi.updateOverride(o.id, body) : overridesApi.createOverride(body);
    },
    onSuccess: (saved) => { toast.push(`Override ${o ? 'saved' : 'added'}`); onSaved(`ov:${saved.id}`); },
    onError: (e) => setError(errorText(e, 'Couldn’t save the override. Check the values and try again.')),
  });

  const submit = () => {
    if (!hostname.trim()) { setError('Enter a hostname, such as app.example.com or *.example.com.'); return; }
    if (ttl && (!/^\d+$/.test(ttl) || parseInt(ttl, 10) < 1)) { setError('TTL must be a whole number of seconds, 1 or more. Leave it empty to use the default.'); return; }
    setError(null);
    save.mutate();
  };

  return (
    <Dialog open wide title={o ? 'Edit override' : 'Add override'}
      subtitle="Change the record for a name. Anything left on “Use the default” is not changed. A container label still beats an override."
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn p" disabled={save.isPending} onClick={submit}>{o ? 'Save override' : 'Add override'}</button>
        </>
      )}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }} style={{ display: 'contents' }}>
        {error && <div className="note bad" role="alert">{error}</div>}
        <Field id={ids.host} label="Hostname" hint="Use *.example.com to cover every name below example.com.">
          <input id={ids.host} className="inp" value={hostname} placeholder="app.example.com" autoComplete="off" spellCheck={false} onChange={(e) => setHostname(e.target.value)} />
        </Field>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14 }}>
          <Field id={ids.proxy} label="Proxy">
            <select id={ids.proxy} className="sel" value={proxied} onChange={(e) => setProxied(e.target.value as typeof proxied)}>
              <option value="inherit">Use the default</option>
              <option value="true">On, through Cloudflare</option>
              <option value="false">Off, direct DNS</option>
            </select>
          </Field>
          <Field id={ids.ttl} label="TTL in seconds">
            <input id={ids.ttl} className="inp" inputMode="numeric" value={ttl} placeholder="Use the default" onChange={(e) => setTtl(e.target.value)} />
          </Field>
          <Field id={ids.type} label="Record type">
            <select id={ids.type} className="sel" value={type} onChange={(e) => setType(e.target.value)}>
              <option value="inherit">Use the default</option>
              {RECORD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </Field>
          <Field id={ids.prov} label="Provider">
            <select id={ids.prov} className="sel" value={provider} onChange={(e) => setProvider(e.target.value)}>
              <option value="inherit">Use the default</option>
              {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        </div>
        <Field id={ids.content} label="Value" hint="For example an IP address. Leave empty to use the default.">
          <input id={ids.content} className="inp" value={content} autoComplete="off" spellCheck={false} onChange={(e) => setContent(e.target.value)} />
        </Field>
        <Field id={ids.reason} label="Reason (optional)">
          <input id={ids.reason} className="inp" value={reason} placeholder="Streaming breaks behind the proxy" onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Toggle checked={enabled} onChange={setEnabled} label="Override is on" />
          <span>{enabled ? 'On' : 'Off: kept, but changes nothing'}</span>
        </div>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function PreservedDialog({ rule, onClose, onSaved }: { rule: Rule | null; onClose: () => void; onSaved: (key: string) => void }) {
  const toast = useToast();
  const p = rule?.preserved;
  const [hostname, setHostname] = useState(p?.hostname ?? '');
  const [reason, setReason] = useState(p?.reason ?? '');
  const [error, setError] = useState<string | null>(null);
  const hid = useId();
  const rid = useId();

  const save = useMutation({
    mutationFn: () => p
      ? preservedHostnamesApi.update(p.id, { reason: reason.trim() || undefined })
      : preservedHostnamesApi.create({ hostname: hostname.trim(), reason: reason.trim() || undefined }),
    onSuccess: (saved) => { toast.push(p ? 'Preserved name saved' : 'Name preserved'); onSaved(`pr:${saved.id}`); },
    onError: (e) => setError(errorText(e, 'Couldn’t save the preserved name. Check the hostname and try again.')),
  });
  const submit = () => {
    if (!hostname.trim()) { setError('Enter a hostname, such as app.example.com or *.example.com.'); return; }
    setError(null);
    save.mutate();
  };

  return (
    <Dialog open title={p ? 'Edit preserved name' : 'Preserve a name'}
      subtitle="When a container goes offline its record is normally cleaned up after the grace period. A preserved name is never cleaned up."
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn p" disabled={save.isPending} onClick={submit}>{p ? 'Save preserved name' : 'Preserve name'}</button>
        </>
      )}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }} style={{ display: 'contents' }}>
        {error && <div className="note bad" role="alert">{error}</div>}
        <Field id={hid} label="Hostname"
          hint={p ? 'The name can’t be changed. Delete it and preserve the new name instead.' : 'The full name, such as app.example.com. *.example.com preserves every name below example.com.'}>
          <input id={hid} className="inp" value={hostname} disabled={!!p} placeholder="app.example.com" autoComplete="off" spellCheck={false} onChange={(e) => setHostname(e.target.value)} />
        </Field>
        <Field id={rid} label="Reason (optional)">
          <input id={rid} className="inp" value={reason} placeholder="Production critical service" onChange={(e) => setReason(e.target.value)} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
