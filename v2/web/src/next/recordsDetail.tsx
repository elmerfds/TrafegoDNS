/**
 * Records: the aside for the selected record: what it is, who owns it, and what you can do.
 */
import { Link } from '@tanstack/react-router';
import { format, formatDistanceToNowStrict } from 'date-fns';
import type { DNSRecord } from '../api/dns';
import {
  EXTEND_OPTIONS, canPreserve, canProxy, extraFields, fieldLabel, ownershipText, providerMono, providerZone, recordState,
  ttlLabel, type ProviderInfo,
} from './recordsLogic';

function when(iso: string | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  return `${format(d, 'd MMM yyyy, HH:mm')} (${formatDistanceToNowStrict(d)} ago)`;
}

export interface DetailActions {
  onEdit: () => void;
  onDelete: () => void;
  onExtend: (minutes: number) => void;
  onPreserve: () => void;
  onManaged: (managed: boolean) => void;
  busy: boolean;
}

export function RecordDetail({ record: r, provider, graceMinutes, now, canWrite, actions }: {
  record: DNSRecord; provider: ProviderInfo | undefined; graceMinutes: number; now: number; canWrite: boolean; actions: DetailActions;
}) {
  const state = recordState(r, graceMinutes, now);
  const own = ownershipText(r);
  const zone = providerZone(provider);
  const rows: Array<[string, string]> = [
    ['Type', r.type],
    ['Content', r.content],
    ['TTL', `${r.ttl} (${ttlLabel(r.ttl)})`],
  ];
  if (canProxy(r.type) && provider?.features?.proxied) rows.push(['Proxied', r.proxied ? 'Yes' : 'No']);
  for (const f of extraFields(r.type)) {
    const v = r[f];
    if (v !== undefined) rows.push([fieldLabel(f), String(v)]);
  }
  if (r.comment) rows.push(['Comment', r.comment]);
  rows.push(['Source', r.source], ['Last synced', when(r.lastSyncedAt)], ['Created', when(r.createdAt)], ['Updated', when(r.updatedAt)]);
  const web = !r.hostname.startsWith('*.');

  return (
    <aside aria-label="Selected record" className="card" style={{ flex: '1 1 380px', maxWidth: 500, boxSizing: 'border-box', padding: 22, display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em', wordBreak: 'break-all' }}>{r.hostname}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span className={`pill ${state.tone}`}>{state.label}</span>
          <span className={`pill ${r.managed ? 'ok' : 'off'}`}>{own.label}</span>
          <span className="prov"><span className="mono">{providerMono(provider)}</span>{provider?.name ?? 'Unknown provider'}{zone && <span className="zone">{zone}</span>}</span>
        </div>
        <p className="muted" style={{ lineHeight: 1.55 }}>{state.detail} {own.detail}</p>
      </div>

      {r.status === 'orphaned' && !r.forbiddenAt && (
        <div className="note att">
          <div style={{ fontWeight: 500, marginBottom: 6 }}>Orphaned record</div>
          {r.managed
            ? <div>It is deleted when the grace period ends. Give it more time, or preserve the name so cleanup never removes it.</div>
            : <div>This record is not managed, so nothing will be deleted.</div>}
          {canWrite && r.managed && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
              {EXTEND_OPTIONS.map((o) => (
                <button key={o.minutes} type="button" className="btn sm" disabled={actions.busy} onClick={() => actions.onExtend(o.minutes)}>Wait {o.label} more</button>
              ))}
            </div>
          )}
        </div>
      )}

      <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '8px 16px' }}>
        {rows.map(([k, v]) => (
          <div key={k} style={{ display: 'contents' }}>
            <dt className="faint">{k}</dt>
            <dd style={{ margin: 0, wordBreak: 'break-all' }}>{v}</dd>
          </div>
        ))}
      </dl>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <Link to="/next" className="btn sm">See in Hostnames</Link>
        {web && (
          <>
            <a className="btn sm" href={`https://${r.hostname}`} target="_blank" rel="noopener noreferrer">Open https</a>
            <a className="btn sm" href={`http://${r.hostname}`} target="_blank" rel="noopener noreferrer">Open http</a>
          </>
        )}
      </div>

      {canWrite && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, borderTop: '1px solid var(--line2)', paddingTop: 16 }}>
          <button type="button" className="btn p" onClick={actions.onEdit}>Edit record</button>
          {r.managed
            ? <button type="button" className="btn" disabled={actions.busy} onClick={() => actions.onManaged(false)}>Release from TrafegoDNS</button>
            : <button type="button" className="btn" disabled={actions.busy} onClick={() => actions.onManaged(true)}>Let TrafegoDNS manage it</button>}
          {r.status === 'orphaned' && (
            <button type="button" className="btn" disabled={actions.busy || !canPreserve(r.hostname)} onClick={actions.onPreserve}
              title={canPreserve(r.hostname) ? undefined : 'Preserving a wildcard would preserve every name in the zone'}>
              Preserve name
            </button>
          )}
          <button type="button" className="btn danger" onClick={actions.onDelete}>Delete record</button>
        </div>
      )}
      {canWrite && !r.managed && (
        <p className="faint" style={{ fontSize: 13, lineHeight: 1.5 }}>
          Letting TrafegoDNS manage it marks the record as TrafegoDNS's and nothing more: it is not changed or deleted now, and clean-up won’t remove it later, because only records made for containers are cleaned up.
        </p>
      )}
    </aside>
  );
}
