/**
 * Tunnels: Cloudflare Tunnels, their routes and the connector command. Routes labelled on a
 * container are created automatically; routes added here are kept as they are.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { tunnelsApi, type IngressRule, type Tunnel } from '../api/tunnels';
import { useAuthStore } from '../stores';
import { TopBar } from './NextLayout';
import { Confirm, Dialog, Empty, Field } from './ui';
import { useToast } from './toast';
import { errorText } from './errorText';
import { deleteTunnelWarning, isAuto, routeCount, routeOrigin, routeSentence, routeState, splitHostname, statusView, validateRoute, type Kind } from './tunnelView';

const KC: Record<Kind, string> = { ok: 'var(--ok)', att: 'var(--att)', bad: 'var(--bad)', off: 'var(--off)' };
const KEY = ['next', 'tunnels'];

function day(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : format(d, 'MMM d, yyyy');
}

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn sm" aria-label={`Copy ${label}`} onClick={() => {
      void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 2000); });
    }}>{done ? 'Copied' : 'Copy'}</button>
  );
}

function Code({ label, code }: { label: string; code: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}><span style={{ fontWeight: 500, fontSize: 13 }}>{label}</span><Copy text={code} label={label} /></div>
      <pre className="inner" style={{ margin: 0, padding: '12px 14px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.55, color: 'var(--t2)', overflow: 'auto' }}>{code}</pre>
    </div>
  );
}

/** Connector token and commands. The token is a secret: it is fetched only when this opens. */
function ConnectorCommands({ tunnelId }: { tunnelId: string }) {
  const q = useQuery({ queryKey: ['next', 'tunnel-token', tunnelId], queryFn: () => tunnelsApi.getTunnelToken(tunnelId), gcTime: 0, staleTime: 0 });
  if (q.isLoading) return <div className="skel" style={{ height: 60 }} aria-hidden="true" />;
  if (q.isError || !q.data) return <div className="note bad" role="alert">{errorText(q.error, 'Couldn’t load the connector token. Only admins can see it.')}</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Code label="Connector token" code={q.data.token} />
      <Code label="Docker run" code={q.data.dockerRunCommand} />
      <Code label="Docker Compose" code={q.data.dockerComposeSnippet} />
      <p className="faint" style={{ fontSize: 13 }}>Keep the token private. It connects cloudflared to this tunnel, and you can open this again any time.</p>
    </div>
  );
}

