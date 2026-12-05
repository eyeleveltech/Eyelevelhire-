import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, ExternalLink, MapPin, MessageSquare, Phone, UserCheck } from 'lucide-react';
import { api } from '../api/client.ts';
import type { BookingStatus, InterviewRow } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { FeedbackBlock } from '../components/Feedback.tsx';
import { Badge, Button, Empty, ErrorNote, PageHead, SkeletonBlock, cx } from '../components/ui.tsx';
import { fmtDay, fmtPhone, fmtTime, istDate } from '../lib/format.ts';
import { BOOKING_LABEL } from '../lib/labels.ts';

const DAY = 86_400_000;
const istMidnight = (ymd: string) => new Date(`${ymd}T00:00:00+05:30`);

export function InterviewsPage() {
  const { me } = useAuth();
  const interviewer = me?.role === 'interviewer';
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'past' ? 'past' : 'upcoming';
  const mine = interviewer || params.get('mine') === '1';
  const showCancelled = params.get('cancelled') === '1';
  const [openFeedback, setOpenFeedback] = useState<string | null>(null);

  const today = istDate(new Date());
  const range = useMemo(() => {
    const start = istMidnight(today);
    return view === 'past' ? { from: new Date(start.getTime() - 30 * DAY), to: start } : { from: start, to: new Date(start.getTime() + 30 * DAY) };
  }, [view, today]);

  const q = useQuery({
    queryKey: ['interviews', view, mine, today],
    queryFn: () => api.get<InterviewRow[]>('/interviews', { from: range.from.toISOString(), to: range.to.toISOString(), mine: mine ? '1' : undefined }),
    refetchInterval: 60_000,
  });

  const set = (k: string, v: string | null) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };

  const rows = (q.data ?? []).filter((r) => showCancelled || r.status !== 'cancelled');
  const ordered = view === 'past' ? [...rows].reverse() : rows;
  const days = useMemo(() => {
    const m = new Map<string, InterviewRow[]>();
    for (const r of ordered) {
      const d = istDate(r.startsAt);
      m.set(d, [...(m.get(d) ?? []), r]);
    }
    return [...m.entries()];
  }, [ordered]);
  const cancelledCount = (q.data ?? []).filter((r) => r.status === 'cancelled').length;

  return (
    <div className="page narrow">
      <PageHead
        title={interviewer ? 'My interviews' : 'Interviews'}
        sub={view === 'past' ? 'The last 30 days, latest first.' : 'Today and the next 30 days. Times are in IST.'}
      />
      <div className="row between" style={{ marginBottom: 16 }}>
        <div className="subnav" role="tablist" style={{ marginBottom: 0, borderBottom: 0 }}>
          <button role="tab" aria-selected={view === 'upcoming'} onClick={() => set('view', null)}>
            Upcoming
          </button>
          <button role="tab" aria-selected={view === 'past'} onClick={() => set('view', 'past')}>
            Past 30 days
          </button>
        </div>
        <div className="row" style={{ gap: 14 }}>
          {!interviewer && (
            <label className="check small">
              <input type="checkbox" checked={mine} onChange={(e) => set('mine', e.target.checked ? '1' : null)} />
              Only mine
            </label>
          )}
          <label className="check small">
            <input type="checkbox" checked={showCancelled} onChange={(e) => set('cancelled', e.target.checked ? '1' : null)} />
            Show cancelled{cancelledCount ? ` (${cancelledCount})` : ''}
          </label>
        </div>
      </div>
      {q.error && <ErrorNote error={q.error} />}
      {q.isLoading && (
        <div className="agenda-list panel-body">
          <SkeletonBlock lines={6} />
        </div>
      )}
      {q.data && days.length === 0 && (
        <div className="panel">
          <Empty icon={<CalendarDays />} title={view === 'past' ? 'No interviews in the last 30 days' : 'No interviews coming up'}>
            {interviewer
              ? 'When a candidate books a slot with you, it shows up here and you get an email.'
              : 'Candidates book a slot after talking to Tara. You can also book one from a candidate’s page.'}
          </Empty>
        </div>
      )}
      {days.map(([day, list]) => (
        <section className="agenda-day" key={day} aria-label={fmtDay(list[0]!.startsAt)}>
          <h2 className={cx(day === today && 'today')}>
            <b>{day === today ? 'Today' : fmtDay(list[0]!.startsAt)}</b>
            {day === today && <span>{fmtDay(list[0]!.startsAt)}</span>}
            <span>
              · {list.length} {list.length === 1 ? 'interview' : 'interviews'}
            </span>
          </h2>
          <div className="agenda-list">
            {list.map((r) => (
              <div key={r.id} className={cx('agenda-item', r.status === 'cancelled' && 'inactive')}>
                <div className="time">
                  {fmtTime(r.startsAt)}
                  <small>to {fmtTime(r.endsAt)}</small>
                </div>
                <div className="who" style={{ minWidth: 0 }}>
                  <Link className="name" to={`/candidates/${r.applicationId}`}>{r.candidate || r.contactName || 'Candidate'}</Link>
                  <div className="meta">
                    <span>{r.role || 'Role not given'}</span>
                    <span>
                      <UserCheck aria-hidden /> {r.interviewer ?? 'No interviewer'}
                    </span>
                    {r.contactPhone && (
                      <a className="tel" href={`tel:+91${r.contactPhone.replace(/\D/g, '').slice(-10)}`}>
                        <Phone aria-hidden /> {fmtPhone(r.contactPhone)}
                      </a>
                    )}
                    {r.location && (
                      <span className="where" title={r.location}>
                        <MapPin aria-hidden /> {r.location}
                      </span>
                    )}
                  </div>
                </div>
                <div className="side-acts">
                  <StatusBadge s={r.status} />
                  {r.status !== 'cancelled' && (
                    <Button size="sm" variant={openFeedback === r.id ? 'secondary' : 'ghost'} icon={<MessageSquare />} aria-expanded={openFeedback === r.id} onClick={() => setOpenFeedback(openFeedback === r.id ? null : r.id)}>
                      Feedback
                    </Button>
                  )}
                  <Link to={`/candidates/${r.applicationId}`} className="btn btn-ghost btn-sm" aria-label={`Open ${r.candidate}`}>
                    <ExternalLink />
                  </Link>
                </div>
                {openFeedback === r.id && (
                  <div className="agenda-feedback">
                    <FeedbackBlock bookingId={r.id} startOpen />
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function StatusBadge({ s }: { s: BookingStatus }) {
  const tone = s === 'booked' ? 'interview' : s === 'completed' ? 'ok' : s === 'no_show' ? 'danger' : 'closed';
  return <Badge tone={tone}>{BOOKING_LABEL[s]}</Badge>;
}
