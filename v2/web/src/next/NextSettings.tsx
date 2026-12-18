/**
 * Settings: every setting TrafegoDNS has, grouped by what it does. Changes are collected
 * and saved together. Some are read only when TrafegoDNS starts.
 */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { settingsApi, type SettingValue } from '../api/settings';
import { hostnamesApi } from '../api/hostnames';
import { providersApi } from '../api/providers';
import { useAuthStore } from '../stores';
import { Confirm, Empty, Toggle } from './ui';
import { errorText } from './errorText';
import { useToast } from './toast';
import { TopBar } from './NextLayout';
import {
  categoryName, cleanupPreview, currentText, defaultText, formatMs, optionLabel, pendingChanges, plural,
  problem, settingText, sourceText, tabsFor, ttlAdjustments,
} from './settingsView';
import './settings.css';

const KC = { ok: 'var(--ok)', att: 'var(--att)', bad: 'var(--bad)', tun: 'var(--tun)', off: 'var(--off)' } as const;

export function NextSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuthStore();
  const isAdmin = user?.role === 'admin';
  const [tabId, setTabId] = useState('general');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const [resetting, setResetting] = useState<SettingValue | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [restartNeeded, setRestartNeeded] = useState<string[]>([]);

  const q = useQuery({ queryKey: ['next', 'settings'], queryFn: settingsApi.getSettingsByCategory });
  const providers = useQuery({ queryKey: ['next', 'providers'], queryFn: providersApi.listProviders });
  const names = useQuery({ queryKey: ['next', 'hostnames'], queryFn: hostnamesApi.list, staleTime: 30_000 });

  const byCategory = useMemo(() => q.data ?? {}, [q.data]);
  const all = useMemo(() => Object.values(byCategory).flat(), [byCategory]);
  const tabs = useMemo(() => tabsFor(byCategory), [byCategory]);
  const tab = tabs.find((t) => t.id === tabId) ?? tabs[0];
  const changes = useMemo(() => pendingChanges(all, edits), [all, edits]);
  const changed = Object.keys(changes);
  const value = (s: SettingValue) => edits[s.key] ?? currentText(s);
  const errors = useMemo(() => {
    const e: Record<string, string> = {};
    for (const s of all) {
      const p = edits[s.key] !== undefined ? problem(s, edits[s.key]!) : null;
      if (p) e[s.key] = p;
    }
    return e;
  }, [all, edits]);
  const hasErrors = changed.some((k) => errors[k]);
  const needsRestart = all.filter((s) => s.restartRequired && changes[s.key] !== undefined);

  const save = useMutation({
    mutationFn: async (toSave: Record<string, string>) => {
      const done: Array<{ key: string; restartRequired: boolean }> = [];
      const bad: Record<string, string> = {};
      for (const [key, v] of Object.entries(toSave)) {
        try {
          const r = await settingsApi.updateSetting(key, v);
          done.push({ key, restartRequired: r.restartRequired });
        } catch (e) {
          bad[key] = errorText(e, 'This value was not accepted.');
        }
      }
      return { done, bad };
    },
    onSuccess: ({ done, bad }) => {
      setEdits((prev) => {
        const next = { ...prev };
        for (const d of done) delete next[d.key];
        return next;
      });
      setFailed(bad);
      const restart = done.filter((d) => d.restartRequired).map((d) => d.key);
      setRestartNeeded(restart);
      qc.invalidateQueries({ queryKey: ['next', 'settings'] });
      const failedCount = Object.keys(bad).length;
      if (failedCount > 0) toast.push(`${plural(done.length, 'change')} saved, ${failedCount} not accepted. The ${failedCount === 1 ? 'field shows' : 'fields show'} why.`, true);
      else toast.push(restart.length ? 'Changes saved. Some apply after a restart.' : 'Changes saved and applied');
    },
    onError: (e) => toast.push(`Changes not saved. ${errorText(e)}`, true),
  });

  const reset = useMutation({
    mutationFn: (key: string) => settingsApi.resetSetting(key),
    onSuccess: (_r, key) => {
      setEdits((prev) => { const next = { ...prev }; delete next[key]; return next; });
      setResetting(null);
      qc.invalidateQueries({ queryKey: ['next', 'settings'] });
      toast.push('Setting reset');
    },
    onError: (e) => { setResetting(null); toast.push(`Setting not reset. ${errorText(e)}`, true); },
  });

  const set = (key: string, v: string) => {
    setEdits((p) => ({ ...p, [key]: v }));
    setFailed((p) => { if (!(key in p)) return p; const n = { ...p }; delete n[key]; return n; });
  };

  const term = search.trim().toLowerCase();
  const visible: Array<{ category: string; items: SettingValue[] }> = useMemo(() => {
    if (term) {
      return Object.entries(byCategory)
        .map(([category, items]) => ({
          category,
          items: items.filter((s) => {
            const t = settingText(s);
            return [t.label, t.desc, s.key, s.label].some((x) => x.toLowerCase().includes(term));
          }),
        }))
        .filter((g) => g.items.length > 0);
    }
    return (tab?.categories ?? []).map((c) => ({ category: c, items: byCategory[c] ?? [] })).filter((g) => g.items.length > 0);
  }, [byCategory, tab, term]);

  // Cleanup preview uses the values as they would be after saving.
  const cleanupEnabled = (() => {
    const s = all.find((x) => x.key === 'cleanup_orphaned');
    return s ? value(s) === 'true' : false;
  })();
  const graceSetting = all.find((x) => x.key === 'cleanup_grace_period');
  const graceRaw = graceSetting ? value(graceSetting) : '';
  const graceMinutes = graceSetting && !problem(graceSetting, graceRaw) ? parseInt(graceRaw, 10) : null;
  const preview = useMemo(
    () => cleanupPreview({ enabled: cleanupEnabled, graceMinutes }, names.data ?? [], now),
    [cleanupEnabled, graceMinutes, names.data, now],
  );

  const subtitle = q.isError
    ? 'Couldn’t load settings. Check that TrafegoDNS is running, then reload.'
    : 'Most changes apply as soon as you save. A few are read only when TrafegoDNS starts.';

  return (
    <>
      <TopBar crumb="Account" title="Settings" subtitle={subtitle}>
        <label className="search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span style={{ position: 'absolute', left: -9999 }}>Search settings</span>
          <input type="search" placeholder="Search settings" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </TopBar>
      <main className="page">
        {!isAdmin && !q.isLoading && (
          <div className="note att" role="status">Only admins can change settings. You can see the current values.</div>
        )}
        {restartNeeded.length > 0 && (
          <div className="note att" role="status">
            Saved. These apply after TrafegoDNS restarts: {restartNeeded.map((k) => { const s = all.find((x) => x.key === k); return s ? settingText(s).label : k; }).join(', ')}.
          </div>
        )}

        {q.isError ? (
          <section className="card"><Empty title="Settings didn’t load" body={errorText(q.error, 'TrafegoDNS did not answer.')} action={<button type="button" className="btn" onClick={() => q.refetch()}>Try again</button>} /></section>
        ) : (
          <div className="st-wrap">
            <nav aria-label="Settings sections" className="card st-nav">
              {q.isLoading && Array.from({ length: 5 }, (_, i) => <div key={i} className="skel" style={{ margin: '9px 12px', width: 100 }} />)}
              {tabs.map((t) => {
                const dirty = t.categories.some((c) => (byCategory[c] ?? []).some((s) => changes[s.key] !== undefined));
                return (
                  <button key={t.id} type="button" className={!term && t.id === tab?.id ? 'tab on' : 'tab'} aria-pressed={!term && t.id === tab?.id}
                    onClick={() => { setSearch(''); setTabId(t.id); }}>
                    {t.label}
                    {dirty && <span className="mark" role="img" aria-label="Has unsaved changes" />}
                  </button>
                );
              })}
            </nav>

            <section aria-label={term ? 'Search results' : tab?.label ?? 'Settings'} className="card st-panel">
              <div className="st-head">
                <h2>{term ? 'Search results' : tab?.label ?? 'Settings'}</h2>
                <p className="faint" style={{ marginTop: 4, fontSize: 13 }}>
                  {term ? `${plural(visible.reduce((n, g) => n + g.items.length, 0), 'setting')} match “${search.trim()}”.` : tab?.note}
                </p>
              </div>
              {q.isLoading && Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="st-row"><div className="st-info"><div className="skel" style={{ width: 200, marginBottom: 8 }} /><div className="skel" style={{ width: '70%' }} /></div><div className="skel" style={{ width: 160, height: 36 }} /></div>
              ))}
              {!q.isLoading && visible.length === 0 && (
                <p className="muted" style={{ padding: '20px' }}>{term ? 'No settings match. Try another word.' : 'Nothing to set here.'}</p>
              )}
              {visible.map((g) => (
                <div key={g.category} style={{ display: 'contents' }}>
                  {(term || (tab?.categories.length ?? 0) > 1) && <h3 className="st-sub" style={{ margin: 0, fontWeight: 500 }}>{categoryName(g.category)}</h3>}
                  {g.items.map((s) => (
                    <Row key={s.key} s={s} v={value(s)} editable={isAdmin} dirty={changes[s.key] !== undefined}
                      error={errors[s.key] ?? failed[s.key]} onChange={(v) => set(s.key, v)} onReset={() => setResetting(s)}
                      extra={s.key === 'dns_default_ttl' ? <TtlNote s={s} v={value(s)} all={all} edits={edits} providers={providers.data ?? []} /> : null} />
                  ))}
                </div>
              ))}
              <div className={changed.length ? 'st-bar on' : 'st-bar'}>
                <span className="msg" role="status">
                  {changed.length ? plural(changed.length, 'unsaved change') : 'Everything is saved.'}
                  {needsRestart.length > 0 && ` ${plural(needsRestart.length, 'change')} will apply after a restart.`}
                </span>
                <button type="button" className="btn" disabled={!changed.length || save.isPending} onClick={() => { setEdits({}); setFailed({}); }}>Discard</button>
                <button type="button" className="btn p" disabled={!isAdmin || !changed.length || hasErrors || save.isPending} onClick={() => save.mutate(changes)}>
                  {save.isPending ? 'Saving' : 'Save changes'}
                </button>
              </div>
            </section>

            <aside aria-label="With these values" className="card st-side">
              <h2>With these values</h2>
              {graceSetting ? (
                <>
                  <p style={{ lineHeight: 1.55 }}>{preview.sentence}</p>
                  {cleanupEnabled && graceMinutes !== null && (
                    <div>
                      <div className="st-line" aria-hidden="true" />
                      <div className="faint" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginTop: 6 }}>
                        <span>Router goes away</span><span>Removed after {plural(graceMinutes, 'minute')}</span>
                      </div>
                    </div>
                  )}
                  {names.isLoading ? <div className="skel" style={{ height: 60 }} /> : preview.cases.length > 0 ? (
                    <div className="inner" style={{ padding: '6px 4px' }}>
                      <table className="tbl" style={{ fontSize: 13 }}>
                        <caption style={{ position: 'absolute', left: -9999 }}>What would happen to your names</caption>
                        <tbody>
                          {preview.cases.map((c) => (
                            <tr key={c.sub + c.zone}>
                              <td style={{ padding: '9px 12px', borderTop: 0, wordBreak: 'break-all' }}><span style={{ fontWeight: 500 }}>{c.sub}</span><span className="zone">{c.zone}</span></td>
                              <td style={{ padding: '9px 12px', borderTop: 0 }}><span className="st"><span className="dot" style={{ background: KC[c.kind] }} />{c.out}</span></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="muted" style={{ fontSize: 13 }}>
                      {names.isError ? 'Your names could not be loaded, so there are no examples.' : 'No name is waiting for removal, preserved or excluded right now.'}
                    </p>
                  )}
                  <p className="faint" style={{ fontSize: 13 }}>
                    Preserved and excluded names are never removed: {preview.preserved} preserved, {preview.excluded} excluded.
                  </p>
                </>
              ) : (
                <p className="muted">The cleanup settings are not available, so there is nothing to preview.</p>
              )}
            </aside>
          </div>
        )}
      </main>

      <Confirm open={!!resetting} title="Reset this setting?" confirm="Reset setting" busy={reset.isPending}
        onClose={() => setResetting(null)} onConfirm={() => resetting && reset.mutate(resetting.key)}
        body={resetting && (
          <>
            This removes the value saved for <strong>{settingText(resetting).label}</strong>. TrafegoDNS goes back to the value from
            {resetting.envVar ? ` the environment variable ${resetting.envVar} if it is set, otherwise the default` : ' the default'} ({defaultText(resetting)}).
            {resetting.restartRequired && ' It applies after a restart.'}
          </>
        )} />
    </>
  );
}

