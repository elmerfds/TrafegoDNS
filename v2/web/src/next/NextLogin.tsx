/**
 * Sign in for the new UI. On the left, a field of squares (one per name) whose lit
 * ones draw the TrafegoDNS mark: a source, a hub, three routes out.
 */
import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { isAxiosError } from 'axios';
import { useAuthStore } from '../stores';
import { Logo } from './Logo';
import { useMode } from './theme';
import './next.css';

const COLS = 24;
const ROWS = 15;

interface Cell { cls: string; opacity: number; delay: number }

function buildCells(): Cell[] {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const logo: Record<number, string> = {};
  const put = (r: number, c: number, k: string) => { logo[r * COLS + c] = k; };
  const dot = (r: number, c: number, k: string, centre: string) => {
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) put(r + i, c + j, i || j ? k : centre);
  };
  for (let c = 4; c <= 8; c++) put(7, c, 'cf');
  for (let c = 11; c <= 19; c++) put(7, c, 'dns');
  [[6, 14], [5, 15], [4, 16]].forEach(([r, c]) => put(r, c, 'cf'));
  for (let c = 17; c <= 19; c++) put(4, c, 'cf');
  [[8, 14], [9, 15], [10, 16]].forEach(([r, c]) => put(r, c, 'do'));
  for (let c = 17; c <= 19; c++) put(10, c, 'do');
  dot(7, 2, 'yl', 'no');
  dot(7, 10, 'wh', 'no');
  dot(4, 21, 'cf', 'cf');
  dot(7, 21, 'dns', 'dns');
  dot(10, 21, 'do', 'do');

  const cells: Cell[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const lc = logo[r * COLS + c];
      const dx = (c - COLS / 2) / (COLS / 2);
      const dy = (r - ROWS / 2) / (ROWS / 2);
      const fade = Math.max(0.1, 0.9 - Math.sqrt(dx * dx + dy * dy) * 0.6);
      if (lc) cells.push({ cls: lc === 'no' ? 'no' : `${lc} lit`, opacity: lc === 'no' ? 0 : 0.9, delay: 250 + c * 55 + Math.abs(r - 7) * 25 });
      else cells.push({ cls: rnd() < 0.25 ? 'no' : 'n', opacity: +(fade * 0.16).toFixed(2), delay: 0 });
    }
  }
  return cells;
}

function lockoutMinutes(err: unknown): number | null {
  if (!isAxiosError(err) || err.response?.status !== 429) return null;
  const secs = Number(err.response.headers?.['retry-after']);
  return Number.isFinite(secs) && secs > 0 ? Math.ceil(secs / 60) : 0;
}

function messageOf(err: unknown): string {
  if (isAxiosError(err)) {
    const msg = (err.response?.data as { error?: { message?: string } } | undefined)?.error?.message;
    if (err.response?.status === 401) return 'That username and password don’t match. Check them and try again.';
    if (msg) return msg;
    if (!err.response) return 'TrafegoDNS didn’t answer. Check that it’s running, then try again.';
  }
  return 'Signing in didn’t work. Try again.';
}

