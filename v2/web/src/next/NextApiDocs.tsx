/**
 * API reference: every endpoint the web app uses, with who can call it, the API key scope
 * that opens it and a request you can copy.
 */
import { useMemo, useState } from 'react';
import { TopBar } from './NextLayout';
import { useToast } from './toast';
import { apiGroups } from './apiEndpoints';
import { answers, bodyFields, curlExample, entries, filterEntries, whoCanCall, keyAccess, type Entry, type Method } from './apiDocs';
import './apidocs.css';

const MC: Record<string, string> = { GET: 'var(--ok)', POST: 'var(--tun)', PUT: 'var(--att)', PATCH: 'var(--att)', DELETE: 'var(--bad)' };
const TONE = { ok: 'var(--ok)', att: 'var(--att)', bad: 'var(--bad)', off: 'var(--off)' } as const;
const METHODS: Array<Method | 'all'> = ['all', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export function NextApiDocs() {
  const all = useMemo(() => entries(apiGroups), []);
  const [search, setSearch] = useState('');
  const [method, setMethod] = useState<Method | 'all'>('all');
  const [selKey, setSelKey] = useState<string | null>(null);
  const shown = useMemo(() => filterEntries(all, search, method), [all, search, method]);
  const current = shown.find((x) => x.key === selKey) ?? shown[0] ?? null;

  const groups = useMemo(() => {
    const out: Array<{ name: string; items: Entry[] }> = [];
    for (const x of shown) {
      const last = out[out.length - 1];
      if (last && last.name === x.group.name) last.items.push(x);
      else out.push({ name: x.group.name, items: [x] });
    }
    return out;
  }, [shown]);

  return (
    <>
      <TopBar crumb="Account" title="API reference" subtitle={`Everything the web app does, over HTTP. ${all.length} endpoints. Answers are JSON, with the result in data.`}>
        <label className="search">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <span style={{ position: 'absolute', left: -9999 }}>Search endpoints</span>
          <input type="search" placeholder="Search endpoints" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      </TopBar>
      <main className="page">
        <section aria-label="Before you start" className="card" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', overflow: 'hidden' }}>
          {[
            ['Base URL', <code key="b" className="ad-code">{window.location.origin}/api/v1</code>, 'Every path below starts with /api/v1.'],
            ['Signing in', <code key="a" className="ad-code">X-API-Key: YOUR_KEY</code>, <>Or send a sign-in token as <code className="ad-code">Authorization: Bearer</code>. Make a key on your account page.</>],
            ['Who can do what', <span key="w">Read, write or admin</span>, 'Read views data. Write changes it. Admin covers settings, providers and users.'],
          ].map(([t, v, s], i) => (
            <div key={i} style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 4, borderRight: '1px solid var(--line2)' }}>
              <span className="muted" style={{ fontSize: 13 }}>{t}</span>
              <span style={{ fontWeight: 500, wordBreak: 'break-all' }}>{v}</span>
              <span className="faint" style={{ fontSize: 13 }}>{s}</span>
            </div>
          ))}
        </section>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
          <nav aria-label="Endpoints" className="card ad-nav">
            <div role="group" aria-label="Method" className="seg" style={{ marginBottom: 4 }}>
              {METHODS.map((m) => (
                <button key={m} type="button" className={method === m ? 'on' : ''} aria-pressed={method === m} onClick={() => setMethod(m)} style={{ padding: '5px 6px', fontSize: 12 }}>
                  {m === 'all' ? 'All' : m === 'DELETE' ? 'DEL' : m}
                </button>
              ))}
            </div>
            {groups.map((g) => (
              <div key={g.name} style={{ display: 'contents' }}>
                <div className="ad-grp">{g.name}</div>
                {g.items.map((x) => (
                  <button key={x.key} type="button" className="ad-item" aria-pressed={x === current} onClick={() => setSelKey(x.key)}>
                    <span className="ad-m" style={{ color: MC[x.endpoint.method] }}>{x.endpoint.method}</span>
                    <span className="ad-p ad-code">{x.endpoint.path}</span>
                  </button>
                ))}
              </div>
            ))}
            {shown.length === 0 && (
              <p className="muted" style={{ padding: 12 }}>
                No endpoints match {search ? `“${search}”` : 'this filter'}. Try a shorter search or <button type="button" className="btn sm" onClick={() => { setSearch(''); setMethod('all'); }}>Clear filters</button>
              </p>
            )}
          </nav>
          {current && <Detail x={current} />}
        </div>
      </main>
    </>
  );
}

function Detail({ x }: { x: Entry }) {
  const toast = useToast();
  const e = x.endpoint;
  const curl = curlExample(x, window.location.origin);
  const fields = bodyFields(e);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(curl);
      toast.push('Request copied');
    } catch {
      toast.push('Couldn’t copy. Select the request and copy it by hand.', true);
    }
  };
  return (
    <section aria-label="Endpoint" className="card" style={{ flex: '999 1 520px', minWidth: 0, padding: 24, display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, color: MC[e.method] }}>{e.method}</span>
          <span className="ad-code" style={{ fontSize: 16, wordBreak: 'break-all' }}>{x.fullPath}</span>
        </div>
        <p style={{ margin: '10px 0 0', lineHeight: 1.55, maxWidth: '72ch' }}>{e.description}</p>
        <p className="faint" style={{ margin: '6px 0 0', fontSize: 13 }}>{x.group.name}: {x.group.description}</p>
      </div>
      <dl className="ad-kv">
        <dt>Who can call it</dt><dd>{whoCanCall(e)}</dd>
        <dt>Sign-in</dt><dd>{e.auth === 'none' ? 'Not needed' : 'Required'}</dd>
        <dt>API key scope</dt><dd>{keyAccess(x.group, e)}</dd>
      </dl>
      {fields.length > 0 && (
        <div>
          <h2 style={{ fontSize: 14, marginBottom: 8 }}>Request body</h2>
          <div className="inner" style={{ overflowX: 'auto' }}>
            <table className="tbl">
              <thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Required</th></tr></thead>
              <tbody>
                {fields.map((f) => (
                  <tr key={f.name}><td className="ad-code">{f.name}</td><td className="ad-code muted">{f.type}</td><td className="muted">{f.optional ? 'Optional' : 'Yes'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div>
        <h2 style={{ fontSize: 14, marginBottom: 10 }}>Answers</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {answers(e).map((a) => (
            <div key={a.code} style={{ display: 'flex', gap: 12 }}>
              <span className="st" style={{ width: 92, flexShrink: 0 }}><span className="dot" style={{ background: TONE[a.tone] }} />{a.code}</span>
              <span className="muted">{a.text}</span>
            </div>
          ))}
        </div>
      </div>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
          <h2 style={{ fontSize: 14, flex: 1 }}>Example request</h2>
          <button type="button" className="btn sm" onClick={copy}>Copy request</button>
        </div>
        <pre className="ad-pre" tabIndex={0} aria-label="Example request">{curl}</pre>
      </div>
    </section>
  );
}
