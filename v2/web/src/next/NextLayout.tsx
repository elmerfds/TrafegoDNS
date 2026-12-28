/**
 * Shell for the new UI: sidebar, appearance switch and the signed-in person.
 */
import type { ReactNode } from 'react';
import { Link, Outlet, useNavigate } from '@tanstack/react-router';
import { useIsMutating, useQuery } from '@tanstack/react-query';
import { useAuthStore } from '../stores';
import { hostnamesApi } from '../api/hostnames';
import { Logo } from './Logo';
import { useMode } from './theme';
import { SYNC_KEY } from './keys';
import { Toasts } from './ui';
import { SearchPalette } from './NextSearch';
import { useSearch } from './searchStore';
import './next.css';


const ic = { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, 'aria-hidden': true } as const;

const Icons = {
  globe: <svg {...ic}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18" /></svg>,
  rules: <svg {...ic}><path d="M4 5h16l-6 7v6l-4 2v-8z" /></svg>,
  records: <svg {...ic}><path d="M4 6h16M4 12h16M4 18h10" /></svg>,
  providers: <svg {...ic}><rect x="3" y="4" width="18" height="6" rx="2" /><rect x="3" y="14" width="18" height="6" rx="2" /></svg>,
  tunnels: <svg {...ic}><path d="M4 20V11a8 8 0 0 1 16 0v9" /><path d="M9 20v-6a3 3 0 0 1 6 0v6" /></svg>,
  webhooks: <svg {...ic}><path d="M10 14a4 4 0 1 1 4-6.9M14 10a4 4 0 1 1-4 6.9" /></svg>,
  activity: <svg {...ic}><path d="M3 12h4l3-7 4 14 3-7h4" /></svg>,
  users: <svg {...ic}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .6 3 2.2 3.5 5" /></svg>,
  settings: <svg {...ic}><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z" /></svg>,
  code: <svg {...ic}><path d="M8 6l-5 6 5 6M16 6l5 6-5 6" /></svg>,
};

interface Item { label: string; to: string; icon: ReactNode; admin?: boolean; count?: number }

export function NextLayout() {
  const navigate = useNavigate();
  const { user, logout } = useAuthStore();
  const { dark, setMode } = useMode();
  const syncing = useIsMutating({ mutationKey: SYNC_KEY }) > 0;
  const { data: names } = useQuery({ queryKey: ['next', 'hostnames'], queryFn: hostnamesApi.list, staleTime: 30_000 });
  const isAdmin = user?.role === 'admin';

  const groups: Array<{ title: string; items: Item[] }> = [
    { title: 'DNS', items: [
      { label: 'Hostnames', to: '/next', icon: Icons.globe, count: names?.length },
      { label: 'Records', to: '/next/records', icon: Icons.records },
      { label: 'Rules', to: '/next/rules', icon: Icons.rules },
      { label: 'Providers', to: '/next/providers', icon: Icons.providers },
    ] },
    { title: 'Automation', items: [
      { label: 'Tunnels', to: '/next/tunnels', icon: Icons.tunnels },
      { label: 'Webhooks', to: '/next/webhooks', icon: Icons.webhooks },
      { label: 'Activity', to: '/next/activity', icon: Icons.activity, admin: true },
    ] },
    { title: 'Account', items: [
      { label: 'Users', to: '/next/users', icon: Icons.users, admin: true },
      { label: 'Settings', to: '/next/settings', icon: Icons.settings },
      { label: 'API reference', to: '/next/api-docs', icon: Icons.code },
    ] },
  ];

  const signOut = async () => {
    await logout();
    navigate({ to: '/next/login' });
  };

  return (
    <div className={dark ? 'tx dark' : 'tx'}>
      <div className="shell">
        <aside className="side">
          <Link to="/next" className="brand"><Logo syncing={syncing} /><span>TrafegoDNS</span></Link>
          <nav aria-label="Main" className="nav">
            {groups.map((g) => (
              <div key={g.title} style={{ display: 'contents' }}>
                <div className="grp">{g.title}</div>
                {g.items.filter((i) => !i.admin || isAdmin).map((i) => (
                  <Link
                    key={i.to}
                    to={i.to}
                    activeOptions={{ exact: true, includeSearch: false }}
                  >
                    {i.icon}{i.label}
                    {i.count !== undefined && <span className="cnt">{i.count}</span>}
                  </Link>
                ))}
              </div>
            ))}
          </nav>
          <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <a href="/" className="faint" style={{ fontSize: 13, padding: '0 10px', textDecoration: 'none' }}>Use the current UI</a>
            <div className="seg" role="group" aria-label="Appearance">
              <button type="button" className={dark ? '' : 'on'} aria-pressed={!dark} onClick={() => setMode('light')}>Light</button>
              <button type="button" className={dark ? 'on' : ''} aria-pressed={dark} onClick={() => setMode('dark')}>Dark</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <Link to="/next/profile" className="me" style={{ flex: 1, minWidth: 0 }}>
                <span className="avatar" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></svg>
                </span>
                <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <span style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis' }}>{user?.username ?? 'Signed in'}</span>
                  <span className="faint" style={{ fontSize: 12 }}>{isAdmin ? 'Admin' : user?.role === 'readonly' ? 'Read only' : 'User'}</span>
                </span>
              </Link>
              <button type="button" className="btn icon" onClick={signOut} aria-label="Sign out" title="Sign out" style={{ border: 0, background: 'transparent' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H3" /></svg>
              </button>
            </div>
          </div>
        </aside>
        <div className="main"><Outlet /></div>
        <Toasts />
        <SearchPalette />
      </div>
    </div>
  );
}

/** Page heading row: breadcrumb, title, one line of context, then the page's own controls. */
export function TopBar({ crumb, title, subtitle, children }: { crumb: string; title: string; subtitle?: ReactNode; children?: ReactNode }) {
  const { dark, setMode } = useMode();
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
  const openSearch = useSearch((s) => s.open);
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <header className="top">
      <div style={{ flex: '1 1 360px', display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' }}>
        <span className="crumb">{crumb}<span aria-hidden="true">/</span><span style={{ color: 'var(--t1)' }}>{title}</span></span>
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="muted" style={{ marginTop: 4, maxWidth: '80ch' }} aria-live="polite">{subtitle}</p>}
        </div>
      </div>
      {children}
      <button type="button" className="search" onClick={openSearch} aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'} style={{ minWidth: 0, cursor: 'pointer', font: 'inherit', color: 'var(--t3)' }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <span>Search</span>
        <kbd>{mac ? '⌘K' : 'Ctrl K'}</kbd>
      </button>
      <button type="button" className="btn icon" aria-label={label} title={label} onClick={() => setMode(dark ? 'light' : 'dark')}>
        {dark
          ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
          : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" /></svg>}
      </button>
    </header>
  );
}
