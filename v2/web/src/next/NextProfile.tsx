/**
 * Your account: profile, password, API keys and sessions, plus how the app looks for you.
 */
import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDistanceToNowStrict } from 'date-fns';
import { authApi, type ApiKey, type Session } from '../api/auth';
import { useAuthStore } from '../stores';
import { TopBar } from './NextLayout';
import { Confirm, Empty, Field } from './ui';
import { useToast } from './toast';
import { errorText } from './errorText';
import { useMode } from './theme';
import {
  avatarProblem, describePermissions, expiryDate, isExpired, parsePermissions, passwordChecks,
  permissionsFor, roleCan, roleName, scopesFor, sessionLabel, togglePerm,
} from './profile';
import './profile.css';

type Tab = 'profile' | 'password' | 'keys' | 'sessions';

function when(iso: string | null | undefined, never = 'Never'): string {
  if (!iso) return never;
  return `${formatDistanceToNowStrict(new Date(iso))} ago`;
}
function day(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function NextProfile() {
  const { user, authMode } = useAuthStore();
  const isSso = user?.authProvider === 'oidc';
  const authOn = authMode !== 'none';
  const [tab, setTab] = useState<Tab>('profile');

  const keys = useQuery({ queryKey: ['next', 'api-keys'], queryFn: () => authApi.listApiKeys(), enabled: authOn });
  const sessions = useQuery({ queryKey: ['next', 'sessions'], queryFn: () => authApi.listSessions(), enabled: authOn });

  const tabs: Array<{ id: Tab; label: string; n?: number }> = [
    { id: 'profile', label: 'Profile' },
    ...(!isSso ? [{ id: 'password' as const, label: 'Password' }] : []),
    ...(authOn ? [
      { id: 'keys' as const, label: 'API keys', n: keys.data?.length },
      { id: 'sessions' as const, label: 'Sessions', n: sessions.data?.length },
    ] : []),
  ];
  const active = tabs.some((t) => t.id === tab) ? tab : 'profile';

  const subtitle = user
    ? `Signed in as ${user.username}, ${roleName(user.role)}. ${isSso ? 'Single sign-on, so your provider manages your email and password.' : 'Local sign-in.'}`
    : 'Loading your account';

  return (
    <>
      <TopBar crumb="Account" title="Your account" subtitle={subtitle} />
      <main className="page">
        <div role="group" aria-label="Sections" style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {tabs.map((t) => (
            <button key={t.id} type="button" className={active === t.id ? 'tab on' : 'tab'} aria-pressed={active === t.id} onClick={() => setTab(t.id)}>
              {t.label}{t.n !== undefined && <span className="n">{t.n}</span>}
            </button>
          ))}
        </div>
        {active === 'profile' && <ProfileTab />}
        {active === 'password' && <PasswordTab otherSessions={(sessions.data ?? []).filter((s) => !s.isCurrent).length} />}
        {active === 'keys' && <KeysTab keys={keys.data} loading={keys.isLoading} failed={keys.isError} />}
        {active === 'sessions' && <SessionsTab sessions={sessions.data} loading={sessions.isLoading} failed={sessions.isError} />}
      </main>
    </>
  );
}

// Profile and appearance

function ProfileTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const { user, updateUser } = useAuthStore();
  const { dark, setMode } = useMode();
  const isSso = user?.authProvider === 'oidc';
  const [draft, setEmail] = useState<string | null>(null); // null: show the saved email
  const email = draft ?? user?.email ?? '';
  const [avatar, setAvatar] = useState<string | null | undefined>(undefined); // undefined: unchanged, null: remove
  const [problem, setProblem] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const shownAvatar = avatar === undefined ? user?.avatar : avatar;
  const changed = (!isSso && email !== (user?.email ?? '')) || avatar !== undefined;

  const save = useMutation({
    mutationFn: (data: { email?: string; avatar?: string | null }) => authApi.updateProfile(data),
    onSuccess: (u) => { updateUser(u); setAvatar(undefined); setEmail(null); setProblem(null); qc.invalidateQueries({ queryKey: ['users'] }); toast.push('Profile saved'); },
    onError: (e) => setProblem(errorText(e, 'Couldn’t save your profile. Check the email address and try again.')),
  });

  const pick = (f: File | undefined) => {
    if (!f) return;
    const bad = avatarProblem(f);
    if (bad) { setProblem(bad); return; }
    const r = new FileReader();
    r.onloadend = () => { setAvatar(r.result as string); setProblem(null); };
    r.readAsDataURL(f);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setProblem(null);
    const data: { email?: string; avatar?: string | null } = {};
    if (!isSso && email !== user?.email) data.email = email;
    if (avatar !== undefined) data.avatar = avatar;
    if (Object.keys(data).length === 0) { setProblem('Nothing has changed yet.'); return; }
    save.mutate(data);
  };

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
      <form className="card" onSubmit={submit} style={{ flex: '1 1 420px', maxWidth: 640, padding: 22, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <h2>Profile</h2>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          {shownAvatar
            ? <img className="pf-avatar" src={shownAvatar} alt="Your photo" />
            : <span className="pf-avatar" aria-hidden="true">{user?.username?.charAt(0).toUpperCase() ?? 'U'}</span>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={() => file.current?.click()}>Upload photo</button>
            {shownAvatar && <button type="button" className="btn pf-q" onClick={() => { setAvatar(null); if (file.current) file.current.value = ''; }}>Remove photo</button>}
            <input ref={file} type="file" accept="image/*" hidden aria-label="Choose a photo" onChange={(e) => pick(e.target.files?.[0])} />
          </div>
        </div>
        <Field id="pf-user" label="Username" hint="Usernames can’t be changed.">
          <input id="pf-user" className="inp" value={user?.username ?? ''} readOnly />
        </Field>
        <Field id="pf-email" label="Email" hint={isSso ? 'Your single sign-on provider sets this.' : undefined}>
          <input id="pf-email" className="inp" type="email" autoComplete="email" value={email} disabled={isSso} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {problem && <div className="note bad" role="alert">{problem}</div>}
        <div><button type="submit" className="btn p" disabled={save.isPending || !changed}>{save.isPending ? 'Saving' : 'Save profile'}</button></div>
      </form>

      <div style={{ flex: '1 1 320px', maxWidth: 480, display: 'flex', flexDirection: 'column', gap: 20 }}>
        <section className="card" aria-label="Appearance" style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2>Appearance</h2>
          <p className="faint" style={{ fontSize: 13 }}>Applies to this browser, and matches the switch in the sidebar.</p>
          <div className="seg" role="group" aria-label="Appearance">
            <button type="button" className={dark ? '' : 'on'} aria-pressed={!dark} onClick={() => setMode('light')}>Light</button>
            <button type="button" className={dark ? 'on' : ''} aria-pressed={dark} onClick={() => setMode('dark')}>Dark</button>
          </div>
        </section>
        <section className="card" aria-label="Your role" style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h2>What you can do</h2>
          <p className="muted" style={{ fontSize: 13 }}>You are {roleName(user?.role)}.</p>
          <ul className="pf-list">
            {roleCan(user?.role).map((c) => <li key={c} className="st"><span className="dot" style={{ background: user?.role === 'readonly' && c.startsWith('Not') ? 'var(--att)' : 'var(--ok)' }} />{c}</li>)}
          </ul>
        </section>
      </div>
    </div>
  );
}

// Password

function PasswordTab({ otherSessions }: { otherSessions: number }) {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const checks = passwordChecks(next, again);
  const ready = current.length > 0 && checks.every((c) => c.ok);

  const save = useMutation({
    mutationFn: () => authApi.updateProfile({ password: next, currentPassword: current }),
    onSuccess: () => { setCurrent(''); setNext(''); setAgain(''); setProblem(null); toast.push('Password changed'); },
    onError: (e) => setProblem(errorText(e, 'Couldn’t change your password. Check your current password and try again.')),
  });

  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate(); }} style={{ maxWidth: 640, padding: 22, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <p className="muted">
        Use at least 12 characters with upper and lower case, a number and a symbol.
        {otherSessions > 0 && ` You have ${otherSessions} other signed-in ${otherSessions === 1 ? 'session' : 'sessions'}; sign them out on the Sessions tab if you changed your password because of a leak.`}
      </p>
      <Field id="pw-cur" label="Current password"><input id="pw-cur" className="inp" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
      <Field id="pw-new" label="New password"><input id="pw-new" className="inp" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
      <Field id="pw-again" label="New password again"><input id="pw-again" className="inp" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></Field>
      <ul className="pf-list" aria-label="Password rules">
        {checks.map((c) => (
          <li key={c.label} className="st"><span className="dot" style={{ background: c.ok ? 'var(--ok)' : 'var(--line)' }} />{c.ok ? c.label : <span className="faint">{c.label}</span>}</li>
        ))}
      </ul>
      {problem && <div className="note bad" role="alert">{problem}</div>}
      <div><button type="submit" className="btn p" disabled={!ready || save.isPending}>{save.isPending ? 'Changing' : 'Change password'}</button></div>
    </form>
  );
}

// API keys

function KeysTab({ keys, loading, failed }: { keys: ApiKey[] | undefined; loading: boolean; failed: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { user } = useAuthStore();
  const role = user?.role;
  const [name, setName] = useState('');
  const [perms, setPerms] = useState<string[]>(['read']);
  const [expires, setExpires] = useState('never');
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; key: string } | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);

  const create = useMutation({
    mutationFn: () => authApi.createApiKey({ name: name.trim(), permissions: perms, expiresAt: expiryDate(expires) }),
    onSuccess: (r) => {
      setCreated({ name: r.name, key: r.key });
      setName(''); setPerms(['read']); setExpires('never'); setProblem(null);
      qc.invalidateQueries({ queryKey: ['next', 'api-keys'] });
    },
    onError: (e) => setProblem(errorText(e, 'Couldn’t create the key. Try again.')),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => authApi.deleteApiKey(id),
    onSuccess: () => { toast.push('Key revoked'); setRevoking(null); qc.invalidateQueries({ queryKey: ['next', 'api-keys'] }); },
    onError: (e) => { toast.push(errorText(e, 'Couldn’t revoke the key. Try again.'), true); setRevoking(null); },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setProblem('Give the key a name so you know where it is used.'); return; }
    create.mutate();
  };
  const copy = async () => {
    if (!created) return;
    try { await navigator.clipboard.writeText(created.key); toast.push('Key copied'); }
    catch { toast.push('Couldn’t copy. Select the key and copy it by hand.', true); }
  };

  const main = perms.some((p) => !p.includes(':'));
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
      <div style={{ flex: '999 1 520px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
        {created && (
          <section aria-label="New key" className="card" style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 12, borderColor: 'var(--ok)' }}>
            <div>
              <h2>{created.name} is ready</h2>
              <p className="muted" style={{ marginTop: 4, fontSize: 13 }}>Copy it now. TrafegoDNS keeps only a hash, so this is the only time you can see it.</p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <code className="inner pf-code" style={{ flex: '1 1 300px', padding: '9px 12px' }} aria-label="New API key">{created.key}</code>
              <button type="button" className="btn" onClick={copy}>Copy key</button>
              <button type="button" className="btn p" onClick={() => setCreated(null)}>I’ve saved it</button>
            </div>
            <p className="faint" style={{ fontSize: 13 }}>Send it in the <code className="pf-code">X-API-Key</code> header. The API reference shows what each scope allows.</p>
          </section>
        )}
        <section aria-label="API keys" className="card" style={{ overflow: 'hidden' }}>
          <div style={{ padding: '16px 18px' }}>
            <h2>Your API keys</h2>
            <p className="faint" style={{ marginTop: 2, fontSize: 13 }}>Keys act as you, and never more than your role allows.</p>
          </div>
          {failed ? <p className="note bad" role="alert" style={{ margin: '0 18px 16px' }}>Couldn’t load your keys. Reload the page to try again.</p>
            : loading ? <div style={{ padding: '0 18px 18px' }}><div className="skel" style={{ width: '60%' }} /></div>
              : !keys || keys.length === 0 ? <Empty title="No API keys yet" body="Create one on the right to let a script or another app use TrafegoDNS." />
                : (
                  <div style={{ overflowX: 'auto' }}>
                    <table className="tbl" style={{ minWidth: 520 }}>
                      <thead><tr><th scope="col">Name</th><th scope="col">Can</th><th scope="col">Last used</th><th scope="col"><span style={{ position: 'absolute', left: -9999 }}>Actions</span></th></tr></thead>
                      <tbody>
                        {keys.map((k) => {
                          const expired = isExpired(k.expiresAt);
                          return (
                            <tr key={k.id}>
                              <td>
                                <div style={{ fontWeight: 500 }}>{k.name}{expired && <span className="pill bad" style={{ marginLeft: 8 }}>Expired</span>}</div>
                                <div className="faint" style={{ fontSize: 13 }}>
                                  <span className="pf-code">{k.prefix}…</span>, made {day(k.createdAt)}{k.expiresAt && `, ${expired ? 'expired' : 'expires'} ${day(k.expiresAt)}`}
                                </div>
                              </td>
                              <td className="muted">{describePermissions(parsePermissions(k.permissions))}</td>
                              <td className="muted">{when(k.lastUsedAt)}</td>
                              <td style={{ textAlign: 'right' }}><button type="button" className="btn sm" aria-label={`Revoke ${k.name}`} onClick={() => setRevoking(k)}>Revoke</button></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
        </section>
      </div>

      <form aria-label="Create a key" className="card" onSubmit={submit} style={{ flex: '1 1 380px', maxWidth: 540, boxSizing: 'border-box', padding: 22, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <h2>Create a key</h2>
        <Field id="key-name" label="Name" hint="So you know where it is used.">
          <input id="key-name" className="inp" maxLength={100} placeholder="homepage-widget" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div role="group" aria-label="What it can do">
          <div style={{ fontWeight: 500, fontSize: 13, marginBottom: 8 }}>What it can do</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {permissionsFor(role).map((o) => <Check key={o.value} o={o} on={perms.includes(o.value)} onToggle={() => setPerms(togglePerm(perms, o.value))} />)}
          </div>
          {role !== 'admin' && <p className="faint" style={{ fontSize: 13, marginTop: 8 }}>Limited to what your role allows ({role === 'readonly' ? 'read only' : 'user'}).</p>}
        </div>
        <details open={perms.some((p) => p.includes(':'))}>
          <summary style={{ cursor: 'pointer', fontWeight: 500, fontSize: 13 }}>Limit to specific scopes</summary>
          <p className="muted" style={{ fontSize: 13, margin: '8px 0' }}>
            For integrations: untick the options above and tick only what the integration needs. The key then reaches those endpoints and nothing else.
            {main && perms.some((p) => p.includes(':')) ? ' Scopes add to the access above.' : ''}
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {scopesFor(role).map((o) => <Check key={o.value} o={o} on={perms.includes(o.value)} onToggle={() => setPerms(togglePerm(perms, o.value))} />)}
          </div>
        </details>
        <Field id="key-exp" label="Expires">
          <select id="key-exp" className="sel" value={expires} onChange={(e) => setExpires(e.target.value)}>
            <option value="never">Never</option>
            <option value="7">In 7 days</option>
            <option value="30">In 30 days</option>
            <option value="90">In 90 days</option>
            <option value="180">In 180 days</option>
            <option value="365">In 1 year</option>
          </select>
        </Field>
        {problem && <div className="note bad" role="alert">{problem}</div>}
        <button type="submit" className="btn p" disabled={create.isPending}>{create.isPending ? 'Creating' : 'Create key'}</button>
      </form>

      <Confirm open={!!revoking} title="Revoke this key?" confirm="Revoke key" danger busy={revoke.isPending}
        body={<>Anything using <strong>{revoking?.name}</strong> loses access straight away. This can’t be undone.</>}
        onConfirm={() => revoking && revoke.mutate(revoking.id)} onClose={() => setRevoking(null)} />
    </div>
  );
}

function Check({ o, on, onToggle }: { o: { value: string; title: string; desc: string }; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} className="pf-check" onClick={onToggle}>
      <span className="pf-box" aria-hidden="true">{on ? '✓' : ''}</span>
      <span>
        <span style={{ fontWeight: 500 }}>{o.title}</span>
        <span className="muted" style={{ display: 'block', fontSize: 13, marginTop: 1 }}>{o.desc} <code className="pf-code faint">{o.value}</code></span>
      </span>
    </button>
  );
}

// Sessions

function SessionsTab({ sessions, loading, failed }: { sessions: Session[] | undefined; loading: boolean; failed: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [one, setOne] = useState<Session | null>(null);
  const [all, setAll] = useState(false);
  const others = (sessions ?? []).filter((s) => !s.isCurrent).length;
  const done = () => qc.invalidateQueries({ queryKey: ['next', 'sessions'] });

  const revokeOne = useMutation({
    mutationFn: (id: string) => authApi.revokeSession(id),
    onSuccess: () => { toast.push('Session signed out'); setOne(null); done(); },
    onError: (e) => { toast.push(errorText(e, 'Couldn’t sign that session out. Try again.'), true); setOne(null); },
  });
  const revokeAll = useMutation({
    mutationFn: () => authApi.revokeAllSessions(),
    onSuccess: () => { toast.push('Other sessions signed out'); setAll(false); done(); },
    onError: (e) => { toast.push(errorText(e, 'Couldn’t sign the other sessions out. Try again.'), true); setAll(false); },
  });

  return (
    <section aria-label="Sessions" className="card" style={{ maxWidth: 860, overflow: 'hidden' }}>
      <div style={{ padding: '16px 18px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h2>Where you’re signed in</h2>
          <p className="faint" style={{ marginTop: 2, fontSize: 13 }}>Sign out anything you don’t recognise.</p>
        </div>
        {others > 0 && <button type="button" className="btn danger" onClick={() => setAll(true)}>Sign out all others</button>}
      </div>
      {failed ? <p className="note bad" role="alert" style={{ margin: '0 18px 16px' }}>Couldn’t load your sessions. Reload the page to try again.</p>
        : loading ? <div style={{ padding: '0 18px 18px' }}><div className="skel" style={{ width: '60%' }} /></div>
          : !sessions || sessions.length === 0 ? <Empty title="No active sessions" />
            : (
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl" style={{ minWidth: 520 }}>
                  <thead><tr><th scope="col">Device</th><th scope="col">From</th><th scope="col">Last active</th><th scope="col"><span style={{ position: 'absolute', left: -9999 }}>Actions</span></th></tr></thead>
                  <tbody>
                    {sessions.map((s) => (
                      <tr key={s.id}>
                        <td style={{ fontWeight: 500 }}>
                          {sessionLabel(s)}
                          {s.isCurrent && <span className="faint" style={{ fontWeight: 400 }}>, this browser</span>}
                          {s.authMethod === 'oidc' && <span className="pill tun" style={{ marginLeft: 8 }}>SSO</span>}
                        </td>
                        <td className="muted">{s.ipAddress}</td>
                        <td className="muted">{s.isCurrent ? 'Now' : when(s.lastActivityAt)}</td>
                        <td style={{ textAlign: 'right' }}>
                          {!s.isCurrent && <button type="button" className="btn sm" aria-label={`Sign out ${sessionLabel(s)} from ${s.ipAddress}`} onClick={() => setOne(s)}>Sign out</button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
      <Confirm open={!!one} title="Sign this session out?" confirm="Sign out session" danger busy={revokeOne.isPending}
        body={one && <>{sessionLabel(one)} from {one.ipAddress}, last active {when(one.lastActivityAt)}. That device is signed out straight away.</>}
        onConfirm={() => one && revokeOne.mutate(one.id)} onClose={() => setOne(null)} />
      <Confirm open={all} title="Sign out all other sessions?" confirm="Sign out all others" danger busy={revokeAll.isPending}
        body={<>This signs out {others} other {others === 1 ? 'session' : 'sessions'}. This browser stays signed in.</>}
        onConfirm={() => revokeAll.mutate()} onClose={() => setAll(false)} />
    </section>
  );
}

