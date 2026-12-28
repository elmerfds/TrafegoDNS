/**
 * Users: who can sign in and what they can do. Admin only.
 */
import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format, formatDistanceToNowStrict } from 'date-fns';
import { usersApi, type UserListItem, type UserRole } from '../api/users';
import { useAuthStore } from '../stores';
import { Confirm, Dialog, Empty, Field } from './ui';
import { errorText } from './errorText';
import { useToast } from './toast';
import { TopBar } from './NextLayout';
import {
  AREAS, ROLES, ROLE_BODY, ROLE_NAME, countByRole, emailProblem, guards, initial, passwordProblem, usernameProblem,
  type RoleFilter,
} from './usersView';

const USERS_KEY = ['next', 'users'];

function lastSeen(iso: string | null): string {
  return iso ? `${formatDistanceToNowStrict(new Date(iso))} ago` : 'Never';
}

export function NextUsers() {
  const { user: me } = useAuthStore();
  const isAdmin = me?.role === 'admin';
  const qc = useQueryClient();
  const toast = useToast();
  const [filter, setFilter] = useState<RoleFilter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [resetFor, setResetFor] = useState<UserListItem | null>(null);
  const [deleting, setDeleting] = useState<UserListItem | null>(null);

  const list = useQuery({ queryKey: USERS_KEY, queryFn: usersApi.listAllUsers, enabled: isAdmin });
  const users = useMemo(() => list.data ?? [], [list.data]);
  const counts = useMemo(() => countByRole(users), [users]);
  const shown = users.filter((u) => filter === 'all' || u.role === filter);
  const current = users.find((u) => u.id === selected) ?? shown[0] ?? null;

  const remove = useMutation({
    mutationFn: (id: string) => usersApi.deleteUser(id),
    onSuccess: () => {
      const name = deleting?.username;
      setDeleting(null);
      setSelected(null);
      qc.invalidateQueries({ queryKey: USERS_KEY });
      toast.push(`User deleted${name ? `: ${name}` : ''}`);
    },
    onError: (e) => { setDeleting(null); toast.push(`User not deleted. ${errorText(e)}`, true); },
  });

  if (!isAdmin) {
    return (
      <>
        <TopBar crumb="Account" title="Users" subtitle="Only admins can see and manage people." />
        <main className="page"><section className="card"><Empty title="You don’t have access to Users" body="Ask an admin if you need an account changed. You can change your own email and password on your profile." /></section></main>
      </>
    );
  }

  const subtitle = list.isLoading ? 'Loading people'
    : list.isError ? 'Couldn’t load people. Check that TrafegoDNS is running, then reload.'
      : `${counts.all} ${counts.all === 1 ? 'person' : 'people'} can sign in. ${counts.admin} ${counts.admin === 1 ? 'is an admin' : 'are admins'}.`;

  return (
    <>
      <TopBar crumb="Account" title="Users" subtitle={subtitle}>
        <button type="button" className="btn p" onClick={() => setAdding(true)}>Add user</button>
      </TopBar>
      <main className="page">
        {list.isError ? (
          <section className="card"><Empty title="People didn’t load" body={errorText(list.error, 'TrafegoDNS did not answer.')} action={<button type="button" className="btn" onClick={() => list.refetch()}>Try again</button>} /></section>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
            <section aria-label="Users" className="card" style={{ flex: '999 1 560px', minWidth: 0, overflow: 'hidden' }}>
              <div role="group" aria-label="Show" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, padding: 10, borderBottom: '1px solid var(--line2)' }}>
                {([['all', 'Everyone'], ['admin', 'Admins'], ['user', 'Users'], ['readonly', 'Read-only']] as const).map(([k, l]) => (
                  <button key={k} type="button" className={filter === k ? 'tab on' : 'tab'} aria-pressed={filter === k} onClick={() => setFilter(k)}>
                    {l}<span className="n">{counts[k]}</span>
                  </button>
                ))}
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="tbl" style={{ minWidth: 520 }}>
                  <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Last signed in</th><th scope="col">Added</th></tr></thead>
                  <tbody>
                    {list.isLoading && Array.from({ length: 4 }, (_, i) => (
                      <tr key={i}><td><div className="skel" style={{ width: 160 }} /></td><td><div className="skel" style={{ width: 60 }} /></td><td><div className="skel" style={{ width: 80 }} /></td><td><div className="skel" style={{ width: 70 }} /></td></tr>
                    ))}
                    {shown.map((u) => (
                      <tr key={u.id} className={u.id === current?.id ? 'row sel' : 'row'} onClick={() => setSelected(u.id)}>
                        <td>
                          <button type="button" aria-pressed={u.id === current?.id} onClick={() => setSelected(u.id)} style={{ all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10 }}>
                            <Avatar name={u.username} size={30} />
                            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                              <span style={{ fontWeight: 500 }}>{u.username}{u.id === me?.id && <span className="faint" style={{ fontWeight: 400 }}>, you</span>}</span>
                              <span className="faint" style={{ fontSize: 13, wordBreak: 'break-all' }}>{u.email}</span>
                            </span>
                          </button>
                        </td>
                        <td>{ROLE_NAME[u.role]}</td>
                        <td className="muted" title={u.lastLoginAt ? format(new Date(u.lastLoginAt), 'PPpp') : undefined}>{lastSeen(u.lastLoginAt)}</td>
                        <td className="muted">{format(new Date(u.createdAt), 'PP')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!list.isLoading && shown.length === 0 && (
                  <p className="muted" style={{ padding: '20px 16px' }}>{users.length === 0 ? 'No one has an account yet.' : 'No one has this role.'}</p>
                )}
              </div>
            </section>
            {current && (
              <Detail key={current.id} user={current} users={users} meId={me?.id}
                onReset={() => setResetFor(current)} onDelete={() => setDeleting(current)} />
            )}
          </div>
        )}
      </main>

      <AddUser open={adding} onClose={() => setAdding(false)} onAdded={(u) => { setSelected(u.id); setFilter('all'); }} />
      <ResetPassword user={resetFor} isSelf={resetFor?.id === me?.id} onClose={() => setResetFor(null)} />
      <Confirm open={!!deleting} title="Delete this user?" confirm="Delete user" danger busy={remove.isPending}
        onClose={() => setDeleting(null)} onConfirm={() => deleting && remove.mutate(deleting.id)}
        body={deleting && <><strong>{deleting.username}</strong> ({deleting.email}) will lose access and the account is deleted for good. This can’t be undone.</>} />
    </>
  );
}

function Avatar({ name, size }: { name: string; size: number }) {
  return (
    <span aria-hidden="true" style={{ width: size, height: size, borderRadius: 99, background: 'var(--sel)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 600, fontSize: size > 34 ? 16 : 13, color: 'var(--t2)', flexShrink: 0 }}>
      {initial(name)}
    </span>
  );
}

function Detail({ user, users, meId, onReset, onDelete }: {
  user: UserListItem; users: UserListItem[]; meId: string | undefined; onReset: () => void; onDelete: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [email, setEmail] = useState(user.email);
  const [role, setRole] = useState<UserRole>(user.role);
  const g = guards(user, users, meId);
  const emailErr = email !== user.email ? emailProblem(email) : null;
  const changed = email !== user.email || role !== user.role;

  const save = useMutation({
    mutationFn: () => usersApi.updateUser(user.id, {
      ...(email !== user.email ? { email } : {}),
      ...(role !== user.role ? { role } : {}),
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: USERS_KEY }); toast.push('Changes saved'); },
    onError: (e) => toast.push(`Changes not saved. ${errorText(e)}`, true),
  });

  return (
    <aside aria-label="Selected user" className="card" style={{ flex: '1 1 400px', maxWidth: 540, boxSizing: 'border-box', padding: 22, display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <Avatar name={user.username} size={40} />
        <div style={{ minWidth: 0 }}>
          <h2 style={{ fontSize: 19, letterSpacing: '-0.02em' }}>{user.username}{user.id === meId && <span className="faint" style={{ fontWeight: 400 }}>, you</span>}</h2>
          <div className="faint" style={{ fontSize: 13, wordBreak: 'break-all' }}>{user.email}</div>
        </div>
      </div>
      <p className="muted" style={{ lineHeight: 1.55 }}>
        Added {format(new Date(user.createdAt), 'PP')}. {user.lastLoginAt ? `Last signed in ${lastSeen(user.lastLoginAt)}.` : 'Has never signed in.'}
      </p>

      <Field id="user-email" label="Email" error={emailErr ?? undefined}>
        <input id="user-email" className="inp" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!emailErr} />
      </Field>

      <fieldset style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }} disabled={!g.canChangeRole}>
        <legend style={{ fontWeight: 600, fontSize: 14, marginBottom: 10, padding: 0 }}>Role</legend>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {ROLES.map((r) => (
            <label key={r} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '12px 14px', borderRadius: 10, cursor: g.canChangeRole ? 'pointer' : 'default', opacity: g.canChangeRole ? 1 : 0.7,
              border: `1px solid ${r === role ? 'var(--t2)' : 'var(--line)'}`, background: r === role ? 'var(--sel)' : 'transparent' }}>
              <input type="radio" name={`role-${user.id}`} value={r} checked={r === role} onChange={() => setRole(r)} style={{ marginTop: 3, accentColor: 'var(--t1)' }} />
              <span>
                <span style={{ fontWeight: 500 }}>{ROLE_NAME[r]}</span>
                <span className="muted" style={{ display: 'block', fontSize: 13, marginTop: 2, lineHeight: 1.45 }}>{ROLE_BODY[r]}</span>
              </span>
            </label>
          ))}
        </div>
        {g.roleWhy && <p className="faint" style={{ fontSize: 13, marginTop: 8 }}>{g.roleWhy}</p>}
      </fieldset>

      <div className="inner" style={{ padding: 4, overflowX: 'auto' }}>
        <table className="tbl" style={{ fontSize: 13 }}>
          <thead><tr><th scope="col">Area</th><th scope="col">{ROLE_NAME[role]} can</th></tr></thead>
          <tbody>
            {AREAS.map((a) => <tr key={a.area}><td style={{ padding: '8px 12px' }}>{a.area}</td><td className="muted" style={{ padding: '8px 12px' }}>{a.can[role]}</td></tr>)}
          </tbody>
        </table>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn p" disabled={!changed || !!emailErr || !email || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving' : 'Save changes'}</button>
        <button type="button" className="btn" onClick={onReset}>Reset password</button>
        <button type="button" className="btn" style={{ color: 'var(--bad)' }} disabled={!g.canDelete} onClick={onDelete} aria-describedby={g.deleteWhy ? 'del-why' : undefined}>Delete user</button>
      </div>
      {g.deleteWhy && <p className="faint" id="del-why" style={{ fontSize: 13, marginTop: -8 }}>{g.deleteWhy}</p>}
    </aside>
  );
}

