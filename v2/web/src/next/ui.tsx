/**
 * Small shared pieces for the new UI: dialogs, confirmations, switches, notices.
 * Keep screens consistent by using these rather than one-off versions.
 */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useToast } from './toast';

/** Modal dialog on the native <dialog> element: Esc and the close button dismiss it. */
export function Dialog({ open, title, subtitle, onClose, children, footer, wide }: {
  open: boolean; title: string; subtitle?: ReactNode; onClose: () => void;
  children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={wide ? 'dlg wide' : 'dlg'} aria-labelledby={id} onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      {open && (
        <>
          <header className="dlg-h">
            <div>
              <h2 id={id}>{title}</h2>
              {subtitle && <p className="muted" style={{ marginTop: 4 }}>{subtitle}</p>}
            </div>
            <button type="button" className="btn icon" aria-label="Close" onClick={onClose} style={{ border: 0, background: 'transparent' }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
            </button>
          </header>
          <div className="dlg-b">{children}</div>
          {footer && <footer className="dlg-f">{footer}</footer>}
        </>
      )}
    </dialog>
  );
}

/** Ask before something that can't be undone. The confirm button says exactly what happens. */
export function Confirm({ open, title, body, confirm, danger, busy, onConfirm, onClose }: {
  open: boolean; title: string; body: ReactNode; confirm: string; danger?: boolean; busy?: boolean;
  onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Dialog open={open} title={title} onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className={danger ? 'btn danger' : 'btn p'} disabled={busy} onClick={onConfirm}>{confirm}</button>
      </>
    }>
      <div className="muted" style={{ lineHeight: 1.5 }}>{body}</div>
    </Dialog>
  );
}

/** On/off switch. */
export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      className={checked ? 'sw on' : 'sw'} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

/** Labelled form field; pass the input as children with the same id. */
export function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div className="fld">
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? <span className="err" role="alert">{error}</span> : hint && <span className="faint" style={{ fontSize: 13 }}>{hint}</span>}
    </div>
  );
}

/** Empty state: says what's missing and offers the next step. */
export function Empty({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {body && <p className="muted" style={{ maxWidth: '60ch' }}>{body}</p>}
      {action}
    </div>
  );
}

/** Rendered once by the layout. */
export function Toasts() {
  const { items, drop } = useToast();
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <button type="button" key={t.id} className={t.bad ? 'toast bad' : 'toast'} onClick={() => drop(t.id)}>{t.text}</button>
      ))}
    </div>
  );
}