export function NextTunnels() {
  const qc = useQueryClient();
  const toast = useToast();
  const role = useAuthStore((s) => s.user?.role);
  const isAdmin = role === 'admin';
  const canWrite = role === 'admin' || role === 'user';
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<Tunnel | null>(null);
  const [deleting, setDeleting] = useState<Tunnel | null>(null);

  const list = useQuery({ queryKey: KEY, queryFn: tunnelsApi.listTunnels });
  const tunnels = list.data ?? [];
  const current = tunnels.find((t) => t.id === selected) ?? tunnels[0] ?? null;

  const remove = useMutation({
    mutationFn: (t: Tunnel) => tunnelsApi.deleteTunnel(t.id),
    onSuccess: () => { toast.push('Tunnel deleted'); setDeleting(null); setSelected(null); void qc.invalidateQueries({ queryKey: ['next'] }); },
    onError: (e) => { toast.push(errorText(e, 'Could not delete the tunnel. Try again.'), true); setDeleting(null); },
  });

  const subtitle = list.isLoading ? 'Loading tunnels'
    : list.isError ? 'Couldn’t load tunnels. Check that TrafegoDNS is running, then reload.'
    : tunnels.length === 0 ? 'Reach services at home without opening a port.'
    : `Reach services at home without opening a port. ${tunnels.length} ${tunnels.length === 1 ? 'tunnel' : 'tunnels'}.`;

  return (
    <>
      <TopBar crumb="Automation" title="Tunnels" subtitle={subtitle} />
      <main className="page">
        <section aria-label="Tunnels" className="card" style={{ overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 16px', borderBottom: '1px solid var(--line2)', flexWrap: 'wrap' }}>
            <p className="muted" style={{ flex: '1 1 300px' }}>A container labelled dns.tunnel gets a route on that tunnel by itself. Tunnels run through the Cloudflare provider.</p>
            {canWrite && <button type="button" className="btn p" onClick={() => setCreating(true)}>Create tunnel</button>}
          </div>
          {list.isLoading && <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }} aria-hidden="true">{[0, 1].map((i) => <div key={i} className="skel" style={{ height: 22 }} />)}</div>}
          {list.isError && <div className="note bad" role="alert" style={{ margin: 16 }}>Couldn’t load tunnels. Reload the page to try again.</div>}
          {list.isSuccess && tunnels.length === 0 && (
            <Empty title="No tunnels yet" body="Tunnels need a Cloudflare provider with an account ID. Add or edit the provider under Providers, then create a tunnel here."
              action={canWrite ? <button type="button" className="btn p" onClick={() => setCreating(true)}>Create tunnel</button> : undefined} />
          )}
          {tunnels.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table className="tbl" style={{ minWidth: 520 }}>
                <thead><tr><th>Tunnel</th><th>Status</th><th style={{ textAlign: 'right' }}>Routes</th><th style={{ textAlign: 'right' }}>Created</th></tr></thead>
                <tbody>
                  {tunnels.map((t) => {
                    const s = statusView(t.status);
                    return (
                      <tr key={t.id} className={t.id === current?.id ? 'row sel' : 'row'} onClick={() => setSelected(t.id)}>
                        <td>
                          <button type="button" aria-pressed={t.id === current?.id} onClick={(e) => { e.stopPropagation(); setSelected(t.id); }} style={{ all: 'unset', cursor: 'pointer', fontWeight: 500 }}>{t.name}</button>
                        </td>
                        <td><span className="st"><span className="dot" style={{ background: KC[s.kind] }} />{s.label}</span></td>
                        <td style={{ textAlign: 'right' }}>{t.ingressRules?.length ?? 0}</td>
                        <td className="faint" style={{ textAlign: 'right' }}>{day(t.createdAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {current && <TunnelDetail key={current.id} tunnel={current} isAdmin={isAdmin} canWrite={canWrite} onDelete={() => setDeleting(current)} />}
      </main>

      {creating && <CreateTunnel onClose={() => setCreating(false)} onCreated={(t) => { setCreating(false); setSelected(t.id); setCreated(t); }} />}
      {created && (
        <Dialog open wide title="Tunnel created" subtitle={`Run cloudflared with this token to connect ${created.name}.`} onClose={() => setCreated(null)}
          footer={<button type="button" className="btn p" onClick={() => setCreated(null)}>Done</button>}>
          {isAdmin ? <ConnectorCommands tunnelId={created.id} /> : <p className="muted">Ask an admin for the connector token. It is under this tunnel’s connector section.</p>}
        </Dialog>
      )}
      <Confirm open={!!deleting} title={`Delete ${deleting?.name ?? 'tunnel'}?`} confirm="Delete tunnel" danger busy={remove.isPending}
        body={deleting ? deleteTunnelWarning(deleting.name) : ''} onConfirm={() => deleting && remove.mutate(deleting)} onClose={() => setDeleting(null)} />
    </>
  );
}

function TunnelDetail({ tunnel, isAdmin, canWrite, onDelete }: { tunnel: Tunnel; isAdmin: boolean; canWrite: boolean; onDelete: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [route, setRoute] = useState<string | null>(null);
  const [editing, setEditing] = useState<IngressRule | 'new' | null>(null);
  const [warn, setWarn] = useState<{ rule: IngressRule; action: 'edit' | 'delete' } | null>(null);
  const [removing, setRemoving] = useState<IngressRule | null>(null);
  const [showConnector, setShowConnector] = useState(false);

  const fresh = useQuery({ queryKey: ['next', 'tunnel', tunnel.id], queryFn: () => tunnelsApi.getTunnel(tunnel.id) });
  const active = fresh.data ?? tunnel;
  const rules = active.ingressRules ?? [];
  const sel = rules.find((r) => r.id === route) ?? rules[0] ?? null;
  const s = statusView(active.status);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['next'] }); };

  const deploy = useMutation({
    mutationFn: () => tunnelsApi.deployTunnel(tunnel.id),
    onSuccess: () => { toast.push('Routes pushed to Cloudflare'); refresh(); },
    onError: (e) => toast.push(errorText(e, 'Could not push the routes. Add at least one route first.'), true),
  });
  const remove = useMutation({
    mutationFn: (r: IngressRule) => tunnelsApi.removeIngressRule(tunnel.id, r.hostname),
    onSuccess: () => { toast.push('Route deleted'); setRemoving(null); refresh(); },
    onError: (e) => { toast.push(errorText(e, 'Could not delete the route. Try again.'), true); setRemoving(null); },
  });

  const guard = (rule: IngressRule, action: 'edit' | 'delete') => {
    if (isAuto(rule)) setWarn({ rule, action });
    else if (action === 'edit') setEditing(rule); else setRemoving(rule);
  };

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
      <section aria-label="Routes" className="card" style={{ flex: '999 1 560px', minWidth: 0, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 240px' }}>
            <h2>Routes on {active.name}</h2>
            <p className="faint" style={{ marginTop: 2, fontSize: 13 }}>{routeCount(rules.length)}. Push them to Cloudflare after you change them.</p>
          </div>
          {isAdmin && <button type="button" className="btn" onClick={() => setEditing('new')}>Add route</button>}
          {canWrite && <button type="button" className="btn p" disabled={deploy.isPending || rules.length === 0} onClick={() => deploy.mutate()}>{deploy.isPending ? 'Pushing' : 'Push routes to Cloudflare'}</button>}
        </div>
        {fresh.isLoading && !tunnel.ingressRules && <div style={{ padding: 16 }}><div className="skel" style={{ height: 22 }} aria-hidden="true" /></div>}
        {rules.length === 0 && !fresh.isLoading && (
          <Empty title="No routes yet" body="A route sends a public name through this tunnel to a service in your network. Label a container with dns.tunnel to add one automatically."
            action={isAdmin ? <button type="button" className="btn" onClick={() => setEditing('new')}>Add route</button> : undefined} />
        )}
        {rules.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table className="tbl" style={{ minWidth: 520 }}>
              <thead><tr><th>Public name</th><th>Service inside your network</th><th>Status</th></tr></thead>
              <tbody>
                {rules.map((r) => {
                  const { sub, zone } = splitHostname(r.hostname);
                  const st = routeState(r);
                  return (
                    <tr key={r.id} className={r.id === sel?.id ? 'row sel' : 'row'} onClick={() => setRoute(r.id)}>
                      <td>
                        <button type="button" aria-pressed={r.id === sel?.id} onClick={(e) => { e.stopPropagation(); setRoute(r.id); }} style={{ all: 'unset', cursor: 'pointer', fontWeight: 500, overflowWrap: 'anywhere' }}>{sub}<span className="zone">{zone}</span></button>
                      </td>
                      <td><div style={{ overflowWrap: 'anywhere' }}>{r.service}{r.path && <span className="faint"> {r.path}</span>}</div><div className="faint" style={{ fontSize: 13 }}>{routeOrigin(r)}</div></td>
                      <td><span className="st"><span className="dot" style={{ background: KC[st.kind] }} />{st.label}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="faint" style={{ padding: '12px 16px', borderTop: '1px solid var(--line2)', fontSize: 13 }}>Each route has a proxied CNAME at Cloudflare that points at the tunnel. Removing a route removes its record.</p>
      </section>

      <aside aria-label="Selected tunnel" className="card" style={{ flex: '1 1 400px', maxWidth: 540, boxSizing: 'border-box', padding: 22, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', overflowWrap: 'anywhere' }}>{active.name}</div>
            <div className="faint" style={{ fontSize: 13, overflowWrap: 'anywhere' }}>Tunnel ID {active.externalTunnelId}</div>
          </div>
          <span className={`pill ${s.kind}`} style={{ marginLeft: 'auto' }}>{s.label}</span>
        </div>

        {sel && (
          <div className="inner" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{sel.hostname}</div>
            <p className="muted" style={{ fontSize: 13, lineHeight: 1.55 }}>{routeSentence(sel, active.name)}</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {isAdmin && <button type="button" className="btn sm" onClick={() => guard(sel, 'edit')}>Edit route</button>}
              {canWrite && <button type="button" className="btn sm danger" onClick={() => guard(sel, 'delete')}>Delete route</button>}
            </div>
          </div>
        )}

        {isAdmin && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2 style={{ fontSize: 14 }}>Connector</h2>
            {!showConnector && <p className="muted" style={{ fontSize: 13 }}>Run cloudflared with this tunnel’s token on a machine that can reach your services.</p>}
            {showConnector && <ConnectorCommands tunnelId={tunnel.id} />}
            <div><button type="button" className="btn" aria-expanded={showConnector} onClick={() => setShowConnector(!showConnector)}>{showConnector ? 'Hide connector command' : 'Show connector command'}</button></div>
          </div>
        )}
        {canWrite && <div><button type="button" className="btn danger" onClick={onDelete}>Delete tunnel</button></div>}
      </aside>

      {editing && <RouteForm key={editing === 'new' ? 'new' : editing.id} tunnelId={tunnel.id} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { toast.push(editing === 'new' ? 'Route added' : 'Route saved'); setEditing(null); refresh(); }} />}
      <Confirm open={!!warn} title="This route is managed automatically" confirm={warn?.action === 'edit' ? 'Edit anyway' : 'Delete anyway'} danger={warn?.action === 'delete'}
        body={<>The route for <strong>{warn?.rule.hostname}</strong> was created from container labels.{warn?.action === 'edit' ? ' Your changes may be overwritten on the next sync.' : ' It comes back if the container is still running.'}</>}
        onConfirm={() => { if (!warn) return; if (warn.action === 'edit') setEditing(warn.rule); else setRemoving(warn.rule); setWarn(null); }} onClose={() => setWarn(null)} />
      <Confirm open={!!removing} title={`Delete ${removing?.hostname ?? 'route'}?`} confirm="Delete route" danger busy={remove.isPending}
        body={<>Traffic to <strong>{removing?.hostname}</strong> will no longer go through this tunnel, and its record at Cloudflare is removed.</>}
        onConfirm={() => removing && remove.mutate(removing)} onClose={() => setRemoving(null)} />
    </div>
  );
}

function RouteForm({ tunnelId, rule, onClose, onSaved }: { tunnelId: string; rule: IngressRule | null; onClose: () => void; onSaved: () => void }) {
  const [hostname, setHostname] = useState(rule?.hostname ?? '');
  const [service, setService] = useState(rule?.service ?? '');
  const [path, setPath] = useState(rule?.path ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const data = { hostname: hostname.trim(), service: service.trim(), ...(path.trim() ? { path: path.trim() } : {}) };
      return rule ? tunnelsApi.updateIngressRule(tunnelId, rule.hostname, data) : tunnelsApi.addIngressRule(tunnelId, data);
    },
    onSuccess: onSaved,
    onError: (e) => setError(errorText(e, 'Could not save the route. Check the details and try again.')),
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const bad = validateRoute(hostname, service);
    if (bad) { setError(bad); return; }
    setError(null); save.mutate();
  };
  return (
    <Dialog open title={rule ? `Edit ${rule.hostname}` : 'Add route'} onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="submit" form="route-form" className="btn p" disabled={save.isPending}>{save.isPending ? 'Saving' : rule ? 'Save route' : 'Add route'}</button>
      </>
    }>
      <form id="route-form" onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {error && <div className="note bad" role="alert">{error}</div>}
        <Field id="rt-host" label="Public name" hint="The name people use, for example app.example.com."><input id="rt-host" className="inp" value={hostname} placeholder="app.example.com" onChange={(e) => setHostname(e.target.value)} /></Field>
        <Field id="rt-svc" label="Service inside your network" hint="Where cloudflared sends the traffic."><input id="rt-svc" className="inp" value={service} placeholder="http://localhost:8080" onChange={(e) => setService(e.target.value)} /></Field>
        <Field id="rt-path" label="Path" hint="Optional. Only send matching paths."><input id="rt-path" className="inp" value={path} placeholder="/" onChange={(e) => setPath(e.target.value)} /></Field>
      </form>
    </Dialog>
  );
}

function CreateTunnel({ onClose, onCreated }: { onClose: () => void; onCreated: (t: Tunnel) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => tunnelsApi.createTunnel({ name: name.trim(), ...(secret.trim() ? { secret: secret.trim() } : {}) }),
    onSuccess: (t) => { toast.push('Tunnel created'); void qc.invalidateQueries({ queryKey: ['next'] }); onCreated(t); },
    onError: (e) => setError(errorText(e, 'Could not create the tunnel. Check that a Cloudflare provider with an account ID exists.')),
  });
  return (
    <Dialog open title="Create tunnel" onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="submit" form="tunnel-form" className="btn p" disabled={create.isPending}>{create.isPending ? 'Creating' : 'Create tunnel'}</button>
      </>
    }>
      <form id="tunnel-form" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) { setError('Give the tunnel a name.'); return; } setError(null); create.mutate(); }} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {error && <div className="note bad" role="alert">{error}</div>}
        <Field id="tn-name" label="Name"><input id="tn-name" className="inp" value={name} placeholder="homelab" onChange={(e) => setName(e.target.value)} /></Field>
        <Field id="tn-secret" label="Secret" hint="Optional. Leave empty and one is generated for you.">
          <input id="tn-secret" className="inp" type="password" autoComplete="new-password" value={secret} onChange={(e) => setSecret(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
}