function AddUser({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: (u: UserListItem) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const blank = { username: '', email: '', password: '', confirm: '', role: 'user' as UserRole };
  const [f, setF] = useState(blank);
  const [touched, setTouched] = useState(false);
  const [serverErr, setServerErr] = useState<string | null>(null);

  const errs = {
    username: usernameProblem(f.username),
    email: emailProblem(f.email),
    password: passwordProblem(f.password),
    confirm: f.confirm !== f.password ? 'The passwords don’t match.' : null,
  };
  const close = () => { setF(blank); setTouched(false); setServerErr(null); onClose(); };

  const create = useMutation({
    mutationFn: () => usersApi.createUser({ username: f.username, email: f.email, password: f.password, role: f.role }),
    onSuccess: (u) => { qc.invalidateQueries({ queryKey: USERS_KEY }); toast.push(`User added: ${u.username}`); onAdded(u); close(); },
    onError: (e) => setServerErr(errorText(e, 'The user was not added. Check the details and try again.')),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    setServerErr(null);
    if (Object.values(errs).some(Boolean)) return;
    create.mutate();
  };
  const show = (k: keyof typeof errs) => (touched ? errs[k] ?? undefined : undefined);

  return (
    <Dialog open={open} title="Add user" subtitle="They sign in with this username and password. You can change their role any time." onClose={close}
      footer={<>
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button type="submit" form="add-user" className="btn p" disabled={create.isPending}>{create.isPending ? 'Adding' : 'Add user'}</button>
      </>}>
      <form id="add-user" onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {serverErr && <div className="note bad" role="alert">{serverErr}</div>}
        <Field id="new-username" label="Username" error={show('username')} hint="Letters, numbers, dashes and underscores. Can’t be changed later.">
          <input id="new-username" className="inp" autoComplete="off" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />
        </Field>
        <Field id="new-email" label="Email" error={show('email')}>
          <input id="new-email" className="inp" type="email" autoComplete="off" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        </Field>
        <Field id="new-password" label="Password" error={show('password')} hint="At least 12 characters with an uppercase letter, a lowercase letter, a number and a symbol.">
          <input id="new-password" className="inp" type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        </Field>
        <Field id="new-confirm" label="Confirm password" error={show('confirm')}>
          <input id="new-confirm" className="inp" type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />
        </Field>
        <Field id="new-role" label="Role" hint={ROLE_BODY[f.role]}>
          <select id="new-role" className="sel" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as UserRole })}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_NAME[r]}</option>)}
          </select>
        </Field>
      </form>
    </Dialog>
  );
}

