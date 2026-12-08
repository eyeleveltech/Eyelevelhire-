import { Link } from 'react-router';
import { CalendarDays, MailCheck, MailX } from 'lucide-react';
import type { Dashboard, Stage } from '../api/types.ts';
import { useAuth, useMe } from '../auth.tsx';
import { useDashboard } from '../components/Layout.tsx';
import { Empty, ErrorNote, PageHead, Panel, Skeleton, SkeletonBlock, cx } from '../components/ui.tsx';
import { firstName, fmtAgo, fmtDay, fmtTime, istDate, num, usd } from '../lib/format.ts';
import { STAGE_LABEL } from '../lib/labels.ts';

const OPEN: Stage[] = ['received', 'ai_scored', 'shortlisted', 'screening_sent', 'screening_done', 'interview_booked', 'interviewed'];

function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }).format(new Date()));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function DashboardPage() {
  const me = useMe();
  const { can } = useAuth();
  const q = useDashboard();
  const d = q.data;
  return (
    <div className="page">
      <PageHead title={`${greeting()}, ${firstName(me.user.name)}`} sub="Where hiring stands right now. Numbers update every two minutes." />
      {q.error && <ErrorNote error={q.error} />}
      {!d && !q.error && <DashboardSkeleton />}
      {d && (
        <>
          <EmailsCard on={d.health.emailsEnabled} />
          <div className="summary-line" style={{ marginTop: 16 }}>
            <span>
              <b>{num(d.open)}</b> open in the pipeline
            </span>
            <span>
              <b>{num(d.newThisWeek)}</b> new this week
            </span>
            <Link to={can('applications.write') ? '/review' : '/candidates?stage=ai_scored'}>
              <b>{num(d.needsReview)}</b> waiting for your review
            </Link>
          </div>
          <Panel title="Open pipeline" desc="Click a stage to see those candidates." flush>
            <div className="pipeline">
              {OPEN.map((s) => (
                <Link key={s} to={`/candidates?stage=${s}`} className={cx(s === 'ai_scored' && d.stageCounts[s] > 0 && 'review')}>
                  <span className="n">{num(d.stageCounts[s] ?? 0)}</span>
                  <span className="l">{STAGE_LABEL[s]}</span>
                </Link>
              ))}
            </div>
          </Panel>
          <div className="dash">
            <div>
              <Upcoming items={d.upcoming} />
              <Funnel funnel={d.funnel} />
            </div>
            <Health d={d} />
          </div>
        </>
      )}
    </div>
  );
}

function EmailsCard({ on }: { on: boolean }) {
  const { can } = useAuth();
  return (
    <div className={cx('emails-card', on ? 'on' : 'off')} role="status">
      {on ? <MailCheck aria-hidden /> : <MailX aria-hidden />}
      <div className="grow">
        <b>{on ? 'Emails are on' : 'Emails are off'}</b>
        <span>
          {on
            ? 'Candidates and the team receive emails as stages change.'
            : 'Nothing is emailed to candidates or the team. Each email is recorded as skipped. Turn on only after the old app’s scheduler is stopped.'}
        </span>
      </div>
      {can('settings.read') && (
        <Link to="/settings/automation" className="btn btn-secondary btn-sm">
          {can('settings.write') ? 'Change' : 'View setting'}
        </Link>
      )}
    </div>
  );
}

