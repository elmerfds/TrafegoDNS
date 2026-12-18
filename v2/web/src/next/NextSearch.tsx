/**
 * Search palette: Ctrl+K or Cmd+K over any screen of the new UI. Finds hostnames, rules,
 * records, providers, and actions (start with ">" for actions only). Owns its shortcut and
 * its open state (searchStore); the layout mounts it once and can open it from a button.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { dnsApi } from '../api/dns';
import { excludedHostnamesApi } from '../api/excludedHostnames';
import { hostnamesApi } from '../api/hostnames';
import { overridesApi } from '../api/overrides';
import { preservedHostnamesApi } from '../api/preservedHostnames';
import { providersApi } from '../api/providers';
import { SEARCH_REGISTRY } from '../config/searchRegistry';
import { useAuthStore } from '../stores';
import type { RouteBranch } from './hostnameStatus';
import { buildRules, providerZones } from './rulesModel';
import {
  KIND_ORDER, SCOPE_LABEL, cycleScope, describeCount, highlight, listFor, parseQuery, search,
  type Go, type Hit, type HitKind, type Scope,
} from './searchModel';
import { useSearch } from './searchStore';
import { useMode } from './theme';
import { useToast } from './toast';
import { errorText } from './errorText';
import { SYNC_KEY } from './keys';
import './search.css';

const KC = { ok: 'var(--ok)', att: 'var(--att)', bad: 'var(--bad)', tun: 'var(--tun)', off: 'var(--off)', no: 'var(--bad)' } as const;

export function SearchPalette() {
  const { isOpen, close, toggle } = useSearch();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();

  // The shortcut works from anywhere, including inside text fields
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  const sync = useMutation({
    mutationKey: SYNC_KEY,
    mutationFn: hostnamesApi.refresh,
    onSuccess: () => toast.push('Sync finished'),
    onError: (e) => toast.push(`Sync didn’t run: ${errorText(e)}`, true),
    onSettled: () => qc.invalidateQueries({ queryKey: ['next'] }),
  });

  const run = (go: Go) => {
    close();
    if (go.type === 'sync') {
      if (!sync.isPending) { toast.push('Sync started'); sync.mutate(); }
      return;
    }
    void navigate({ to: go.to as never, search: (go.search ?? {}) as never });
  };

  if (!isOpen) return null;
  return createPortal(<Palette onClose={close} onRun={run} />, document.body);
}

function Palette({ onClose, onRun }: { onClose: () => void; onRun: (go: Go) => void }) {
  const { dark } = useMode();
  const { user } = useAuthStore();
  const role = useMemo(() => ({ admin: user?.role === 'admin', canWrite: user?.role !== 'readonly' }), [user?.role]);

  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  // Give focus back to where it was when the palette closes
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => { before?.focus?.(); };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 200);
    return () => clearTimeout(t);
  }, [query]);

  const parsed = parseQuery(query);
  const hostnamesQ = useQuery({ queryKey: ['next', 'hostnames'], queryFn: hostnamesApi.list, staleTime: 30_000 });
  const excluded = useQuery({ queryKey: ['next', 'rules', 'excluded'], queryFn: excludedHostnamesApi.list, staleTime: 30_000 });
  const overrides = useQuery({ queryKey: ['next', 'rules', 'overrides'], queryFn: overridesApi.listOverrides, staleTime: 30_000 });
  const preserved = useQuery({ queryKey: ['next', 'rules', 'preserved'], queryFn: preservedHostnamesApi.list, staleTime: 30_000 });
  const providersQ = useQuery({ queryKey: ['next', 'providers'], queryFn: providersApi.listProviders, staleTime: 30_000 });
  const recordText = parseQuery(debounced).text;
  const recordsQ = useQuery({
    queryKey: ['next', 'search', 'records', recordText],
    queryFn: () => dnsApi.listRecords({ search: recordText, limit: 6 }),
    enabled: !parsed.actionsOnly && recordText.length >= 2,
    staleTime: 30_000,
  });

  const providers = useMemo(() => providersQ.data ?? [], [providersQ.data]);
  const hostnames = useMemo(() => hostnamesQ.data ?? [], [hostnamesQ.data]);
  const rules = useMemo(
    () => buildRules(excluded.data ?? [], overrides.data ?? [], preserved.data ?? []),
    [excluded.data, overrides.data, preserved.data],
  );
  const zones = useMemo(() => [...providerZones(hostnames, providers).values()].filter((z): z is string => !!z), [hostnames, providers]);
  const settings = useMemo(() => SEARCH_REGISTRY.filter((i) => i.category === 'settings'), []);

  const found = useMemo(() => search(query, {
    hostnames, rules, records: recordsQ.data?.records ?? [], providers, settings, role, zones,
  }), [query, hostnames, rules, recordsQ.data, providers, settings, role, zones]);

  const effective: Scope = parsed.actionsOnly ? 'action' : scope;
  const hits = listFor(found.all, effective);
  const at = Math.min(index, Math.max(hits.length - 1, 0));
  const current: Hit | undefined = hits[at];
  const searching = recordsQ.isFetching || (query !== debounced && parseQuery(query).text.length >= 2);
  const loadingData = hostnamesQ.isLoading || excluded.isLoading || providersQ.isLoading;

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [at, hits.length]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case 'Escape': e.preventDefault(); onClose(); break;
      case 'ArrowDown': e.preventDefault(); setIndex(hits.length ? (at + 1) % hits.length : 0); break;
      case 'ArrowUp': e.preventDefault(); setIndex(hits.length ? (at - 1 + hits.length) % hits.length : 0); break;
      case 'Home': if (e.target === input.current && e.ctrlKey) { e.preventDefault(); setIndex(0); } break;
      case 'Enter': e.preventDefault(); if (current) onRun(current.go); break;
      case 'Tab':
        e.preventDefault();
        if (!parsed.actionsOnly) { setScope(cycleScope(scope, found.counts, e.shiftKey)); setIndex(0); }
        break;
      default: break;
    }
  };

  const scopes: Scope[] = parsed.actionsOnly ? ['action'] : ['all', ...KIND_ORDER];
  const grouped = effective === 'all' && hits.length > 0;

  return (
    <div className={dark ? 'tx dark sx-wrap' : 'tx sx-wrap'} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Search" className="card sx-dlg" onKeyDown={onKeyDown}>
        <div className="sx-head">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--t3)" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input
            ref={input} className="inp sx-input" value={query} autoComplete="off" spellCheck={false}
            placeholder="Search names, rules, records, providers, or type > for actions"
            role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-label="Search"
            aria-activedescendant={current ? `${listId}-${at}` : undefined}
            onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
          />
          <span className="faint sx-count" aria-live="polite">{searching ? 'Searching' : describeCount(found.counts[effective])}</span>
          <kbd>esc</kbd>
        </div>

        <div className="sx-scopes" role="group" aria-label="Kind">
          {scopes.map((s) => (
            <button key={s} type="button" tabIndex={-1} className={effective === s ? 'tab on' : 'tab'} aria-pressed={effective === s}
              onClick={() => { setScope(s); setIndex(0); input.current?.focus(); }}>
              {SCOPE_LABEL[s]}<span className="n">{found.counts[s]}</span>
            </button>
          ))}
        </div>

        <div className="sx-body">
          <div ref={list} id={listId} role="listbox" aria-label="Results" className="sx-list">
            {hits.map((h, i) => {
              const showHead = grouped && (i === 0 || hits[i - 1].kind !== h.kind);
              const mark = highlight(h.title, parsed.words);
              return (
                <div key={h.id} style={{ display: 'contents' }}>
                  {showHead && <div className="sx-group" aria-hidden="true">{SCOPE_LABEL[h.kind]}</div>}
                  <div id={`${listId}-${i}`} role="option" aria-selected={i === at} className={i === at ? 'sx-opt on' : 'sx-opt'}
                    onMouseMove={() => { if (i !== at) setIndex(i); }} onClick={() => onRun(h.go)}>
                    <span className="sx-glyph"><Glyph hit={h} /></span>
                    <span className="sx-txt">
                      <span style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
                        {mark.before}{mark.hit && <mark className="sx-mark">{mark.hit}</mark>}{mark.after}<span className="zone">{h.zone}</span>
                      </span>
                      <span className="faint" style={{ fontSize: 13 }}>{h.meta}</span>
                    </span>
                    <span className="faint" style={{ fontSize: 12 }}>{h.typeLabel}</span>
                  </div>
                </div>
              );
            })}
            {hits.length === 0 && (
              <p className="muted" style={{ padding: '24px 12px', lineHeight: 1.5 }}>
                {loadingData && parsed.text
                  ? 'Loading names and rules'
                  : parsed.text
                    ? `Nothing matches “${parsed.text}”${parsed.actionsOnly ? ' among the actions' : ''}. Try a shorter piece of the name.`
                    : 'No actions available.'}
              </p>
            )}
          </div>
          <div className="sx-prev">{current && <PreviewPane hit={current} onRun={() => onRun(current.go)} />}</div>
        </div>

        <div className="faint sx-foot">
          <span><kbd>↑</kbd> <kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>tab</kbd> next kind</span>
          <span style={{ marginLeft: 'auto' }}>Start with <kbd>&gt;</kbd> for actions only</span>
        </div>
      </div>
    </div>
  );
}

function Glyph({ hit }: { hit: Hit }) {
  const b = hit.preview.branches;
  if (b) {
    const col = (x: RouteBranch | undefined) => (!x || x.kind === 'no' || x.kind === 'off' ? 'var(--line)' : KC[x.kind]);
    const trunk = hit.preview.pill ? (hit.preview.pill.kind === 'off' ? 'var(--line)' : KC[hit.preview.pill.kind]) : 'var(--ok)';
    return (
      <svg width="44" height="22" viewBox="0 0 44 22" aria-hidden="true">
        <g fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M24 11 L30 4 H40" stroke={col(b[0])} />
          <path d="M24 11 H40" stroke={col(b[1])} />
          <path d="M24 11 L30 18 H40" stroke={col(b[2])} />
          <path d="M4 11 H24" stroke={trunk} />
        </g>
        <circle cx="4" cy="11" r="2.5" fill="var(--att)" />
        <circle cx="14" cy="11" r="3.5" fill="var(--hub)" />
      </svg>
    );
  }
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--t2)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[hit.kind]}</svg>;
}

const ICONS: Record<HitKind, React.ReactNode> = {
  host: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18" /></>,
  rule: <path d="M4 12h5l4-6h7M9 12h11M13 12l4 6h3" />,
  record: <path d="M4 6h16M4 12h16M4 18h10" />,
  provider: <><rect x="3" y="4" width="18" height="6" rx="2" /><rect x="3" y="14" width="18" height="6" rx="2" /></>,
  action: <path d="M13 3L5 14h6l-1 7 8-11h-6z" />,
};

function PreviewPane({ hit, onRun }: { hit: Hit; onRun: () => void }) {
  const p = hit.preview;
  return (
    <div className="sx-pane">
      <div>
        <div className="faint" style={{ fontSize: 13 }}>{hit.typeLabel}</div>
        <div style={{ fontSize: 19, fontWeight: 600, letterSpacing: '-0.02em', marginTop: 2, overflowWrap: 'anywhere' }}>
          {hit.title}<span className="zone" style={{ fontWeight: 500 }}>{hit.zone}</span>
        </div>
        {p.pill && <span className={`pill ${p.pill.kind}`} style={{ marginTop: 8 }}>{p.pill.label}</span>}
      </div>
      <p className="muted" style={{ lineHeight: 1.55 }}>{p.sentence}</p>
      {p.branches && p.branches.length > 0 && (
        <ul className="inner sx-branches" aria-label="Where it goes">
          {p.branches.map((b, i) => (
            <li key={`${b.name}-${i}`}>
              <span className="dot" style={{ background: b.kind === 'off' ? 'var(--line)' : KC[b.kind] }} />
              <span style={{ fontWeight: 500 }}>{b.name}</span>
              <span className="faint">{b.sub}</span>
            </li>
          ))}
        </ul>
      )}
      {p.facts.length > 0 && (
        <dl className="sx-kv">
          {p.facts.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      )}
      <div style={{ marginTop: 'auto' }}>
        <button type="button" className="btn p" tabIndex={-1} onClick={onRun}>{p.primary} <kbd style={{ background: 'transparent', color: 'inherit', borderColor: 'currentColor', opacity: .7 }}>↵</kbd></button>
      </div>
    </div>
  );
}