function ResetPassword({ user, isSelf, onClose }: { user: UserListItem | null; isSelf: boolean; onClose: () => void }) {
  const toast = useToast();
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [touched, setTouched] = useState(false);
  const [serverErr, setServerErr] = useState<string | null>(null);
  const pwErr = passwordProblem(pw);
  const confirmErr = confirm !== pw ? 'The passwords don’t match.' : null;
  const close = () => { setPw(''); setConfirm(''); setTouched(false); setServerErr(null); onClose(); };

  const reset = useMutation({
    mutationFn: () => usersApi.updateUser(user!.id, { password: pw }),
    onSuccess: () => { toast.push(`Password reset for ${user!.username}`); close(); },
    onError: (e) => setServerErr(errorText(e, 'The password was not reset. Try again.')),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    setServerErr(null);
    if (pwErr || confirmErr) return;
    reset.mutate();
  };

  return (
    <Dialog open={!!user} title={`Reset password for ${user?.username ?? ''}`}
      subtitle={isSelf ? 'You stay signed in here.' : 'They are signed out everywhere and must use the new password.'} onClose={close}
      footer={<>
        <button type="button" className="btn" onClick={close}>Cancel</button>
        <button type="submit" form="reset-password" className="btn p" disabled={reset.isPending}>{reset.isPending ? 'Resetting' : 'Reset password'}</button>
      </>}>
      <form id="reset-password" onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {serverErr && <div className="note bad" role="alert">{serverErr}</div>}
        <Field id="reset-pw" label="New password" error={touched ? pwErr ?? undefined : undefined} hint="At least 12 characters with an uppercase letter, a lowercase letter, a number and a symbol.">
          <input id="reset-pw" className="inp" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </Field>
        <Field id="reset-confirm" label="Confirm new password" error={touched ? confirmErr ?? undefined : undefined}>
          <input id="reset-confirm" className="inp" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
}
