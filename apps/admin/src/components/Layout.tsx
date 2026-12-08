// The frame around every signed-in screen, in the Flowzen pattern: a deep green rail with grouped links,
// a collapse toggle and the signed-in person at the foot; a white top bar that names the page.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Briefcase,
  CalendarDays,
  ChevronLeft,
  KeyRound,
  LayoutDashboard,
  ListChecks,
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
import { PageTitleContext, cx, type PageTitle } from './ui.tsx';

export function useDashboard() {
  return useQuery({ queryKey: ['dashboard'], queryFn: () => api.get<Dashboard>('/dashboard'), staleTime: 30_000, refetchInterval: 120_000 });
}

/** What the top bar says on a screen that does not name itself (a candidate, an email template). */
const SECTION_TITLE: Record<string, string> = {
  dashboard: 'Dashboard',
  candidates: 'Candidates',
  review: 'Quick review',
  interviews: 'Interviews',
  jobs: 'Jobs',
  team: 'Team',
  settings: 'Settings',
  activity: 'Activity',
};

const COLLAPSED_KEY = 'el-rail-collapsed';

type Item = { to: string; label: string; icon: ReactNode; show: boolean; count?: number };

export function Layout() {
  const me = useMe();
  const { can } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === '1');
  const [head, setHead] = useState<PageTitle | null>(null);
  const loc = useLocation();
  const dash = useDashboard();
  const isInterviewer = me.role === 'interviewer';

  useEffect(() => setNavOpen(false), [loc.pathname]);
  const toggleCollapsed = () =>
    setCollapsed((v) => {
      localStorage.setItem(COLLAPSED_KEY, v ? '0' : '1');
      return !v;
    });
  const setTitle = useCallback((h: PageTitle | null) => setHead(h), []);

  const groups: { title: string; items: Item[] }[] = [
    {
      title: 'Hiring',
      items: [
        { to: '/dashboard', label: 'Dashboard', icon: <LayoutDashboard />, show: !isInterviewer },
        { to: '/review', label: 'Quick review', icon: <ListChecks />, show: can('applications.write'), count: dash.data?.needsReview || undefined },
        { to: '/candidates', label: 'Candidates', icon: <UserSquare2 />, show: can('applications.read'), count: isInterviewer || can('applications.write') ? undefined : dash.data?.needsReview || undefined },
        { to: '/interviews', label: 'Interviews', icon: <CalendarDays />, show: can('applications.read') },
        { to: '/jobs', label: 'Jobs', icon: <Briefcase />, show: can('positions.read') },
      ],
    },
    {
      title: 'Workspace',
      items: [
        { to: '/team', label: 'Team', icon: <Users />, show: can('members.read') },
        { to: '/settings', label: 'Settings', icon: <Settings />, show: can('settings.read') },
        { to: '/activity', label: 'Activity', icon: <Activity />, show: can('settings.read') || can('audit.read') },
      ],
    },
  ];

  const emailsOn = dash.data?.health.emailsEnabled;
  const section = loc.pathname.split('/')[1] ?? '';
  const title = head?.title ?? SECTION_TITLE[section] ?? '';
  const sub = head?.sub;

  return (
    <div className={cx('app', navOpen && 'nav-open', collapsed && 'collapsed')}>
      <aside className="side" aria-label="Main navigation">
        <Link to="/" className="brand" title={collapsed ? 'EyeLevel Hire' : undefined}>
          <img src="/eyelevel-logo.png" alt="" />
          <span>
            <b>EyeLevel Hire</b>
            <small>{me.org.name}</small>
          </span>
        </Link>
        <nav className="nav">
          {groups.map((g) => {
            const shown = g.items.filter((i) => i.show);
            if (!shown.length) return null;
            return (
              <div className="nav-group" key={g.title}>
                <span className="eyebrow">{g.title}</span>
                <div className="items">
                  {shown.map((i) => (
                    <NavLink key={i.to} to={i.to} title={collapsed ? i.label : undefined} aria-label={collapsed ? i.label : undefined}>
                      {i.icon}
                      <span className="lbl">{i.label}</span>
                      {i.count ? (
                        <span className="count" title={`${i.count} waiting for review`}>
                          {i.count}
                        </span>
                      ) : null}
                    </NavLink>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>
        <div className="side-foot">
          <button
            type="button"
            className="side-btn collapse"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Expand the menu' : 'Collapse the menu'}
            title={collapsed ? 'Expand' : undefined}
          >
            <ChevronLeft className="chev" />
            <span className="lbl">Collapse</span>
          </button>
          <SideUser />
        </div>
      </aside>
      <div className="scrim" onClick={() => setNavOpen(false)} aria-hidden />
      <div className="main">
        <header className="top">
          <button className="icon-btn menu-btn" aria-label="Open menu" aria-expanded={navOpen} onClick={() => setNavOpen((v) => !v)}>
            <Menu />
          </button>
          <div className="top-title">
            {title && <h1>{title}</h1>}
            {sub && <span className="top-sub" title={typeof sub === 'string' ? sub : undefined}>{sub}</span>}
          </div>
          <div className="top-acts">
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
          </div>
        </header>
        <main id="main">
          <PageTitleContext.Provider value={setTitle}>
            <ErrorBoundary key={loc.pathname}>
              <Outlet />
            </ErrorBoundary>
          </PageTitleContext.Provider>
        </main>
      </div>
    </div>
  );
}

/** The signed-in person at the foot of the rail, with change password and log out. */
function SideUser() {
  const me = useMe();
  const { signOut } = useAuth();
  const nav = useNavigate();
  return (
    <div className="side-user">
      <span className="avatar" aria-hidden title={me.user.name}>
        {initials(me.user.name)}
      </span>
      <span className="who">
        <b>{me.user.name}</b>
        <small title={me.user.email}>{ROLE_LABEL[me.role]}</small>
      </span>
      <button type="button" className="side-icon pw" aria-label="Change password" title="Change password" onClick={() => nav('/password')}>
        <KeyRound />
      </button>
      <button
        type="button"
        className="side-icon"
        aria-label="Log out"
        title="Log out"
        onClick={async () => {
          await signOut();
          nav('/login', { replace: true });
        }}
      >
        <LogOut />
      </button>
    </div>
  );
}
