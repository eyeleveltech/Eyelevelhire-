// The frame around every signed-in screen: the sidebar, the top bar with the emails switch state and the user.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Briefcase,
  CalendarDays,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  Users,
  UserSquare2,
} from 'lucide-react';
import { api } from '../api/client.ts';
import type { Dashboard } from '../api/types.ts';
import { useAuth, useMe } from '../auth.tsx';
import { initials } from '../lib/format.ts';
import { ROLE_LABEL } from '../lib/labels.ts';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { cx } from './ui.tsx';

export function useDashboard() {
  return useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Dashboard>('/dashboard'), staleTime: 30_000, refetchInterval: 120_000 });
}

export function Layout() {
  const me = useMe();
  const { can } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const loc = useLocation();
  const dash = useDashboard();
  const isInterviewer = me.role === 'interviewer';

  useEffect(() => setNavOpen(false), [loc.pathname]);

  const items: { to: string; label: string; icon: ReactNode; show: boolean; count?: number }[] = [
    { to: '/dashboard', label: 'Dashboard', icon: <LayoutDashboard />, show: !isInterviewer },
    { to: '/candidates', label: 'Candidates', icon: <UserSquare2 />, show: can('applications.read'), count: isInterviewer ? undefined : dash.data?.needsReview || undefined },
    { to: '/interviews', label: 'Interviews', icon: <CalendarDays />, show: can('applications.read') },
    { to: '/jobs', label: 'Jobs', icon: <Briefcase />, show: can('positions.read') },
    { to: '/team', label: 'Team', icon: <Users />, show: can('members.read') },
    { to: '/settings', label: 'Settings', icon: <Settings />, show: can('settings.read') },
    { to: '/activity', label: 'Activity', icon: <Activity />, show: can('settings.read') || can('audit.read') },
  ];

  const emailsOn = dash.data?.health.emailsEnabled;

  return (
    <div className={cx('app', navOpen && 'nav-open')}>
      <aside className="side" aria-label="Main navigation">
        <Link to="/" className="brand">
          <img src="/eyelevel-logo.png" alt="" />
          <span>
            <b>EyeLevel Hire</b>
            <small>{me.org.name}</small>
          </span>
        </Link>
        <nav className="nav">
          {items
            .filter((i) => i.show)
            .map((i) => (
              <NavLink key={i.to} to={i.to}>
                {i.icon}
                {i.label}
                {i.count ? (
                  <span className="count" title={`${i.count} waiting for review`}>
                    {i.count}
                  </span>
                ) : null}
              </NavLink>
            ))}
        </nav>
        <div className="side-foot">
          Signed in as {ROLE_LABEL[me.role].toLowerCase()}
        </div>
      </aside>
      <div className="scrim" onClick={() => setNavOpen(false)} aria-hidden />
      <div className="main">
        <header className="top">
          <button className="icon-btn menu-btn" aria-label="Open menu" aria-expanded={navOpen} onClick={() => setNavOpen((v) => !v)}>
            <Menu />
          </button>
          <div className="spacer" />
          {emailsOn !== undefined && !isInterviewer && (
            <Link
              to={can('settings.read') ? '/settings/automation' : '/dashboard'}
              className={cx('emails-flag', emailsOn && 'on')}
              title={emailsOn ? 'Candidates and the team are being emailed.' : 'Nothing is emailed. Each email is recorded as skipped.'}
            >
              <span className="dot" aria-hidden />
              <span>
                Emails {emailsOn ? 'on' : 'off'}
                {!emailsOn && <span className="long">: nothing is sent</span>}
              </span>
            </Link>
          )}
          <UserMenu />
        </header>
        <main id="main">
          <ErrorBoundary key={loc.pathname}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}

function UserMenu() {
  const me = useMe();
  const { signOut } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  return (
    <div className="user-menu" ref={ref}>
      <button className="user-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="avatar" aria-hidden>
          {initials(me.user.name)}
        </span>
        <span className="who">
          <b>{me.user.name}</b>
          <small>{ROLE_LABEL[me.role]}</small>
        </span>
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-head">
            <b>{me.user.name}</b>
            {me.user.email}
          </div>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              nav('/password');
            }}
          >
            <KeyRound /> Change password
          </button>
          <button
            role="menuitem"
            onClick={async () => {
              setOpen(false);
              await signOut();
              nav('/login', { replace: true });
            }}
          >
            <LogOut /> Log out
          </button>
        </div>
      )}
    </div>
  );
}