function TtlNote({ s, v, all, edits, providers }: {
  s: SettingValue; v: string; all: SettingValue[]; edits: Record<string, string>;
  providers: Array<{ name: string; features?: { ttlMin: number; ttlMax: number } }>;
}) {
  const ov = all.find((x) => x.key === 'dns_default_ttl_override');
  const overrideOn = ov ? (edits[ov.key] ?? currentText(ov)) === 'true' : false;
  const ttl = problem(s, v) ? NaN : parseInt(v, 10);
  const list = ttlAdjustments(ttl, overrideOn, providers);
  if (list.length === 0) return null;
  return (
    <div className="note att" style={{ flexBasis: '100%' }}>
      Some providers cannot use {ttl} seconds and will use their own limit instead:{' '}
      {list.map((p) => `${p.name} uses ${p.used} seconds (its ${p.why === 'min' ? 'minimum' : 'maximum'})`).join('; ')}.
    </div>
  );
}

function Row({ s, v, editable, dirty, error, onChange, onReset, extra }: {
  s: SettingValue; v: string; editable: boolean; dirty: boolean; error?: string;
  onChange: (v: string) => void; onReset: () => void; extra?: React.ReactNode;
}) {
  const t = settingText(s);
  const id = `setting-${s.key}`;
  const descId = `${id}-d`;
  const isSwitch = s.type === 'boolean';
  return (
    <div className={dirty ? 'st-row dirty' : 'st-row'} style={{ rowGap: 12 }}>
      <div className="st-info">
        <label htmlFor={isSwitch ? undefined : id} id={`${id}-l`} style={{ fontWeight: 500, display: 'block' }}>{t.label}</label>
        <div className="muted" id={descId} style={{ fontSize: 13, marginTop: 3, lineHeight: 1.5 }}>{t.desc}</div>
        <div className="faint" style={{ fontSize: 12, marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span>{sourceText(s)}</span>
          {s.restartRequired && <span className="pill att" style={{ padding: '0 8px', fontSize: 12 }}>Applies after a restart</span>}
          {dirty && <span className="pill att" style={{ padding: '0 8px', fontSize: 12 }}>Unsaved</span>}
          {editable && s.source === 'database' && (
            <button type="button" className="btn sm" style={{ minHeight: 24, padding: '0 8px', fontSize: 12 }} onClick={onReset}>Reset to default</button>
          )}
        </div>
      </div>
      <div className={isSwitch ? 'st-ctl sw-ctl' : 'st-ctl'}>
        {isSwitch ? (
          <Toggle checked={v === 'true'} label={t.label} disabled={!editable} onChange={(on) => onChange(on ? 'true' : 'false')} />
        ) : s.type === 'select' && s.options ? (
          <select id={id} className="sel" value={v} disabled={!editable} aria-describedby={descId} onChange={(e) => onChange(e.target.value)}>
            {s.options.map((o) => <option key={o} value={o}>{optionLabel(s, o)}</option>)}
          </select>
        ) : s.type === 'number' ? (
          <div className="st-num">
            <input id={id} className="inp" type="text" inputMode="numeric" value={v} disabled={!editable} aria-invalid={!!error} aria-describedby={descId}
              onChange={(e) => onChange(e.target.value)} placeholder={String(s.default)} />
            {t.unit && <span className="st-unit">{t.unit}</span>}
          </div>
        ) : (
          <input id={id} className="inp" type="text" value={v} disabled={!editable} aria-invalid={!!error} aria-describedby={descId}
            onChange={(e) => onChange(e.target.value)} placeholder={defaultText(s) === 'empty' ? '' : `Default: ${defaultText(s)}`} />
        )}
        {s.type === 'number' && t.unit === 'ms' && !error && formatMs(parseInt(v, 10)) && <span className="faint" style={{ fontSize: 12, textAlign: 'right' }}>{formatMs(parseInt(v, 10))}</span>}
        {error && <span className="err" role="alert">{error}</span>}
      </div>
      {extra}
    </div>
  );
}
