import type { ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router';
import type { Permission } from './api/types.ts';
import { useAuth } from './auth.tsx';
import { Layout } from './components/Layout.tsx';
import { Empty } from './components/ui.tsx';
import { LoginPage } from './pages/Login.tsx';
import { ChangePasswordPage } from './pages/ChangePassword.tsx';
import { DashboardPage } from './pages/Dashboard.tsx';
import { CandidatesPage } from './pages/Candidates.tsx';
import { CandidatePage } from './pages/CandidateDetail.tsx';
import { ReviewPage } from './pages/Review.tsx';
import { InterviewsPage } from './pages/Interviews.tsx';
import { JobsPage } from './pages/Jobs.tsx';
import { TeamPage } from './pages/Team.tsx';
import { ActivityPage } from './pages/Activity.tsx';
import { SettingsLayout } from './pages/settings/SettingsLayout.tsx';
import { CompanySettingsPage } from './pages/settings/Company.tsx';
import { SchedulingSettingsPage } from './pages/settings/Scheduling.tsx';
import { AutomationSettingsPage } from './pages/settings/Automation.tsx';
import { AiSettingsPage } from './pages/settings/Ai.tsx';
import { ScreeningSettingsPage } from './pages/settings/Screening.tsx';
import { RoutingSettingsPage } from './pages/settings/Routing.tsx';
import { EmailsListPage, EmailEditorPage } from './pages/settings/Emails.tsx';
import { IntegrationsPage } from './pages/settings/Integrations.tsx';

function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="center-screen">Loading…</div>;
  if (!me) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  if (me.user.mustChangePassword) return <Navigate to="/password" replace />;
  return <>{children}</>;
}

function Gate({ perm, children }: { perm: Permission | Permission[]; children: ReactNode }) {
  const { can } = useAuth();
  const ok = Array.isArray(perm) ? perm.some(can) : can(perm);
  if (!ok)
    return (
      <div className="page">
        <Empty title="This page is not open to your role">Ask an owner or admin if you need access.</Empty>
      </div>
    );
  return <>{children}</>;
}

function Home() {
  const { me } = useAuth();
  return <Navigate to={me?.role === 'interviewer' ? '/interviews' : '/dashboard'} replace />;
}

/** Old links from team emails (/applications/...) land on the candidate pages. */
function ToCandidates() {
  const { id } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/candidates${id ? `/${id}` : ''}${search}`} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/password" element={<ChangePasswordPage />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<Home />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="candidates" element={<Gate perm="applications.read"><CandidatesPage /></Gate>} />
        <Route path="candidates/:id" element={<Gate perm="applications.read"><CandidatePage /></Gate>} />
        <Route path="review" element={<Gate perm="applications.write"><ReviewPage /></Gate>} />
        {/* team emails sent before Dec 2026 linked to /applications */}
        <Route path="applications" element={<ToCandidates />} />
        <Route path="applications/:id" element={<ToCandidates />} />
        <Route path="interviews" element={<Gate perm="applications.read"><InterviewsPage /></Gate>} />
        <Route path="jobs" element={<Gate perm="positions.read"><JobsPage /></Gate>} />
        <Route path="team" element={<Gate perm="members.read"><TeamPage /></Gate>} />
        <Route path="settings" element={<Gate perm="settings.read"><SettingsLayout /></Gate>}>
          <Route index element={<Navigate to="company" replace />} />
          <Route path="company" element={<CompanySettingsPage />} />
          <Route path="scheduling" element={<SchedulingSettingsPage />} />
          <Route path="automation" element={<AutomationSettingsPage />} />
          <Route path="ai" element={<AiSettingsPage />} />
          <Route path="screening" element={<ScreeningSettingsPage />} />
          <Route path="routing" element={<RoutingSettingsPage />} />
          <Route path="emails" element={<EmailsListPage />} />
          <Route path="emails/:key" element={<EmailEditorPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
        </Route>
        <Route path="activity" element={<Navigate to="/activity/audit" replace />} />
        <Route path="activity/:tab" element={<Gate perm={['audit.read', 'settings.read']}><ActivityPage /></Gate>} />
        <Route
          path="*"
          element={
            <div className="page">
              <Empty title="Page not found">The address may be mistyped, or the page was moved.</Empty>
            </div>
          }
        />
      </Route>
    </Routes>
  );
}