function Upcoming({ items }: { items: Dashboard['upcoming'] }) {
  const today = istDate(new Date());
  return (
    <Panel
      title="Interviews in the next 7 days"
      actions={
        <Link to="/interviews" className="btn btn-ghost btn-sm">
          All interviews
        </Link>
      }
      flush
    >
      {items.length === 0 ? (
        <Empty icon={<CalendarDays />} title="No interviews booked this week">
          Candidates book a slot after talking to Tara, or you can book one for them from their page.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>When</th>
                <th>Candidate</th>
                <th>Role</th>
                <th>Interviewer</th>
              </tr>
            </thead>
            <tbody>
              {items.slice(0, 12).map((u) => (
                <tr key={u.id}>
                  <td className="nowrap">
                    <span className={cx(istDate(u.startsAt) === today && 'strong')}>{istDate(u.startsAt) === today ? 'Today' : fmtDay(u.startsAt)}</span>
                    <div className="sub">{fmtTime(u.startsAt)}</div>
                  </td>
                  <td>
                    <Link className="name" to={`/candidates/${u.applicationId}`}>
                      {u.name || 'Candidate'}
                    </Link>
                  </td>
                  <td className="small">{u.role || '–'}</td>
                  <td className="small">{u.interviewer ?? <span className="muted">Not assigned</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {items.length > 12 && (
            <div className="pager">
              <span>{items.length - 12} more this week</span>
              <Link to="/interviews">See all</Link>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function Funnel({ funnel }: { funnel: Dashboard['funnel'] }) {
  const max = Math.max(1, ...funnel.map((f) => f.n));
  return (
    <Panel title="Last 30 days" desc="How far the applications of the last 30 days got.">
      {funnel[0]?.n === 0 ? (
        <p className="muted small">No applications in the last 30 days.</p>
      ) : (
        <div className="funnel">
          {funnel.map((f) => (
            <div className="funnel-row" key={f.key}>
              <span>{f.label}</span>
              <span className="bar" aria-hidden>
                <i style={{ width: `${(f.n / max) * 100}%` }} />
              </span>
              <span className="v">{num(f.n)}</span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function Health({ d }: { d: Dashboard }) {
  const { can } = useAuth();
  const h = d.health;
  const g = h.google;
  const canFix = can('settings.read');
  const spendPct = h.aiBudgetUsd > 0 ? Math.min(100, (h.aiSpentUsd / h.aiBudgetUsd) * 100) : 0;
  const link = (to: string, label: string, primary = false) =>
    canFix ? (
      <Link to={to} className={cx('btn btn-sm', primary ? 'btn-primary' : 'btn-ghost')}>
        {label}
      </Link>
    ) : null;
  return (
    <Panel title="System health" flush>
      <ul className="health">
        <li>
          <span className={cx('dot', g?.status === 'active' ? 'ok' : 'bad')} aria-hidden />
          <div className="t">
            {!g ? (
              <>
                <b>Google is not connected</b>
                <span>The hiring inbox is not being read and no calendar invites go out.</span>
              </>
            ) : g.status === 'active' ? (
              <>
                <b>Google connected</b>
                <span>
                  {g.email}
                  {g.lastPolledAt ? ` · inbox read ${fmtAgo(g.lastPolledAt)}` : ' · inbox not read yet'}
                </span>
              </>
            ) : (
              <>
                <b>Google needs to be reconnected</b>
                <span>{g.email}: access was revoked or expired. New applications are not being read.</span>
              </>
            )}
          </div>
          <span className="act">{!g ? link('/settings/integrations', 'Connect', true) : g.status !== 'active' ? link('/settings/integrations', 'Reconnect Google', true) : null}</span>
        </li>
        <li>
          <span className={cx('dot', h.ai ? 'ok' : 'bad')} aria-hidden />
          <div className="t">
            <b>{h.ai ? 'AI scoring connected' : 'AI scoring not connected'}</b>
            <span>{h.ai ? 'Claude reads and scores new applications.' : 'Add an Anthropic key so applications get scored.'}</span>
          </div>
          <span className="act">{!h.ai && link('/settings/integrations', 'Add key')}</span>
        </li>
        <li>
          <span className={cx('dot', h.voice ? 'ok' : 'warn')} aria-hidden />
          <div className="t">
            <b>{h.voice ? 'Tara (voice) connected' : 'Tara (voice) not connected'}</b>
            <span>{h.voice ? 'Candidates can talk to Tara from their link.' : 'Candidates cannot take the voice screening yet.'}</span>
          </div>
          <span className="act">{!h.voice && link('/settings/integrations', 'Set up')}</span>
        </li>
        <li>
          <span className={cx('dot', h.failedTasks ? 'bad' : 'ok')} aria-hidden />
          <div className="t">
            <b>{h.failedTasks ? `${num(h.failedTasks)} background ${h.failedTasks === 1 ? 'task' : 'tasks'} failed` : 'No failed background tasks'}</b>
            <span>{h.failedTasks ? 'Things like calendar invites that did not go through after 3 tries.' : 'Confirmations, invites and alerts are going through.'}</span>
          </div>
          <span className="act">{h.failedTasks > 0 && link('/activity/tasks', 'Review')}</span>
        </li>
        <li>
          <span className={cx('dot', h.failedEmails ? 'bad' : 'ok')} aria-hidden />
          <div className="t">
            <b>{h.failedEmails ? `${num(h.failedEmails)} ${h.failedEmails === 1 ? 'email' : 'emails'} failed to send` : 'No failed emails'}</b>
            <span>{h.failedEmails ? 'See the error on each one.' : 'Every email sent so far went out.'}</span>
          </div>
          <span className="act">{h.failedEmails > 0 && link('/activity/emails?status=failed', 'Review')}</span>
        </li>
        <li>
          <span className={cx('dot', h.aiBudgetUsd > 0 && spendPct >= 90 ? 'bad' : h.aiBudgetUsd > 0 && spendPct >= 70 ? 'warn' : 'ok')} aria-hidden />
          <div className="t grow">
            <b>AI spend this month: {usd(h.aiSpentUsd)}</b>
            <span>{h.aiBudgetUsd > 0 ? `of a ${usd(h.aiBudgetUsd)} budget. Scoring pauses when it is used up.` : 'No monthly cap is set.'}</span>
            {h.aiBudgetUsd > 0 && (
              <div className={cx('meter', spendPct >= 90 ? 'bad' : spendPct >= 70 && 'warn')} role="meter" aria-valuenow={Math.round(spendPct)} aria-valuemin={0} aria-valuemax={100} aria-label="AI budget used">
                <i style={{ width: `${spendPct}%` }} />
              </div>
            )}
          </div>
          <span className="act">{link('/settings/ai', 'Usage')}</span>
        </li>
      </ul>
    </Panel>
  );
}

function DashboardSkeleton() {
  return (
    <div className="stack">
      <Skeleton h={64} style={{ borderRadius: 12 }} />
      <Skeleton h={78} style={{ borderRadius: 12 }} />
      <div className="dash">
        <div className="panel panel-body">
          <SkeletonBlock lines={6} />
        </div>
        <div className="panel panel-body">
          <SkeletonBlock lines={6} />
        </div>
      </div>
    </div>
  );
}
