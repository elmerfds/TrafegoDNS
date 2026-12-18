/**
 * Records: the add and edit dialog. Adding fans one record out to any number of providers,
 * moving the name (and, for CNAME, MX, SRV and NS, the target) into each provider's zone.
 * Editing changes content, TTL, proxy and the type-specific fields of one record.
 */
import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dnsApi, type DNSRecord, type DNSRecordType, type MultiCreateResult } from '../api/dns';
import { settingsApi } from '../api/settings';
import { Dialog, Field, Toggle } from './ui';
import { useToast } from './toast';
import { errorText } from './errorText';
import {
  EMPTY_FORM, RECORD_TYPES, buildCreate, buildUpdate, canProxy, contentHint, createdSentence, defaultTtl,
  extraFields, fieldLabel, formFromRecord, providerMono, providerZone, resolveForProvider, ttlLabel,
  validateForm, type ExtraField, type ProviderInfo, type RecordForm, type TargetInput,
} from './recordsLogic';

export function RecordDialog({ open, record, providers, onClose }: {
  open: boolean; record: DNSRecord | null; providers: ProviderInfo[]; onClose: () => void;
}) {
  if (!open) return null;
  return record
    ? <EditBody record={record} providers={providers} onClose={onClose} />
    : <CreateBody providers={providers} onClose={onClose} />;
}

/** Number and tag inputs for the fields a type needs. */
function ExtraInputs({ form, set, errors, idp }: {
  form: RecordForm; set: (patch: Partial<RecordForm>) => void; errors: Record<string, string>; idp: string;
}) {
  const fields = extraFields(form.type);
  if (fields.length === 0) return null;
  const hints: Record<ExtraField, string> = {
    priority: form.type === 'MX' ? 'Lower numbers are tried first' : 'Lower numbers are tried first',
    weight: 'Share of traffic among equal priorities',
    port: 'Port the service listens on',
    flags: 'Usually 0',
    tag: 'issue, issuewild or iodef',
  };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
      {fields.map((f) => (
        <Field key={f} id={`${idp}-${f}`} label={fieldLabel(f)} hint={hints[f]} error={errors[f]}>
          <input id={`${idp}-${f}`} className="inp" value={form[f]} inputMode={f === 'tag' ? 'text' : 'numeric'}
            onChange={(e) => set({ [f]: e.target.value } as Partial<RecordForm>)} />
        </Field>
      ))}
    </div>
  );
}