export function NextLogin() {
  const navigate = useNavigate();
  const { login, loginWithOIDC, authMode, oidcConfig, clearError } = useAuthStore();
  const { dark, setMode } = useMode();
  const cells = useMemo(buildCells, []);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedFor, setLockedFor] = useState<number | null>(null);

  const showSSO = authMode === 'oidc' && !!oidcConfig;
  const showLocal = authMode === 'local' || (authMode === 'oidc' && !!oidcConfig?.allowLocalLogin);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setLockedFor(null);
    try {
      await login(username, password);
      clearError();
      navigate({ to: '/next' });
    } catch (err) {
      const mins = lockoutMinutes(err);
      if (mins !== null) setLockedFor(mins);
      else setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={dark ? 'tx dark' : 'tx'}>
      <div style={{ minHeight: '100vh', display: 'flex', flexWrap: 'wrap' }}>
        <section aria-label="TrafegoDNS" style={{ flex: '1 1 560px', boxSizing: 'border-box', padding: '48px 56px', display: 'flex', flexDirection: 'column', gap: 32, background: 'var(--side)', borderRight: '1px solid var(--line)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Logo />
            <span style={{ fontWeight: 600, fontSize: 17, letterSpacing: '-0.02em' }}>TrafegoDNS</span>
          </div>
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div aria-hidden="true" style={{ display: 'grid', gridTemplateColumns: `repeat(${COLS}, 1fr)`, gap: 6, width: 'min(620px, 100%)' }}>
              {cells.map((q, i) => (
                <span key={i} className={`sq ${q.cls}`} style={{ opacity: q.opacity, animationDelay: `${q.delay}ms` }} />
              ))}
            </div>
          </div>
          <div style={{ maxWidth: '46ch' }}>
            <h1 style={{ fontSize: 24, letterSpacing: '-0.025em' }}>Your Traefik routes and containers, kept in step with DNS.</h1>
            <p className="muted" style={{ marginTop: 8, lineHeight: 1.55 }}>
              Each square is a name. The lit ones trace the route every name takes: in on the left, through your rules, out to a provider.
            </p>
          </div>
        </section>

        <section aria-label="Sign in" style={{ flex: '1 1 420px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '48px 32px', gap: 18, position: 'relative' }}>
          <div className="seg" role="group" aria-label="Appearance" style={{ position: 'absolute', top: 24, right: 28 }}>
            <button type="button" className={dark ? '' : 'on'} aria-pressed={!dark} onClick={() => setMode('light')}>Light</button>
            <button type="button" className={dark ? 'on' : ''} aria-pressed={dark} onClick={() => setMode('dark')}>Dark</button>
          </div>
          <form className="card" onSubmit={submit} style={{ width: 'min(400px, 100%)', boxSizing: 'border-box', padding: 28, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div>
              <h2 style={{ fontSize: 20, letterSpacing: '-0.02em' }}>Sign in</h2>
              <p className="faint" style={{ marginTop: 4, fontSize: 13 }}>to {window.location.host}</p>
            </div>

            {lockedFor !== null && (
              <div className="note att" role="alert">
                <strong style={{ fontWeight: 600 }}>Too many wrong passwords.</strong>{' '}
                {lockedFor > 0 ? `Try again in ${lockedFor} minute${lockedFor === 1 ? '' : 's'}.` : 'Try again later.'}
                {showSSO && ' Signing in with SSO still works.'}
              </div>
            )}
            {error && <div className="note bad" role="alert">{error}</div>}

            {showSSO && (
              <button type="button" className="btn p" style={{ width: '100%' }} onClick={() => loginWithOIDC('/next')}>
                Sign in with SSO
              </button>
            )}
            {showSSO && showLocal && (
              <div className="faint" style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
                <span style={{ flex: 1, height: 1, background: 'var(--line)' }} />or with a username<span style={{ flex: 1, height: 1, background: 'var(--line)' }} />
              </div>
            )}
            {showLocal && (
              <>
                <div className="fld">
                  <label htmlFor="tx-user">Username</label>
                  <input id="tx-user" className="inp" autoComplete="username" required value={username} onChange={(e) => setUsername(e.target.value)} />
                </div>
                <div className="fld">
                  <label htmlFor="tx-pass">Password</label>
                  <input id="tx-pass" className="inp" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
                </div>
                <button type="submit" className={showSSO ? 'btn' : 'btn p'} style={{ width: '100%' }} disabled={busy}>
                  {busy ? 'Signing in' : 'Sign in'}
                </button>
                <p className="faint" style={{ fontSize: 13 }}>Forgot your password? An admin can set a new one from Users.</p>
              </>
            )}
          </form>
          <a href="/login" className="faint" style={{ fontSize: 13, textDecoration: 'none' }}>Use the current sign-in page</a>
        </section>
      </div>
    </div>
  );
}
