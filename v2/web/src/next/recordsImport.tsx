/**
 * Records: import from a file or pasted JSON (preview first), and the sync result.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dnsApi, type ImportRecordsInput, type ImportRecordsResponse } from '../api/dns';
import { Dialog, Field, Toggle } from './ui';
import { useToast } from './toast';
import { errorText } from './errorText';
import { parseImportText, plural, syncSentence, type ProviderInfo } from './recordsLogic';

type SyncResult = Awaited<ReturnType<typeof dnsApi.syncRecords>>;

export function ImportDialog({ open, providers, onClose }: { open: boolean; providers: ProviderInfo[]; onClose: () => void }) {
  if (!open) return null;
  return <ImportBody providers={providers} onClose={onClose} />;
}

function ImportBody({ providers, onClose }: { providers: ProviderInfo[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const usable = providers.filter((p) => p.enabled !== false);
  const [providerId, setProviderId] = useState(usable.length === 1 ? (usable[0] as ProviderInfo).id : '');
  const [text, setText] = useState('');
  const [skip, setSkip] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportRecordsResponse | null>(null);
  const [done, setDone] = useState<ImportRecordsResponse | null>(null);

  const run = useMutation({
    mutationFn: ({ body, dry }: { body: ImportRecordsInput; dry: boolean }) => dnsApi.importRecords({ ...body, dryRun: dry }),
    onSuccess: (r, { dry }) => {
      setError(null);
      if (dry) { setPreview(r); return; }
      setPreview(null);
      setDone(r);
      void qc.invalidateQueries({ queryKey: ['next'] });
      toast.push(r.created === 1 ? 'Record imported' : `${r.created} records imported`);
    },
    onError: (e) => setError(errorText(e, 'The import did not run. Check the file and try again.')),
  });

  const start = (dry: boolean) => {
    setError(null);
    if (!providerId) { setError('Choose which provider the records go to.'); return; }
    const parsed = parseImportText(text);
    if (!parsed.ok) { setError(parsed.error); return; }
    run.mutate({ body: { records: parsed.records, providerId, skipDuplicates: skip }, dry });
  };

  const readFile = (file: File | undefined) => {
    if (!file) return;
    void file.text().then((t) => { setText(t); setPreview(null); setDone(null); setError(null); });
  };

  let footer;
  let body;
  if (done) {
    footer = <button type="button" className="btn p" onClick={onClose}>Done</button>;
    body = (
      <>
        <div className={done.failed ? 'note att' : 'note'} style={done.failed ? undefined : { background: 'var(--ok-bg)' }}>
          Imported {plural(done.created, 'record')}, skipped {done.skipped}, failed {done.failed}.
        </div>
        {done.errors.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {done.errors.map((e, i) => <li key={i} className="err">{e.hostname}: {e.error}</li>)}
          </ul>
        )}
      </>
    );
  } else if (preview) {
    footer = (
      <>
        <button type="button" className="btn" onClick={() => setPreview(null)}>Back</button>
        <button type="button" className="btn p" disabled={preview.created === 0 || run.isPending} onClick={() => start(false)}>
          {run.isPending ? 'Importing' : `Import ${plural(preview.created, 'record')}`}
        </button>
      </>
    );
    body = (
      <>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
          {([['To import', preview.created, 'ok'], ['To skip', preview.skipped, 'att'], ['With errors', preview.failed, 'bad']] as const).map(([l, v, k]) => (
            <div key={l} className="inner" style={{ padding: '10px 12px' }}>
              <div className="faint" style={{ fontSize: 13 }}>{l}</div>
              <div style={{ fontSize: 22, fontWeight: 600, color: v ? `var(--${k})` : undefined }}>{v}</div>
            </div>
          ))}
        </div>
        <div style={{ maxHeight: 280, overflow: 'auto' }}>
          <table className="tbl">
            <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Content</th><th scope="col">Result</th></tr></thead>
            <tbody>
              {preview.preview.map((p, i) => (
                <tr key={i}>
                  <td style={{ wordBreak: 'break-all' }}>{p.hostname}</td>
                  <td>{p.type}</td>
                  <td style={{ wordBreak: 'break-all' }}>{p.content}</td>
                  <td>
                    <span className={`pill ${p.action === 'create' ? 'ok' : p.action === 'skip' ? 'att' : 'bad'}`}>{p.action === 'create' ? 'Import' : p.action === 'skip' ? 'Skip' : 'Error'}</span>
                    {p.reason && <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>{p.reason}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  } else {
    footer = (
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn p" disabled={!text.trim() || run.isPending} onClick={() => start(true)}>
          {run.isPending ? 'Checking' : 'Preview import'}
        </button>
      </>
    );
    body = (
      <>
        <Field id="i-prov" label="Import into" hint="Names that belong to another zone are not converted.">
          <select id="i-prov" className="sel" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            <option value="">Choose a provider</option>
            {usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field id="i-file" label="Records file" hint="A JSON file from Export, or paste the JSON below. Up to 500 records.">
          <input id="i-file" type="file" accept=".json,application/json" onChange={(e) => readFile(e.target.files?.[0])} />
        </Field>
        <Field id="i-text" label="Records as JSON">
          <textarea id="i-text" className="inp" rows={9} spellCheck={false} value={text}
            style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5 }}
            onChange={(e) => { setText(e.target.value); setError(null); }}
            placeholder={'[\n  { "hostname": "app.example.com", "type": "A", "content": "192.0.2.10", "ttl": 300 }\n]'} />
        </Field>
        <label style={{ display: 'flex', alignItems: 'center', gap: 12, cursor: 'pointer' }}>
          <Toggle checked={skip} onChange={setSkip} label="Skip records that already exist" />
          <span>Skip records that already exist</span>
        </label>
      </>
    );
  }

  return (
    <Dialog open wide title="Import records" subtitle="Check the file first. Nothing is created until you confirm." onClose={onClose} footer={footer}>
      {error && <div className="note bad" role="alert">{error}</div>}
      {body}
    </Dialog>
  );
}

export function SyncDialog({ result, onClose }: { result: SyncResult | null; onClose: () => void }) {
  return (
    <Dialog open={!!result} title="Sync finished" subtitle={result ? syncSentence(result) : undefined} onClose={onClose}
      footer={<button type="button" className="btn p" onClick={onClose}>Done</button>}>
      {result && result.details.length > 0 && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 300, overflow: 'auto' }}>
          {result.details.slice(0, 50).map((d, i) => (
            <li key={i} className="inner" style={{ padding: '10px 12px' }}>
              <div style={{ fontWeight: 500, wordBreak: 'break-all' }}>{d.hostname}</div>
              <div className="faint" style={{ fontSize: 13 }}>{d.field}: <span className="diff">{d.oldValue}</span> changed to <span className="diff">{d.newValue}</span></div>
            </li>
          ))}
          {result.details.length > 50 && <li className="faint">and {result.details.length - 50} more changes</li>}
        </ul>
      )}
    </Dialog>
  );
}
