/**
 * Webhooks: signed messages TrafegoDNS sends to your own addresses when something changes or breaks.
 * Pick one to see its recent messages, send a test, edit or delete it.
 */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { format, isToday } from 'date-fns';
import { webhooksApi, type Webhook, type WebhookEventType } from '../api/webhooks';
import { useAuthStore } from '../stores';
import { TopBar } from './NextLayout';
import { Confirm, Dialog, Empty, Field, Toggle } from './ui';
import { useToast } from './toast';
import { errorText } from './errorText';
import { describeDelivery, EVENTS, lastMessage, summarize, validateWebhook, whenSentence, type DeliveryView, type Kind } from './webhooksView';
import './webhooks.css';

const KC: Record<Kind, string> = { ok: 'var(--ok)', att: 'var(--att)', bad: 'var(--bad)', tun: 'var(--tun)', off: 'var(--off)' };
const LIMIT = 48;

function stamp(d: Date): string {
  return isToday(d) ? format(d, 'HH:mm') : format(d, 'MMM d, HH:mm');
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

export function NextWebhooks() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuthStore();
  const canWrite = user?.role !== 'readonly';
  const [selected, setSelected] = useState<string | null>(null);
  const [pickedDelivery, setPickedDelivery] = useState<string | null>(null);
  const [form, setForm] = useState<Webhook | 'new' | null>(null);
  const [removing, setRemoving] = useState<Webhook | null>(null);

  const list = useQuery({ queryKey: ['next', 'webhooks'], queryFn: webhooksApi.listWebhooks, refetchInterval: 30_000 });
  const hooks = useMemo(() => list.data ?? [], [list.data]);
  const current = hooks.find((h) => h.id === selected) ?? hooks[0] ?? null;

  const deliveryQueries = useQueries({
    queries: hooks.map((h) => ({
      queryKey: ['next', 'webhooks', h.id, 'deliveries'],
      queryFn: () => webhooksApi.getDeliveries(h.id, { page: 1, limit: LIMIT }),
      refetchInterval: 15_000,
    })),
  });
  const deliveryData = deliveryQueries.map((q) => q.data);
  const viewsById = useMemo(() => {
    const m = new Map<string, DeliveryView[]>();
    hooks.forEach((h, i) => {
      m.set(h.id, (deliveryData[i]?.deliveries ?? []).map((d) => describeDelivery(d, h.name)));
    });
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hooks, ...deliveryData]);

  const views = current ? viewsById.get(current.id) ?? [] : [];
  const currentIdx = current ? hooks.findIndex((h) => h.id === current.id) : -1;
  const deliveriesLoading = currentIdx >= 0 && deliveryQueries[currentIdx]?.isLoading;
  const total = currentIdx >= 0 ? deliveryData[currentIdx]?.pagination.total ?? null : null;
  const dv = views.find((v) => v.id === pickedDelivery) ?? views[0] ?? null;

  useEffect(() => { setPickedDelivery(null); }, [current?.id]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['next', 'webhooks'] });

  const toggle = useMutation({
    mutationFn: ({ h, enabled }: { h: Webhook; enabled: boolean }) => webhooksApi.updateWebhook(h.id, { enabled }),
    onSuccess: (_r, { h, enabled }) => { toast.push(enabled ? `${h.name} turned on` : `${h.name} turned off`); void refresh(); },
    onError: (e) => toast.push(errorText(e, 'Couldn’t change the webhook. Try again.'), true),
  });

  const test = useMutation({
    mutationFn: (h: Webhook) => webhooksApi.testWebhook(h.id),
    onSuccess: (r, h) => {
      toast.push(r.delivered ? `Test sent to ${h.name}` : `Test to ${h.name} failed: ${r.message}`, !r.delivered);
      void refresh();
    },
    onError: (e) => toast.push(errorText(e, 'Couldn’t send the test. Try again.'), true),
  });

  const remove = useMutation({
    mutationFn: (h: Webhook) => webhooksApi.deleteWebhook(h.id),
    onSuccess: (_r, h) => { toast.push(`Webhook ${h.name} deleted`); setRemoving(null); void refresh(); },
    onError: (e) => toast.push(errorText(e, 'Couldn’t delete the webhook. Try again.'), true),
  });

  const onCount = hooks.filter((h) => h.enabled).length;
  const subtitle = list.isError
    ? 'Couldn’t load webhooks. TrafegoDNS may be restarting; this page tries again every 30 seconds.'
    : 'TrafegoDNS sends a signed message to these addresses when something changes or breaks.';

  return (
    <>
      <TopBar crumb="Automation" title="Webhooks" subtitle={subtitle}>
        {canWrite && <button type="button" className="btn p" onClick={() => setForm('new')}>Add webhook</button>}
      </TopBar>
      <main className="page">
        <section aria-label="Webhooks" className="card" style={{ overflow: 'hidden' }}>
          <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--line2)' }}>
            <p className="muted" style={{ margin: 0 }}>
              {list.isLoading ? 'Loading webhooks' : `${onCount} on, ${hooks.length - onCount} off. Messages that fail are tried again a few times, with longer waits between tries.`}
            </p>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table className="tbl" style={{ minWidth: 640 }}>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Tells it when</th>
                  <th scope="col">On</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Last message</th>
                </tr>
              </thead>
              <tbody>
                {list.isLoading && Array.from({ length: 3 }, (_, i) => (
                  <tr key={i}><td><div className="skel" style={{ width: 160 }} /></td><td><div className="skel" style={{ width: 240 }} /></td><td><div className="skel" style={{ width: 38 }} /></td><td><div className="skel" style={{ width: 80, marginLeft: 'auto' }} /></td></tr>
                ))}
                {hooks.map((h) => {
                  const last = lastMessage(viewsById.get(h.id) ?? [], h);
                  const sel = current?.id === h.id;
                  return (
                    <tr key={h.id} className={sel ? 'row sel' : 'row'} onClick={() => setSelected(h.id)}>
                      <td>
                        <button type="button" aria-pressed={sel} onClick={() => setSelected(h.id)} style={{ all: 'unset', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <span style={{ fontWeight: 500 }}>{h.name}</span>
                          <span className="faint" style={{ fontSize: 13, wordBreak: 'break-all' }}>{hostOf(h.url)}</span>
                        </button>
                      </td>
                      <td className="muted" style={{ maxWidth: 420 }}>{whenSentence(h.events)}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <Toggle checked={h.enabled} label={`${h.name} on`} disabled={!canWrite || toggle.isPending}
                          onChange={(v) => toggle.mutate({ h, enabled: v })} />
                      </td>
                      <td style={{ textAlign: 'right' }}><span className="st"><span className="dot" style={{ background: KC[last.kind] }} />{last.text}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!list.isLoading && !list.isError && hooks.length === 0 && (
              <Empty title="No webhooks yet"
                body="Add one to get a message at your own address when records change, tunnels deploy or something fails."
                action={canWrite ? <button type="button" className="btn p" onClick={() => setForm('new')}>Add webhook</button> : undefined} />
            )}
          </div>
        </section>

        {current && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
            <section aria-label="Messages" className="card" style={{ flex: '999 1 520px', minWidth: 0, overflow: 'hidden' }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: 16, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 260px' }}>
                  <h2>Messages to {current.name}</h2>
                  <p className="faint" style={{ margin: '2px 0 0', fontSize: 13 }}>
                    {deliveriesLoading ? 'Loading messages' : current.enabled ? summarize(views, total) : `Turned off, so nothing is sent. ${summarize(views, total)}`}
                  </p>
                </div>
                {canWrite && (
                  <>
                    <button type="button" className="btn" disabled={test.isPending} onClick={() => test.mutate(current)}>{test.isPending ? 'Sending' : 'Send a test'}</button>
                    <button type="button" className="btn" onClick={() => setForm(current)}>Edit</button>
                    <button type="button" className="btn danger" onClick={() => setRemoving(current)}>Delete webhook</button>
                  </>
                )}
              </div>
              {views.length > 0 && (
                <div style={{ padding: '0 16px 14px' }}>
                  <div className="wh-slots" aria-hidden="true">
                    {[...views].reverse().map((v) => <span key={v.id} style={{ background: KC[v.kind] }} />)}
                  </div>
                  <div className="faint" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginTop: 6 }}>
                    <span>{stamp(views[views.length - 1]!.at)}</span><span>{stamp(views[0]!.at)}</span>
                  </div>
                </div>
              )}
              {!deliveriesLoading && views.length === 0 && (
                <p className="muted" style={{ padding: '0 16px 20px' }}>
                  No messages yet. {canWrite ? 'Use Send a test to check that your address answers.' : 'They show up here once something happens.'}
                </p>
              )}
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl">
                  <tbody>
                    {views.map((v) => (
                      <tr key={v.id} className={v.id === dv?.id ? 'row sel' : 'row'} onClick={() => setPickedDelivery(v.id)}>
                        <td className="faint" style={{ width: 96, whiteSpace: 'nowrap' }}>{stamp(v.at)}</td>
                        <td><button type="button" aria-pressed={v.id === dv?.id} onClick={() => setPickedDelivery(v.id)} style={{ all: 'unset', cursor: 'pointer' }}>{v.say}</button></td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}><span className="st"><span className="dot" style={{ background: KC[v.kind] }} />{v.result}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {dv && (
              <aside aria-label="Selected message" className="card" style={{ flex: '1 1 380px', maxWidth: 540, boxSizing: 'border-box', padding: 22, display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div>
                  <div className="faint" style={{ fontSize: 13 }}>{format(dv.at, 'MMM d, HH:mm:ss')}, {dv.event}</div>
                  <div style={{ fontSize: 18, fontWeight: 600, letterSpacing: '-0.02em', marginTop: 4 }}>{dv.say}</div>
                </div>
                <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>{dv.explain}</p>
                <dl className="wh-kv"><dt>Answer</dt><dd>{dv.code}</dd><dt>Tries</dt><dd>{dv.tries}</dd></dl>
                <div>
                  <div className="wh-lbl">What was sent</div>
                  <pre className="wh-code" tabIndex={0}>{dv.body}</pre>
                </div>
                <div className="inner" style={{ padding: '14px 16px' }}>
                  <div style={{ fontWeight: 500 }}>Checking that a message came from TrafegoDNS</div>
                  <p className="muted" style={{ margin: '6px 0 0', fontSize: 13, lineHeight: 1.5 }}>
                    If you set a secret, compute HMAC-SHA256 with it over the timestamp, a dot and the raw body, and compare it with the <span className="mono">X-Webhook-Signature-V2</span> header. Ignore messages older than 5 minutes.
                  </p>
                </div>
              </aside>
            )}
          </div>
        )}
      </main>

      <WebhookForm target={form} onClose={() => setForm(null)} onSaved={(id) => { if (id) setSelected(id); void refresh(); }} />
      <Confirm open={!!removing} danger busy={remove.isPending} confirm="Delete webhook" title={`Delete ${removing?.name ?? 'webhook'}?`}
        body={<>Webhook <strong>{removing?.name}</strong> stops receiving messages and its message history goes with it. This can’t be undone.</>}
        onConfirm={() => removing && remove.mutate(removing)} onClose={() => setRemoving(null)} />
    </>
  );
}

function WebhookForm({ target, onClose, onSaved }: { target: Webhook | 'new' | null; onClose: () => void; onSaved: (id: string | null) => void }) {
  return (
    <Dialog open={target !== null} title={target === 'new' ? 'Add webhook' : 'Edit webhook'} wide onClose={onClose}
      subtitle="TrafegoDNS sends a signed message to this address when one of the chosen events happens.">
      {target !== null && <FormBody target={target} onClose={onClose} onSaved={onSaved} />}
    </Dialog>
  );
}

function FormBody({ target, onClose, onSaved }: { target: Webhook | 'new'; onClose: () => void; onSaved: (id: string | null) => void }) {
  const toast = useToast();
  const existing = target === 'new' ? null : target;
  const [name, setName] = useState(existing?.name ?? '');
  const [url, setUrl] = useState(existing?.url ?? '');
  const [secret, setSecret] = useState('');
  const [events, setEvents] = useState<WebhookEventType[]>(existing?.events ?? []);
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const [errors, setErrors] = useState<ReturnType<typeof validateWebhook>>({});
  const [failure, setFailure] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const base = { name: name.trim(), url: url.trim(), events, enabled, ...(secret ? { secret } : {}) };
      return existing ? webhooksApi.updateWebhook(existing.id, base) : webhooksApi.createWebhook(base);
    },
    onSuccess: (w) => { toast.push(existing ? `Webhook ${w.name} saved` : `Webhook ${w.name} added`); onSaved(w.id); onClose(); },
    onError: (e) => setFailure(errorText(e, 'Couldn’t save the webhook. Check the address and try again.')),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const v = validateWebhook({ name, url, events });
    setErrors(v);
    setFailure(null);
    if (Object.keys(v).length === 0) save.mutate();
  };

  const flip = (ev: WebhookEventType) => setEvents((cur) => (cur.includes(ev) ? cur.filter((x) => x !== ev) : [...cur, ev]));

  return (
    <form onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {failure && <div className="note bad" role="alert">{failure}</div>}
      <Field id="wh-name" label="Name" error={errors.name}>
        <input id="wh-name" className="inp" value={name} onChange={(e) => setName(e.target.value)} placeholder="Chat alerts" autoComplete="off" />
      </Field>
      <Field id="wh-url" label="Address" error={errors.url} hint="Where messages are sent, for example https://example.com/webhook.">
        <input id="wh-url" className="inp" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/webhook" autoComplete="off" />
      </Field>
      <Field id="wh-secret" label={existing ? 'New secret' : 'Secret (optional)'}
        hint={existing ? 'The current secret is never shown. Leave this empty to keep it, or type a new one to replace it.' : 'Used to sign each message so your receiver can check it came from TrafegoDNS.'}>
        <input id="wh-secret" className="inp" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" placeholder={existing ? 'Keep current secret' : 'Signing secret'} />
      </Field>
      <fieldset className="wh-events" aria-describedby={errors.events ? 'wh-ev-err' : undefined}>
        <legend style={{ fontWeight: 500, marginBottom: 8, padding: 0 }}>Send a message when</legend>
        {EVENTS.map((e) => (
          <label key={e.value}>
            <input type="checkbox" checked={events.includes(e.value)} onChange={() => flip(e.value)} />
            {e.label}
          </label>
        ))}
      </fieldset>
      {errors.events && <span id="wh-ev-err" className="err" role="alert">{errors.events}</span>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <Toggle checked={enabled} onChange={setEnabled} label="Webhook on" />
        <span>{enabled ? 'On, messages are sent' : 'Off, nothing is sent'}</span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn p" disabled={save.isPending}>{save.isPending ? 'Saving' : existing ? 'Save webhook' : 'Add webhook'}</button>
      </div>
    </form>
  );
}
