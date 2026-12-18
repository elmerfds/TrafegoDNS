/**
 * Providers: where TrafegoDNS writes records. Add, edit, test, turn on or off, choose the
 * default and remove. Stored secrets are never sent back to the browser; leaving a field
 * empty while editing keeps the saved value.
 */
import { useState } from 'react';
import { urlParam } from './urlParam';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { providersApi, type DiscoverRecordsResult, type Provider, type ProviderType, type TestProviderResult } from '../api/providers';
import { useAuthStore } from '../stores';
import { TopBar } from './NextLayout';
import { Confirm, Dialog, Empty, Field, Toggle } from './ui';
import { useToast } from './toast';
import { errorText } from './errorText';
import {
  PROVIDER_TYPES, RECORD_TYPES, changedCredentials, credentialsForCreate, defaultsOf, defaultsRows, discoverSentence,
  initialCredentials, isMasked, missingField, providerSentence, publicChoice, publicLabel, publicValue, summaryLine,
  typeMeta, typeMono, typeName, withDefault, type PublicChoice,
} from './providerFields';

const KEY = ['next', 'providers'];

function added(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : format(d, 'MMM d, yyyy');
}

export function NextProviders() {
  const qc = useQueryClient();
  const toast = useToast();
  const role = useAuthStore((s) => s.user?.role);
  const isAdmin = role === 'admin';
  const canWrite = role === 'admin' || role === 'user';
  const [selected, setSelected] = useState<string | null>(() => urlParam('open') || null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Provider | null>(null);
  const [deleting, setDeleting] = useState<Provider | null>(null);

  const list = useQuery({ queryKey: KEY, queryFn: providersApi.listProviders });
  const providers = list.data ?? [];
  const current = providers.find((p) => p.id === selected) ?? providers.find((p) => p.isDefault) ?? providers[0] ?? null;

  const remove = useMutation({
    mutationFn: (p: Provider) => providersApi.deleteProvider(p.id),
    onSuccess: () => { toast.push('Provider deleted'); setDeleting(null); setSelected(null); void qc.invalidateQueries({ queryKey: ['next'] }); },
    onError: (e) => { toast.push(errorText(e, 'Could not delete the provider. Try again.'), true); setDeleting(null); },
  });

  const subtitle = list.isLoading ? 'Loading providers'
    : list.isError ? 'Couldn’t load providers. Check that TrafegoDNS is running, then reload.'
    : `Where TrafegoDNS writes records. ${summaryLine(providers)}`;

  return (
    <>
      <TopBar crumb="DNS" title="Providers" subtitle={subtitle} />
      <main className="page">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
          <section aria-label="Providers" className="card" style={{ flex: '999 1 560px', minWidth: 0, overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 16px', borderBottom: '1px solid var(--line2)', flexWrap: 'wrap' }}>
              <p className="muted" style={{ flex: '1 1 300px' }}>
                {isAdmin ? 'Add a provider for each DNS service you want kept in step.' : 'Only admins can add, edit or remove providers.'}
              </p>
              {isAdmin && <button type="button" className="btn p" onClick={() => setAdding(true)}>Add provider</button>}
            </div>
            {list.isLoading && (
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }} aria-hidden="true">
                {[0, 1, 2].map((i) => <div key={i} className="skel" style={{ height: 22 }} />)}
              </div>
            )}
            {list.isError && <div className="note bad" role="alert" style={{ margin: 16 }}>Couldn’t load providers. Reload the page to try again.</div>}
            {list.isSuccess && providers.length === 0 && (
              <Empty title="No providers yet" body="A provider is the DNS service TrafegoDNS writes records to, such as Cloudflare or a Pi-hole on your network."
                action={isAdmin ? <button type="button" className="btn p" onClick={() => setAdding(true)}>Add provider</button> : undefined} />
            )}
            {providers.length > 0 && (
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl" style={{ minWidth: 520 }}>
                  <thead><tr><th>Provider</th><th>Status</th><th>DNS</th><th style={{ textAlign: 'right' }}>Added</th></tr></thead>
                  <tbody>
                    {providers.map((p) => (
                      <tr key={p.id} className={p.id === current?.id ? 'row sel' : 'row'} onClick={() => setSelected(p.id)}>
                        <td>
                          <button type="button" aria-pressed={p.id === current?.id} onClick={(e) => { e.stopPropagation(); setSelected(p.id); }}
                            style={{ all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span className="mono" style={{ height: 26, minWidth: 34 }}>{typeMono(p.type)}</span>
                            <span style={{ display: 'flex', flexDirection: 'column' }}>
                              <span style={{ fontWeight: 500 }}>{p.name}{p.isDefault && <span className="pill tun" style={{ marginLeft: 8, padding: '1px 8px', fontSize: 12 }}>Default</span>}</span>
                              <span className="faint" style={{ fontSize: 13 }}>{typeName(p.type)}</span>
                            </span>
                          </button>
                        </td>
                        <td><span className="st"><span className="dot" style={{ background: p.enabled ? 'var(--ok)' : 'var(--off)' }} />{p.enabled ? 'On' : 'Off'}</span></td>
                        <td className="muted">{publicLabel(p)}</td>
                        <td className="faint" style={{ textAlign: 'right' }}>{added(p.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {current && (
            <Detail key={current.id} provider={current} isAdmin={isAdmin} canWrite={canWrite}
              onEdit={() => setEditing(current)} onDelete={() => setDeleting(current)} />
          )}
        </div>
      </main>

      {adding && <AddProvider onClose={() => setAdding(false)} onAdded={(p) => setSelected(p.id)} />}
      {editing && <EditProvider provider={editing} onClose={() => setEditing(null)} />}
      <Confirm open={!!deleting} title={`Delete ${deleting?.name ?? 'provider'}?`} confirm="Delete provider" danger busy={remove.isPending}
        body={<>TrafegoDNS will stop using <strong>{deleting?.name}</strong>. Records it already wrote stay at the provider; they are not deleted. This can’t be undone.</>}
        onConfirm={() => deleting && remove.mutate(deleting)} onClose={() => setDeleting(null)} />
    </>
  );
}

function Detail({ provider, isAdmin, canWrite, onEdit, onDelete }: {
  provider: Provider; isAdmin: boolean; canWrite: boolean; onEdit: () => void; onDelete: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [test, setTest] = useState<TestProviderResult | null>(null);
  const [found, setFound] = useState<DiscoverRecordsResult | null>(null);

  const full = useQuery({ queryKey: ['next', 'provider', provider.id], queryFn: () => providersApi.getProvider(provider.id) });
  const meta = typeMeta(provider.type);
  const stored = full.data?.credentials ?? {};
  const settings = full.data?.settings ?? provider.settings;
  const rows = defaultsRows(defaultsOf(settings));

  const update = useMutation({
    mutationFn: (data: { enabled?: boolean; isDefault?: boolean }) => providersApi.updateProvider(provider.id, data),
    onSuccess: (_r, v) => {
      toast.push(v.isDefault ? 'Default provider changed' : v.enabled ? 'Provider turned on' : 'Provider turned off');
      void qc.invalidateQueries({ queryKey: ['next'] });
    },
    onError: (e) => toast.push(errorText(e, 'Could not save the change. Try again.'), true),
  });
  const runTest = useMutation({
    mutationFn: () => providersApi.testProvider(provider.id),
    onSuccess: (r) => { setTest(r); },
    onError: (e) => setTest({ connected: false, message: errorText(e, 'The test could not run. Try again.') }),
  });
  const discover = useMutation({
    mutationFn: () => providersApi.discoverRecords(provider.id),
    onSuccess: (r) => { setFound(r); toast.push(r.imported > 0 ? 'Records found' : 'No new records'); void qc.invalidateQueries({ queryKey: ['next'] }); void qc.invalidateQueries({ queryKey: ['dnsRecords'] }); },
    onError: (e) => toast.push(errorText(e, 'Could not look for records. Test the connection first.'), true),
  });

  return (
    <aside aria-label="Selected provider" className="card" style={{ flex: '1 1 400px', maxWidth: 540, boxSizing: 'border-box', padding: 22, display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <span className="mono" style={{ height: 34, minWidth: 44, fontSize: 13 }}>{typeMono(provider.type)}</span>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', overflowWrap: 'anywhere' }}>{provider.name}</div>
          <div className="faint" style={{ fontSize: 13 }}>{typeName(provider.type)}, added {added(provider.createdAt)}</div>
        </div>
        <span className={provider.enabled ? 'pill ok' : 'pill off'} style={{ marginLeft: 'auto' }}>{provider.enabled ? 'On' : 'Off'}</span>
      </div>
      <p className="muted" style={{ lineHeight: 1.55 }}>{providerSentence(provider)}</p>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {canWrite && <button type="button" className="btn" disabled={runTest.isPending} onClick={() => { setTest(null); runTest.mutate(); }}>{runTest.isPending ? 'Testing' : 'Test connection'}</button>}
        {canWrite && <button type="button" className="btn" disabled={discover.isPending || !provider.enabled} onClick={() => discover.mutate()}>{discover.isPending ? 'Looking' : 'Find existing records'}</button>}
        {isAdmin && <button type="button" className="btn" onClick={onEdit}>Edit</button>}
      </div>

      <div aria-live="polite" style={{ display: 'contents' }}>
        {test && <div className={test.connected ? 'note' : 'note bad'} style={test.connected ? { background: 'var(--ok-bg)' } : undefined}><strong>{test.connected ? 'Connected. ' : 'Could not connect. '}</strong>{test.message}</div>}
        {found && <div className="inner" style={{ padding: '12px 14px', fontSize: 13, lineHeight: 1.5 }}>{discoverSentence(found)}</div>}
      </div>

      {isAdmin && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <span>On<span className="faint" style={{ display: 'block', fontSize: 13 }}>When off, nothing is written here.</span></span>
            <Toggle label={`${provider.name} is on`} checked={provider.enabled} disabled={update.isPending} onChange={(v) => update.mutate({ enabled: v })} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <span>Default<span className="faint" style={{ display: 'block', fontSize: 13 }}>Gets names no rule claims. Only one provider is the default.</span></span>
            <Toggle label={`${provider.name} is the default`} checked={provider.isDefault} disabled={update.isPending || provider.isDefault} onChange={(v) => update.mutate({ isDefault: v })} />
          </label>
        </div>
      )}

      <div>
        <h2 style={{ fontSize: 14, marginBottom: 10 }}>Connection</h2>
        {full.isLoading && <div className="skel" style={{ height: 40 }} aria-hidden="true" />}
        {full.isError && <p className="muted">Couldn’t load the connection details.</p>}
        {full.isSuccess && (
          <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(120px,auto) 1fr', gap: '8px 16px', margin: 0 }}>
            {(meta?.fields ?? []).filter((f) => stored[f.key]).map((f) => (
              <div key={f.key} style={{ display: 'contents' }}>
                <dt className="faint">{f.label}</dt>
                <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{f.secret || isMasked(stored[f.key]) ? 'Saved' : stored[f.key]}</dd>
              </div>
            ))}
            <dt className="faint">DNS</dt><dd style={{ margin: 0 }}>{publicLabel(full.data ?? provider)}</dd>
          </dl>
        )}
        <p className="faint" style={{ marginTop: 10, fontSize: 13 }}>Stored encrypted. Secrets are never shown again; leave a field empty when editing to keep it.</p>
      </div>

      {rows.length > 0 && (
        <div>
          <h2 style={{ fontSize: 14, marginBottom: 10 }}>New records look like this</h2>
          <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(120px,auto) 1fr', gap: '8px 16px', margin: 0 }}>
            {rows.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt className="faint">{k}</dt><dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{v}</dd></div>)}
          </dl>
        </div>
      )}

      <p className="faint" style={{ fontSize: 13 }}>Deleting a provider only removes it from TrafegoDNS. Records it wrote stay at {provider.name}.</p>
      {isAdmin && <div><button type="button" className="btn danger" onClick={onDelete}>Delete provider</button></div>}
    </aside>
  );
}

function PublicField({ id, value, onChange }: { id: string; value: PublicChoice; onChange: (v: PublicChoice) => void }) {
  return (
    <Field id={id} label="Public DNS" hint="Public checks skip providers that only answer on your network, such as a Pi-hole.">
      <select id={id} className="sel" value={value} onChange={(e) => onChange(e.target.value as PublicChoice)}>
        <option value="type">Decide by provider type</option>
        <option value="public">Public, answers on the internet</option>
        <option value="local">Local only, answers on my network</option>
      </select>
    </Field>
  );
}

function CredentialInputs({ type, values, setValues, stored, prefix }: {
  type: ProviderType; values: Record<string, string>; setValues: (v: Record<string, string>) => void;
  stored?: Record<string, string>; prefix: string;
}) {
  const meta = typeMeta(type);
  if (!meta) return null;
  return (
    <>
      {meta.fields.map((f) => {
        const id = `${prefix}-${f.key}`;
        const has = !!stored?.[f.key] && (f.secret || isMasked(stored[f.key]));
        return (
          <Field key={f.key} id={id} label={f.label} hint={has ? 'Saved. Leave empty to keep it.' : f.hint}>
            <input id={id} className="inp" type={f.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false}
              placeholder={has ? 'Leave empty to keep the saved value' : f.placeholder}
              value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
          </Field>
        );
      })}
    </>
  );
}

function AddProvider({ onClose, onAdded }: { onClose: () => void; onAdded: (p: Provider) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [type, setType] = useState<ProviderType | null>(null);
  const [name, setName] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [isDefault, setIsDefault] = useState(false);
  const [pub, setPub] = useState<PublicChoice>('type');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TestProviderResult | null>(null);

  const meta = type ? typeMeta(type) : undefined;
  const input = () => ({
    name: name.trim(), type: type!, credentials: credentialsForCreate(type!, values), isDefault, enabled: true, publicDns: publicValue(pub),
  });

  const test = useMutation({
    mutationFn: () => providersApi.testProviderCredentials(input()),
    onSuccess: setResult,
    onError: (e) => setResult({ connected: false, message: errorText(e, 'The test could not run. Try again.') }),
  });
  const create = useMutation({
    mutationFn: () => providersApi.createProvider(input()),
    onSuccess: (p) => { toast.push('Provider added'); void qc.invalidateQueries({ queryKey: ['next'] }); onAdded(p); onClose(); },
    onError: (e) => setError(errorText(e, 'Could not add the provider. Check the details and try again.')),
  });

  const pick = (t: ProviderType) => {
    if (t !== type) { setType(t); setValues({}); setName(`My ${typeName(t)}`); }
  };
  const next = () => {
    setError(null);
    if (step === 1) { if (!type) { setError('Choose a provider type to continue.'); return; } setStep(2); return; }
    if (!name.trim()) { setError('Give the provider a name.'); return; }
    const missing = meta ? missingField(meta.fields, values) : null;
    if (missing) { setError(missing); return; }
    setResult(null); setStep(3); test.mutate();
  };
  const back = () => { setError(null); setStep(step === 3 ? 2 : 1); };

  const title = step === 1 ? 'Add provider' : step === 2 ? `Set up ${typeName(type!)}` : 'Test the connection';
  const failed = !!result && !result.connected;
  return (
    <Dialog open wide title={title} subtitle={`Step ${step} of 3`} onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={step === 1 ? onClose : back}>{step === 1 ? 'Cancel' : 'Back'}</button>
        {step < 3 && <button type="button" className="btn p" onClick={next}>Continue</button>}
        {step === 3 && failed && <button type="button" className="btn" disabled={test.isPending} onClick={() => { setResult(null); test.mutate(); }}>Test again</button>}
        {step === 3 && <button type="button" className={failed ? 'btn' : 'btn p'} disabled={test.isPending || create.isPending} onClick={() => create.mutate()}>{failed ? 'Add without a passing test' : 'Add provider'}</button>}
      </>
    }>
      {error && <div className="note bad" role="alert">{error}</div>}
      {step === 1 && (
        <div role="radiogroup" aria-label="Provider type" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
          {PROVIDER_TYPES.map((t) => (
            <button key={t.type} type="button" role="radio" aria-checked={type === t.type} onClick={() => pick(t.type)}
              className={type === t.type ? 'inner' : 'card'} style={{ textAlign: 'left', padding: 14, font: 'inherit', color: 'inherit', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 6, borderColor: type === t.type ? 'var(--t1)' : undefined }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 500 }}><span className="mono">{t.mono}</span>{t.name}</span>
              <span className="faint" style={{ fontSize: 13 }}>{t.description}</span>
            </button>
          ))}
        </div>
      )}
      {step === 2 && type && (
        <>
          <Field id="np-name" label="Name"><input id="np-name" className="inp" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <CredentialInputs type={type} values={values} setValues={setValues} prefix="np" />
          <PublicField id="np-public" value={pub} onChange={setPub} />
          <label style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Toggle label="Make this the default provider" checked={isDefault} onChange={setIsDefault} />Make this the default provider
          </label>
        </>
      )}
      {step === 3 && (
        <div aria-live="polite">
          {test.isPending && <p className="muted">Testing the connection to {name}.</p>}
          {result?.connected && <div className="note" style={{ background: 'var(--ok-bg)' }}><strong>Connected. </strong>{result.message}</div>}
          {failed && <div className="note bad"><strong>Could not connect. </strong>{result.message} You can go back and fix the details, or add it anyway and test again later.</div>}
        </div>
      )}
    </Dialog>
  );
}

function EditProvider({ provider, onClose }: { provider: Provider; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const meta = typeMeta(provider.type);
  const full = useQuery({ queryKey: ['next', 'provider', provider.id], queryFn: () => providersApi.getProvider(provider.id) });
  return (
    <Dialog open wide title={`Edit ${provider.name}`} subtitle={`${typeName(provider.type)}. The type can’t be changed.`} onClose={onClose}>
      {full.isLoading && <div className="skel" style={{ height: 120 }} aria-hidden="true" />}
      {full.isError && <div className="note bad" role="alert">Couldn’t load the provider. Close this and try again.</div>}
      {full.data && meta && <EditForm provider={full.data} onClose={onClose} onSaved={() => { toast.push('Provider saved'); void qc.invalidateQueries({ queryKey: ['next'] }); onClose(); }} />}
    </Dialog>
  );
}

function EditForm({ provider, onClose, onSaved }: { provider: Provider; onClose: () => void; onSaved: () => void }) {
  const fields = typeMeta(provider.type)?.fields ?? [];
  const [initial] = useState(() => initialCredentials(fields, provider.credentials));
  const [values, setValues] = useState(initial);
  const [name, setName] = useState(provider.name);
  const [pub, setPub] = useState<PublicChoice>(publicChoice(provider.publicDnsOverride));
  const [settings, setSettings] = useState<Record<string, unknown>>(provider.settings ?? {});
  const [error, setError] = useState<string | null>(null);
  const d = defaultsOf(settings);
  const setDefault = (k: Parameters<typeof withDefault>[1], v: string | number | boolean | undefined) => setSettings(withDefault(settings, k, v));

  const save = useMutation({
    mutationFn: () => {
      const creds = changedCredentials(initial, values);
      return providersApi.updateProvider(provider.id, {
        name: name.trim(), settings, publicDns: publicValue(pub),
        ...(Object.keys(creds).length > 0 ? { credentials: creds } : {}),
      });
    },
    onSuccess: onSaved,
    onError: (e) => setError(errorText(e, 'Could not save the provider. Check the details and try again.')),
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setError('Give the provider a name.'); return; }
    const missing = missingField(fields, values, provider.credentials);
    if (missing) { setError(missing); return; }
    setError(null); save.mutate();
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {error && <div className="note bad" role="alert">{error}</div>}
      <Field id="ep-name" label="Name"><input id="ep-name" className="inp" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <CredentialInputs type={provider.type} values={values} setValues={setValues} stored={provider.credentials} prefix="ep" />
      <PublicField id="ep-public" value={pub} onChange={setPub} />
      <fieldset style={{ border: '1px solid var(--line2)', borderRadius: 12, padding: '12px 14px', margin: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <legend style={{ fontWeight: 500, padding: '0 6px' }}>New records look like this</legend>
        <p className="faint" style={{ fontSize: 13 }}>Leave a field empty to use the global default from Settings.</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <Field id="ep-rt" label="Record type">
            <select id="ep-rt" className="sel" value={d.recordType ?? ''} onChange={(e) => setDefault('recordType', e.target.value || undefined)}>
              <option value="">Use the global default</option>
              {RECORD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </Field>
          <Field id="ep-ttl" label="TTL in seconds">
            <input id="ep-ttl" className="inp" type="number" min={1} placeholder="Global default" value={d.ttl ?? ''} onChange={(e) => setDefault('ttl', e.target.value ? parseInt(e.target.value, 10) : undefined)} />
          </Field>
        </div>
        <Field id="ep-content" label="Content" hint={<>Use {'{{public_ip}}'} or {'{{public_ipv6}}'} to fill in your address automatically.</>}>
          <input id="ep-content" className="inp" placeholder="Global default" value={d.content ?? ''} onChange={(e) => setDefault('content', e.target.value)} />
        </Field>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <Field id="ep-ip4" label="Public IPv4 override"><input id="ep-ip4" className="inp" placeholder="Detected automatically" value={d.publicIp ?? ''} onChange={(e) => setDefault('publicIp', e.target.value)} /></Field>
          <Field id="ep-ip6" label="Public IPv6 override"><input id="ep-ip6" className="inp" placeholder="Detected automatically" value={d.publicIpv6 ?? ''} onChange={(e) => setDefault('publicIpv6', e.target.value)} /></Field>
        </div>
        {provider.type === 'cloudflare' && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Toggle label="Proxy new records through Cloudflare" checked={!!d.proxied} onChange={(v) => setDefault('proxied', v)} />Proxy new records through Cloudflare
          </label>
        )}
      </fieldset>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn p" disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save provider'}</button>
      </div>
    </form>
  );
}