function EditBody({ record, providers, onClose }: { record: DNSRecord; providers: ProviderInfo[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<RecordForm>(() => formFromRecord(record));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const set = (patch: Partial<RecordForm>) => setForm((f) => ({ ...f, ...patch }));
  const provider = providers.find((p) => p.id === record.providerId);
  const supportsProxy = provider?.features?.proxied ?? false;

  const save = useMutation({
    mutationFn: () => dnsApi.updateRecord(record.id, buildUpdate(record, form)),
    onSuccess: () => {
      toast.push('Record saved');
      void qc.invalidateQueries({ queryKey: ['next', 'records'] });
      onClose();
    },
    onError: (e) => setFailure(errorText(e, 'The record was not saved. Check the values and try again.')),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFailure(null);
    const errs = validateForm(form, { mode: 'edit' });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    if (Object.keys(buildUpdate(record, form)).length === 0) {
      setFailure('Nothing has changed yet.');
      return;
    }
    save.mutate();
  };

  return (
    <Dialog open title="Edit record" subtitle={<span>{record.hostname} <span className="faint">({record.type})</span></span>} onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" form="rec-edit" className="btn p" disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save record'}</button>
        </>
      }>
      <form id="rec-edit" onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {failure && <div className="note bad" role="alert">{failure}</div>}
        <p className="faint" style={{ fontSize: 13 }}>
          The name and type can’t be changed. To rename a record, add a new one and delete this one.
        </p>
        <Field id="e-content" label="Content" error={errors.content}>
          <input id="e-content" className="inp" value={form.content} onChange={(e) => set({ content: e.target.value })} placeholder={contentHint(record.type)} />
        </Field>
        <Field id="e-ttl" label="TTL in seconds" hint={/^\d+$/.test(form.ttl) ? ttlLabel(Number(form.ttl)) : undefined} error={errors.ttl}>
          <input id="e-ttl" className="inp" inputMode="numeric" value={form.ttl} onChange={(e) => set({ ttl: e.target.value })} />
        </Field>
        <ExtraInputs form={form} set={set} errors={errors} idp="e" />
        <Field id="e-comment" label="Comment" hint="Saved with the record at providers that support comments.">
          <input id="e-comment" className="inp" value={form.comment} onChange={(e) => set({ comment: e.target.value })} />
        </Field>
        {canProxy(record.type) && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Toggle checked={form.proxied} onChange={(v) => set({ proxied: v })} label="Proxied through the provider" disabled={!supportsProxy} />
            <div>
              <div style={{ fontWeight: 500 }}>Proxied</div>
              <div className="faint" style={{ fontSize: 13 }}>
                {supportsProxy ? 'Traffic goes through the provider’s proxy.' : `${provider?.name ?? 'This provider'} does not offer a proxy.`}
              </div>
            </div>
          </div>
        )}
      </form>
    </Dialog>
  );
}

function CreateBody({ providers: all, onClose }: { providers: ProviderInfo[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const providers = useMemo(() => all.filter((p) => p.enabled !== false), [all]);
  const [form, setForm] = useState<RecordForm>(EMPTY_FORM);
  const [picked, setPicked] = useState<Record<string, TargetInput>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<MultiCreateResult | null>(null);
  const set = (patch: Partial<RecordForm>) => setForm((f) => ({ ...f, ...patch }));

  const settings = useQuery({ queryKey: ['next', 'settings-ttl'], queryFn: () => settingsApi.listSettings(), staleTime: 60_000 });
  const override = settings.data?.find((s) => s.key === 'dns_default_ttl_override')?.value;
  const globalOverride = override === true || override === 'true';
  const ttlSetting = settings.data?.find((s) => s.key === 'dns_default_ttl')?.value;
  const globalTtl = parseInt(String(ttlSetting ?? 300), 10) || 300;

  const toggle = (p: ProviderInfo) => {
    setPicked((cur) => {
      if (cur[p.id]) {
        const next = { ...cur };
        delete next[p.id];
        return next;
      }
      return { ...cur, [p.id]: { providerId: p.id, ttl: String(defaultTtl(p, globalOverride, globalTtl)), proxied: false } };
    });
  };
  const patchTarget = (id: string, patch: Partial<TargetInput>) =>
    setPicked((cur) => (cur[id] ? { ...cur, [id]: { ...cur[id], ...patch } as TargetInput } : cur));

  const targets = providers.filter((p) => picked[p.id]).map((p) => {
    const t = picked[p.id] as TargetInput;
    const r = resolveForProvider(form, p, providers);
    return { ...t, hostname: t.hostname ?? r.hostname, content: t.content ?? r.content };
  });

  const create = useMutation({
    mutationFn: () => dnsApi.multiCreateRecord(buildCreate(form, targets)),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['next'] });
      if (r.failed === 0 && r.duplicates === 0) {
        toast.push(r.created === 1 ? 'Record added' : `${r.created} records added`);
        onClose();
      } else {
        setResult(r);
      }
    },
    onError: (e) => setFailure(errorText(e, 'No record was added. Check the values and try again.')),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFailure(null);
    const errs = validateForm(form, { mode: 'create', targets, providers });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    create.mutate();
  };

  if (result) {
    return (
      <Dialog open title="Add record" subtitle={createdSentence(result)} onClose={onClose}
        footer={<button type="button" className="btn p" onClick={onClose}>Done</button>}>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {result.results.map((r, i) => (
            <li key={`${r.providerId}-${i}`} className="inner" style={{ padding: '10px 12px', display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 500, wordBreak: 'break-all' }}>{r.hostname}</div>
                <div className="faint" style={{ fontSize: 13 }}>{r.providerName}{r.error ? `: ${r.error}` : ''}</div>
              </div>
              <span className={`pill ${r.status === 'created' ? 'ok' : r.status === 'duplicate' ? 'att' : 'bad'}`}>
                {r.status === 'created' ? 'Added' : r.status === 'duplicate' ? 'Already exists' : 'Failed'}
              </span>
            </li>
          ))}
        </ul>
      </Dialog>
    );
  }

  const n = targets.length;
  return (
    <Dialog open wide title="Add record" subtitle="Create one record on one or more providers." onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" form="rec-add" className="btn p" disabled={create.isPending}>
            {create.isPending ? 'Adding' : n > 1 ? `Add on ${n} providers` : 'Add record'}
          </button>
        </>
      }>
      <form id="rec-add" onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {failure && <div className="note bad" role="alert">{failure}</div>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <Field id="c-host" label="Name" hint="The full name, such as app.example.com." error={errors.hostname}>
            <input id="c-host" className="inp" value={form.hostname} onChange={(e) => set({ hostname: e.target.value })} placeholder="app.example.com" autoComplete="off" />
          </Field>
          <Field id="c-type" label="Type" hint={RECORD_TYPES.find((t) => t.value === form.type)?.hint}>
            <select id="c-type" className="sel" value={form.type} onChange={(e) => set({ type: e.target.value as DNSRecordType })}>
              {RECORD_TYPES.map((t) => <option key={t.value} value={t.value}>{t.value}</option>)}
            </select>
          </Field>
        </div>
        <Field id="c-content" label="Content" hint="What the name points to." error={errors.content}>
          <input id="c-content" className="inp" value={form.content} onChange={(e) => set({ content: e.target.value })} placeholder={contentHint(form.type)} autoComplete="off" />
        </Field>
        <ExtraInputs form={form} set={set} errors={errors} idp="c" />
        <Field id="c-comment" label="Comment (optional)" hint="Saved with the record at providers that support comments.">
          <input id="c-comment" className="inp" value={form.comment} onChange={(e) => set({ comment: e.target.value })} />
        </Field>

        <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
          <legend style={{ fontWeight: 500, fontSize: 13, padding: 0, marginBottom: 6 }}>Add it to</legend>
          <p className="faint" style={{ fontSize: 13 }}>Providers in a different zone get the name moved into their zone. You can change it per provider.</p>
          {errors.providers && <span className="err" role="alert">{errors.providers}</span>}
          {providers.length === 0 && <p className="muted">No provider is enabled. Add or enable one on the Providers screen first.</p>}
          {providers.map((p) => {
            const t = picked[p.id];
            const features = p.features;
            const supported = features?.supportedTypes.includes(form.type) ?? true;
            const r = resolveForProvider(form, p, providers);
            const zone = providerZone(p);
            return (
              <div key={p.id} className="inner" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                  <input type="checkbox" checked={!!t} onChange={() => toggle(p)} style={{ width: 16, height: 16 }} />
                  <span className="prov"><span className="mono">{providerMono(p)}</span><span style={{ color: 'var(--t1)', fontWeight: 500 }}>{p.name}</span></span>
                  {zone && <span className="zone">{zone}</span>}
                  {!supported && <span className="faint" style={{ marginLeft: 'auto', fontSize: 13 }}>No {form.type} support</span>}
                </label>
                {t && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingLeft: 26 }}>
                    {errors[`type:${p.id}`] && <span className="err" role="alert">{errors[`type:${p.id}`]}</span>}
                    {(r.hostnameConverted || t.hostname !== undefined) && (
                      <Field id={`c-h-${p.id}`} label={`Name on ${p.name}`} hint="Moved into this provider’s zone.">
                        <input id={`c-h-${p.id}`} className="inp" value={t.hostname ?? r.hostname} onChange={(e) => patchTarget(p.id, { hostname: e.target.value })} />
                      </Field>
                    )}
                    {(r.contentConverted || t.content !== undefined) && (
                      <Field id={`c-c-${p.id}`} label={`Content on ${p.name}`} hint="Moved into this provider’s zone.">
                        <input id={`c-c-${p.id}`} className="inp" value={t.content ?? r.content} onChange={(e) => patchTarget(p.id, { content: e.target.value })} />
                      </Field>
                    )}
                    <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                      <div style={{ width: 200 }}>
                        <Field id={`c-t-${p.id}`} label="TTL in seconds"
                          hint={features ? `${ttlLabel(Number(t.ttl) || 0)}. Allowed ${features.ttlMin} to ${features.ttlMax}.` : undefined}
                          error={errors[`ttl:${p.id}`]}>
                          <input id={`c-t-${p.id}`} className="inp" inputMode="numeric" value={t.ttl} onChange={(e) => patchTarget(p.id, { ttl: e.target.value })} />
                        </Field>
                      </div>
                      {features?.proxied && canProxy(form.type) && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 24 }}>
                          <Toggle checked={t.proxied} onChange={(v) => patchTarget(p.id, { proxied: v })} label={`Proxied on ${p.name}`} />
                          <span>Proxied</span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </fieldset>

        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <Toggle checked={form.preserved} onChange={(v) => set({ preserved: v })} label="Preserve this name" />
          <div>
            <div style={{ fontWeight: 500 }}>Preserve this name</div>
            <div className="faint" style={{ fontSize: 13, lineHeight: 1.5 }}>
              Adds the name to the preserved list so cleanup never removes it, even if Traefik also finds it and the container stops.
              Records you add here are never cleaned up automatically, so this is only needed for that case. Wildcard names are skipped.
            </div>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
