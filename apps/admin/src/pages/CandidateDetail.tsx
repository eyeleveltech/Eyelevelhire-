import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarPlus,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Link2,
  Mail,
  MapPin,
  MoreHorizontal,
  Phone,
  RefreshCw,
  Send,
  Sparkles,
  Upload,
  UserCheck,
} from 'lucide-react';
import { ApiError, api } from '../api/client.ts';
import { useMembers, useNameOf, usePositions } from '../api/hooks.ts';
import { CLOSED_STAGES, type ApplicationDetail, type Booking, type Evaluation, type SlotRow, type Stage, type TranscriptTurn } from '../api/types.ts';
import { useAuth, useMe } from '../auth.tsx';
import { FeedbackBlock } from '../components/Feedback.tsx';
import { RejectionChoice } from '../components/Rejection.tsx';
import {
  Alert,
  Badge,
  Button,
  Confirm,
  Empty,
  ErrorNote,
  Modal,
  Panel,
  Score,
  SelectField,
  Skeleton,
  SkeletonBlock,
  StageBadge,
  TextArea,
  copyText,
  cx,
  useToast,
} from '../components/ui.tsx';
import { fileSize, fmtAgo, fmtDateTime, fmtDay, fmtPhone, fmtShortDate, fmtTime, humanKey, show, usdExact } from '../lib/format.ts';
import { BOOKING_LABEL, MESSAGE_LABEL, REC_LABEL, SCREENING_LABEL, SOURCE_LABEL, STAGE_ACTION, STAGE_HINT, STAGE_LABEL, templateName } from '../lib/labels.ts';

export const PROFILE_ORDER = [
  'totalExperienceYears',
  'experience',
  'currentCompany',
  'currentDesignation',
  'highestEducation',
  'institution',
  'graduationYear',
  'education',
  'keySkills',
  'noticePeriod',
  'currentCtc',
  'expectedCtc',
  'portfolioLinks',
];
const PROFILE_LABEL: Record<string, string> = {
  totalExperienceYears: 'Experience (years)',
  experience: 'Work history',
  education: 'All education',
  currentCompany: 'Current company',
  currentDesignation: 'Current designation',
  highestEducation: 'Education',
  institution: 'Institution',
  graduationYear: 'Graduation year',
  keySkills: 'Key skills',
  noticePeriod: 'Notice period',
  currentCtc: 'Current CTC',
  expectedCtc: 'Expected CTC',
  portfolioLinks: 'Portfolio',
  location: 'Lives in',
  candidateStatus: 'Fresher or working',
  joiningDate: 'Can join',
  travelOk: 'OK to travel to the office',
};

export function CandidatePage() {
  const { id = '' } = useParams();
  const me = useMe();
  const q = useQuery({ queryKey: ['application', id], queryFn: () => api.get<ApplicationDetail>(`/applications/${id}`) });
  const a = q.data;

  useEffect(() => {
    if (a) document.title = `${a.candidate.name || 'Candidate'} · EyeLevel Hire`;
  }, [a]);

  return (
    <div className="page">
      <Link to="/candidates" className="back">
        <ArrowLeft /> Candidates
      </Link>
      {q.error instanceof ApiError && q.error.status === 404 && (me.role === 'recruiter' || me.role === 'interviewer') ? (
        <Empty title="This candidate is not shared with you">
          {me.role === 'recruiter'
            ? 'Team leaders see the candidates assigned to them. Ask HR to change the recruiter on this candidate to you if you should see it.'
            : 'Interviewers see the candidates they are booked to interview. Ask HR if you should see this one.'}
        </Empty>
      ) : q.error ? (
        <ErrorNote error={q.error} title="Could not open this candidate" />
      ) : !a ? (
        <DetailSkeleton />
      ) : (
        <Detail a={a} />
      )}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="stack">
      <Skeleton w={280} h={30} />
      <Skeleton w={420} h={16} />
      <Skeleton h={56} style={{ borderRadius: 12 }} />
      <div className="two-col">
        <div className="panel panel-body">
          <SkeletonBlock lines={8} />
        </div>
        <div className="panel panel-body">
          <SkeletonBlock lines={6} />
        </div>
      </div>
    </div>
  );
}

function useInvalidate(id: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['application', id] });
    void qc.invalidateQueries({ queryKey: ['applications'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
    void qc.invalidateQueries({ queryKey: ['interviews'] });
  };
}

function Detail({ a }: { a: ApplicationDetail }) {
  const { can } = useAuth();
  const positions = usePositions().data ?? [];
  const nameOf = useNameOf();
  const position = positions.find((p) => p.id === a.positionId);
  const c = a.candidate;
  const activeBooking = a.bookings.find((b) => b.status === 'booked') ?? null;

  return (
    <>
      <div className="cand-head">
        <div style={{ minWidth: 0 }}>
          <h1>{c.name || 'No name given'}</h1>
          <div className="contact">
            {c.email && (
              <a href={`mailto:${c.email}`}>
                <Mail aria-hidden /> {c.email}
              </a>
            )}
            {c.phone && (
              <a href={`tel:+91${c.phone.replace(/\D/g, '').slice(-10)}`}>
                <Phone aria-hidden /> {fmtPhone(c.phone)}
              </a>
            )}
            {c.city && (
              <span>
                <MapPin aria-hidden /> {c.city}
              </span>
            )}
            {!c.email && !c.phone && <span className="muted">No contact details</span>}
          </div>
          <div className="meta">
            <span>
              Applied for <b style={{ color: 'var(--ink)' }}>{position?.title ?? (a.roleApplied || 'an unspecified role')}</b>
            </span>
            <span aria-hidden>·</span>
            <span>{fmtDay(a.receivedAt)}</span>
            <span aria-hidden>·</span>
            <span>{SOURCE_LABEL[a.source] ?? a.source}</span>
            <span aria-hidden>·</span>
            <span>Recruiter: {nameOf(a.ownerUserId) ?? a.ownerName ?? (a.ownerUserId ? 'a team member' : 'not assigned')}</span>
          </div>
        </div>
      </div>

      <StageBar a={a} activeBooking={activeBooking} />
      <SameJobTwice a={a} />

      <div className="two-col">
        <div className="stack">
          <AiPanel a={a} />
          <InterviewsPanel a={a} activeBooking={activeBooking} />
          <TaraPanel a={a} />
          <ProfilePanel a={a} />
          <EmailsPanel a={a} />
        </div>
        <div className="stack">
          {a.duplicates.length > 0 && <DuplicatesPanel a={a} />}
          {can('applications.write') && <EditPanel a={a} />}
          <NotesPanel a={a} />
          <DocumentsPanel a={a} />
          <HistoryPanel a={a} />
          {a.otherApplications.length > 0 && (
            <Panel title="Other applications by this person">
              <ul className="list">
                {a.otherApplications.map((o) => (
                  <li key={o.id}>
                    <Link to={`/candidates/${o.id}`} className="row between" style={{ textDecoration: 'none', color: 'inherit' }}>
                      <span>
                        <b className="small">{o.roleApplied || 'Role not given'}</b>
                        <span className="muted xs" style={{ display: 'block' }}>
                          {fmtShortDate(o.receivedAt)}
                        </span>
                      </span>
                      <StageBadge stage={o.stage} />
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- the same person twice
const sameJob = (a: ApplicationDetail, o: ApplicationDetail['otherApplications'][number]) =>
  a.positionId && o.positionId ? a.positionId === o.positionId : !!a.roleApplied.trim() && a.roleApplied.trim().toLowerCase() === o.roleApplied.trim().toLowerCase();

/** This person has another open application for the same job: usually a second email to the inbox. */
function SameJobTwice({ a }: { a: ApplicationDetail }) {
  const { can } = useAuth();
  const toast = useToast();
  const invalidate = useInvalidate(a.id);
  const [confirm, setConfirm] = useState(false);
  const close = useMutation({
    mutationFn: () => api.post(`/applications/${a.id}/stage`, { to: 'withdrawn', reason: 'Duplicate application', notify: false }),
    onSuccess: () => {
      toast('Closed as a duplicate.');
      setConfirm(false);
      invalidate();
    },
  });
  if (CLOSED_STAGES.has(a.stage)) return null;
  const twin = a.otherApplications.find((o) => !CLOSED_STAGES.has(o.stage) && sameJob(a, o));
  if (!twin) return null;
  const canClose = can('applications.write') && a.nextStages.includes('withdrawn');
  return (
    <div className="dup-banner">
      <Alert tone="warn" title="Applied for this job twice">
        The other application came on {fmtShortDate(twin.receivedAt)} and is at {STAGE_LABEL[twin.stage]}. Keep one and close the other.
      </Alert>
      <div className="row">
        <Link to={`/candidates/${twin.id}`} className="btn btn-secondary btn-sm">
          Open the other one
        </Link>
        {canClose && (
          <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
            Close this one as a duplicate
          </Button>
        )}
      </div>
      <Confirm
        open={confirm}
        title="Close this application as a duplicate?"
        confirmLabel="Close as duplicate"
        busy={close.isPending}
        onConfirm={() => close.mutate()}
        onClose={() => setConfirm(false)}
      >
        <p>It moves to Withdrawn with the reason "Duplicate application". The candidate gets no message, and the other application carries on as it is.</p>
        {close.error && <ErrorNote error={close.error} />}
      </Confirm>
    </div>
  );
}

const MATCHED_ON: Record<'email' | 'phone' | 'name', string> = { email: 'Same email', phone: 'Same phone', name: 'Same name' };

/** Another candidate record that may be this person; an owner or admin can merge it into this one. */
function DuplicatesPanel({ a }: { a: ApplicationDetail }) {
  const { can } = useAuth();
  const toast = useToast();
  const invalidate = useInvalidate(a.id);
  const [target, setTarget] = useState<ApplicationDetail['duplicates'][number] | null>(null);
  const merge = useMutation({
    mutationFn: (fromId: string) => api.post<{ moved: number }>(`/candidates/${a.candidateId}/merge`, { fromId }),
    onSuccess: (r) => {
      toast(r.moved === 1 ? 'Merged. 1 application moved here.' : `Merged. ${r.moved} applications moved here.`);
      setTarget(null);
      invalidate();
    },
  });
  const c = a.candidate;
  const fills = (d: ApplicationDetail['duplicates'][number]) =>
    [!c.email && d.email && 'email', !c.phone && d.phone && 'phone', !c.city && d.city && 'city'].filter((x): x is string => !!x);
  return (
    <Panel title="Possibly the same person" desc="Another record looks like this candidate. If it is the same person, merge it into this one.">
      <ul className="list">
        {a.duplicates.map((d) => (
          <li key={d.id} className="dup">
            <div className="row between" style={{ alignItems: 'flex-start' }}>
              <div style={{ minWidth: 0 }}>
                <b className="small">{d.name || 'No name given'}</b>
                <span className="muted xs" style={{ display: 'block' }}>
                  {[d.email, d.phone && fmtPhone(d.phone), d.city].filter(Boolean).join(' · ') || 'No contact details'}
                </span>
              </div>
              <span className="row" style={{ gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {d.matchedOn.map((m) => (
                  <Badge key={m} tone={m === 'name' ? 'neutral' : 'warn'}>
                    {MATCHED_ON[m]}
                  </Badge>
                ))}
              </span>
            </div>
            {d.applications.map((o) => (
              <Link key={o.id} to={`/candidates/${o.id}`} className="row between dup-app">
                <span className="small">
                  {o.roleApplied || 'Role not given'} <span className="muted xs">· {fmtShortDate(o.receivedAt)}</span>
                </span>
                <StageBadge stage={o.stage} />
              </Link>
            ))}
            {can('applications.write') && (
              <Button size="sm" onClick={() => setTarget(d)}>
                Merge into this record
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Confirm
        open={!!target}
        title="Merge these two records?"
        confirmLabel="Merge"
        busy={merge.isPending}
        onConfirm={() => target && merge.mutate(target.id)}
        onClose={() => {
          setTarget(null);
          merge.reset();
        }}
      >
        {target && (
          <>
            <p>
              {target.applications.length === 1 ? 'The application' : `All ${target.applications.length} applications`} of <b>{target.name || 'the other record'}</b> {target.applications.length === 1 ? 'moves' : 'move'} to{' '}
              <b>{c.name || 'this candidate'}</b>, with their notes, files and history.
            </p>
            <p>
              {fills(target).length ? `Its ${fills(target).join(' and ')} fill${fills(target).length === 1 ? 's' : ''} what is missing here. ` : ''}The other record is then
              removed. This cannot be undone.
            </p>
            {merge.error && <ErrorNote error={merge.error} />}
          </>
        )}
      </Confirm>
    </Panel>
  );
}

// ---------------------------------------------------------------- stage moves and actions
const FLOW: Stage[] = ['received', 'ai_scored', 'shortlisted', 'screening_sent', 'screening_done', 'interview_booked', 'interviewed', 'hired'];
/** A move back along the normal flow (e.g. a no-show sent back to booking). */
const isBack = (from: Stage, to: Stage) => FLOW.indexOf(to) >= 0 && FLOW.indexOf(from) > FLOW.indexOf(to);
const moveLabel = (from: Stage, to: Stage) => (isBack(from, to) ? `Back to ${STAGE_LABEL[to]}` : STAGE_ACTION[to]);

function StageBar({ a, activeBooking }: { a: ApplicationDetail; activeBooking: Booking | null }) {
  const { can } = useAuth();
  const toast = useToast();
  const invalidate = useInvalidate(a.id);
  const [target, setTarget] = useState<Stage | null>(null);
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  const write = can('applications.write');
  const move = useMutation({
    mutationFn: (to: Stage) => api.post<{ from: Stage; to: Stage }>(`/applications/${a.id}/stage`, { to, reason, notify }),
    onSuccess: (r) => {
      toast(`Moved to ${STAGE_LABEL[r.to]}.`);
      setTarget(null);
      setReason('');
      invalidate();
    },
  });
  // forward moves first, closing moves last
  const moves = [...a.nextStages].sort((x, y) => Number(CLOSED_STAGES.has(x) && x !== 'hired') - Number(CLOSED_STAGES.has(y) && y !== 'hired'));
  const closing = target ? CLOSED_STAGES.has(target) && target !== 'hired' : false;
  // the one obvious next step gets the primary button
  const primaryMove = (['hired', 'shortlisted', 'interviewed', 'screening_done'] as Stage[]).find((s) => moves.includes(s) && !isBack(a.stage, s));

  return (
    <div className="stagebar">
      <span className="now">
        Stage <StageBadge stage={a.stage} />
        <span className="xs">since {fmtAgo(a.stageChangedAt)}</span>
      </span>
      {write && moves.length > 0 && (
        <div className="moves" role="group" aria-label="Move to another stage">
          {moves.map((s) => {
            const isClose = CLOSED_STAGES.has(s) && s !== 'hired';
            const primary = s === primaryMove;
            return (
              <Button key={s} size="sm" variant={primary ? 'primary' : isClose ? 'danger' : 'secondary'} title={STAGE_HINT[s]} onClick={() => { setNotify(true); setTarget(s); }}>
                {moveLabel(a.stage, s)}
              </Button>
            );
          })}
        </div>
      )}
      {write && (
        <div className="right">
          <MoreActions a={a} activeBooking={activeBooking} />
        </div>
      )}
      <Modal
        open={target !== null}
        onClose={() => {
          setTarget(null);
          move.reset();
        }}
        title={target ? `${moveLabel(a.stage, target)}: ${a.candidate.name}` : ''}
        footer={
          <>
            <Button variant="ghost" onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button variant={closing ? 'danger-solid' : 'primary'} loading={move.isPending} onClick={() => target && move.mutate(target)}>
              {target ? `Move to ${STAGE_LABEL[target]}` : 'Move'}
            </Button>
          </>
        }
      >
        {target && (
          <div className="stack">
            <p className="small">
              From <StageBadge stage={a.stage} /> to <StageBadge stage={target} />. {STAGE_HINT[target]}
            </p>
            {closing && (
              <Alert tone="warn">This closes the application. Reminders and invitations stop. It can be reopened later from this page.</Alert>
            )}
            {(target === 'rejected' || target === 'not_selected') && <RejectionChoice notify={notify} onChange={setNotify} />}
            {target === 'shortlisted' && (
              <Alert tone="info">The Tara link (or, if screening is off for the job, the interview invitation) is emailed next, if emails are on.</Alert>
            )}
            {target === 'interview_booked' && !activeBooking && (
              <Alert tone="info">
                This only changes the stage. To give them a real slot with a calendar invite, use <b>Book a slot</b> instead.
              </Alert>
            )}
            <TextArea label="Reason" optional rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Shown in the stage history" maxLength={500} />
            <ErrorNote error={move.error} />
          </div>
        )}
      </Modal>
    </div>
  );
}

function MoreActions({ a, activeBooking }: { a: ApplicationDetail; activeBooking: Booking | null }) {
  const toast = useToast();
  const invalidate = useInvalidate(a.id);
  const [open, setOpen] = useState(false);
  const [booking, setBooking] = useState(false);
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

  const resend = useMutation({
    mutationFn: (kind: 'screening_link' | 'invitation' | 'confirmation') => api.post<{ outcome: string; message: string }>(`/applications/${a.id}/resend`, { kind }),
    onSuccess: (r) => {
      toast(r.message, r.outcome === 'skipped' ? 'error' : 'ok');
      invalidate();
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const link = useMutation({
    mutationFn: () => api.post<{ url: string }>(`/applications/${a.id}/link`),
    onSuccess: async (r) => {
      const ok = await copyText(r.url);
      toast(ok ? 'Candidate link copied. It opens their own page: share it only with them.' : `Copy this link: ${r.url}`);
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const canScreening = a.stage === 'screening_sent';
  const canInvite = ['shortlisted', 'screening_sent', 'screening_done'].includes(a.stage) && !activeBooking;
  const canConfirm = !!activeBooking;
  // The server's rule for recruiters (services/booking.ts): any time from Shortlisted until the interview,
  // also before the candidate has talked to Tara (e.g. after a phone call).
  const canBook = ['shortlisted', 'screening_sent', 'screening_done', 'interview_booked'].includes(a.stage);
  const noEmail = !a.candidate.email && !a.candidate.phone;
  const item = (label: string, icon: ReactNode, onClick: () => void, disabled?: string) => (
    <button
      role="menuitem"
      disabled={!!disabled}
      title={disabled}
      onClick={() => {
        setOpen(false);
        onClick();
      }}
    >
      {icon} {label}
    </button>
  );

  return (
    <>
      {canBook && (
        <Button size="sm" icon={<CalendarPlus />} onClick={() => setBooking(true)}>
          {activeBooking ? 'Move interview' : 'Book a slot'}
        </Button>
      )}
      <div className="user-menu" ref={ref}>
        <Button size="sm" icon={resend.isPending || link.isPending ? undefined : <MoreHorizontal />} loading={resend.isPending || link.isPending} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          More
        </Button>
        {open && (
          <div className="menu" role="menu" style={{ minWidth: 270 }}>
            <div className="menu-note">Send again</div>
            {item('Tara link', <Send />, () => resend.mutate('screening_link'), noEmail ? 'No email address or phone' : canScreening ? undefined : 'Only while the stage is "Tara link sent"')}
            {item('Interview invitation', <Send />, () => resend.mutate('invitation'), noEmail ? 'No email address or phone' : canInvite ? undefined : 'Only for shortlisted candidates who have not booked')}
            {item('Booking confirmation', <Send />, () => resend.mutate('confirmation'), noEmail ? 'No email address or phone' : canConfirm ? undefined : 'There is no booked interview')}
            <hr style={{ margin: '4px 0' }} />
            {item('Copy candidate link', <Link2 />, () => link.mutate())}
          </div>
        )}
      </div>
      <BookSlot a={a} open={booking} onClose={() => setBooking(false)} current={activeBooking} />
    </>
  );
}

function BookSlot({ a, open, onClose, current }: { a: ApplicationDetail; open: boolean; onClose: () => void; current: Booking | null }) {
  const toast = useToast();
  const invalidate = useInvalidate(a.id);
  const slots = useQuery({ queryKey: ['slots'], queryFn: () => api.get<SlotRow[]>('/slots'), enabled: open, staleTime: 10_000 });
  const [key, setKey] = useState('');
  const book = useMutation({
    mutationFn: () => api.post<{ ok: true; msg: string }>(`/applications/${a.id}/book`, { key }),
    onSuccess: (r) => {
      toast(r.msg);
      setKey('');
      onClose();
      invalidate();
    },
  });
  const byDay = useMemo(() => {
    const m = new Map<string, SlotRow[]>();
    for (const s of slots.data ?? []) m.set(s.date, [...(m.get(s.date) ?? []), s]);
    return [...m.entries()];
  }, [slots.data]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={current ? 'Move the interview' : `Book a slot for ${a.candidate.name}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!key} loading={book.isPending} onClick={() => book.mutate()}>
            {current ? 'Move to this slot' : 'Book this slot'}
          </Button>
        </>
      }
    >
      <div className="stack">
        <p className="small muted">
          A confirmation and a calendar invite go to {a.candidate.email || 'the candidate'} (if emails are on).
          {current && ` Their current slot (${fmtDay(current.startsAt)}, ${fmtTime(current.startsAt)}) is released.`}
        </p>
        {!a.candidate.email && <Alert tone="warn">Add the candidate's email address first: the confirmation goes there.</Alert>}
        {slots.isLoading && <SkeletonBlock lines={5} />}
        <ErrorNote error={slots.error} />
        {slots.data && slots.data.length === 0 && (
          <Empty title="No open slots">Check the days, hours and blocked dates in Settings › Interview slots.</Empty>
        )}
        {byDay.length > 0 && (
          <div className="slot-grid">
            {byDay.map(([date, list]) => (
              <div className="slot-day" key={date}>
                <h4>{list[0]?.day ?? date}</h4>
                <div className="slot-times">
                  {list.map((s) => {
                    const left = s.capacity === null ? null : s.capacity - s.booked;
                    const full = left !== null && left <= 0;
                    const mine = current?.slotKey === s.key;
                    return (
                      <button key={s.key} type="button" className="slot-btn" aria-pressed={key === s.key} disabled={full || mine} onClick={() => setKey(s.key)}>
                        {s.time}
                        <small>{mine ? 'Current slot' : left === null ? `${s.booked} booked` : full ? 'Full' : `${left} of ${s.capacity} left`}</small>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
        <ErrorNote error={book.error} />
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- AI
const lines = (t: string) =>
  t
    .split(/\n|(?:^|\s)[•\-–]\s+/)
    .map((x) => x.replace(/^[\s•\-–*]+/, '').trim())
    .filter(Boolean);

function Points({ text }: { text: string }) {
  const l = lines(text);
  if (!l.length) return <p className="muted small">None noted.</p>;
  if (l.length === 1) return <p className="small">{l[0]}</p>;
  return (
    <ul className="points">
      {l.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
}

export function EvalView({ e }: { e: Evaluation }) {
  const rec = e.recommendation;
  return (
    <div className="stack">
      <div className="eval-top">
        <div className={cx('big-score', rec ?? 'none')} aria-label={`Score ${e.score ?? 'none'} out of 10`}>
          <span>
            {e.score ?? '–'}
            <small>/10</small>
          </span>
        </div>
        <div className="grow">
          <div className="row" style={{ gap: 8 }}>
            {rec && <Badge tone={rec === 'proceed' ? 'ok' : rec === 'hold' ? 'warn' : 'danger'}>AI says: {REC_LABEL[rec]}</Badge>}
            {e.mustHavesMet === false && <Badge tone="danger">Must-have missing</Badge>}
            <span className="muted xs">
              {fmtDateTime(e.createdAt)} · {e.model}
            </span>
          </div>
          {e.why && <p style={{ marginTop: 8 }}>{e.why}</p>}
        </div>
      </div>
      <div className="split">
        <div>
          <h3 className="small strong" style={{ marginBottom: 4 }}>
            Strengths
          </h3>
          <Points text={e.strengths} />
        </div>
        <div>
          <h3 className="small strong" style={{ marginBottom: 4 }}>
            Gaps
          </h3>
          <Points text={e.gaps} />
        </div>
      </div>
      {e.mustHaveNote && (
        <Alert tone={e.mustHavesMet === false ? 'warn' : 'info'} title="Must-have">
          {e.mustHaveNote}
        </Alert>
      )}
    </div>
  );
}

function AiPanel({ a }: { a: ApplicationDetail }) {
  const { can } = useAuth();
  const toast = useToast();
  const invalidate = useInvalidate(a.id);
  const rescore = useMutation({
    mutationFn: () => api.post<Evaluation>(`/applications/${a.id}/rescore`),
    onSuccess: (e) => {
      toast(`Scored again: ${e.score ?? '–'}/10${e.recommendation ? `, ${REC_LABEL[e.recommendation]}` : ''}.`);
      invalidate();
    },
  });
  const [latest, ...older] = a.evaluations;
  return (
    <Panel
      title="AI evaluation"
      actions={
        can('applications.write') && (
          <Button size="sm" icon={<RefreshCw />} loading={rescore.isPending} onClick={() => rescore.mutate()}>
            Score again
          </Button>
        )
      }
    >
      <div className="stack">
        <ErrorNote error={rescore.error} />
        {!latest ? (
          <Empty icon={<Sparkles />} title="Not scored yet">
            The AI scores new applications when it is connected. Use Score again after uploading a CV or changing the job.
          </Empty>
        ) : (
          <EvalView e={latest} />
        )}
        {older.length > 0 && (
          <details className="disclosure">
            <summary>
              <ChevronRight aria-hidden /> Earlier scores ({older.length})
            </summary>
            <ul className="list" style={{ marginTop: 10 }}>
              {older.map((e) => (
                <li key={e.id}>
                  <div className="row" style={{ gap: 10 }}>
                    <Score score={e.score} recommendation={e.recommendation} />
                    <span className="muted xs">
                      {fmtDateTime(e.createdAt)} · {e.model} · {usdExact(e.costMicroUsd / 1e6)}
                    </span>
                  </div>
                  {e.why && <p className="small" style={{ marginTop: 4 }}>{e.why}</p>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- interviews
function InterviewsPanel({ a, activeBooking }: { a: ApplicationDetail; activeBooking: Booking | null }) {
  const { can } = useAuth();
  const toast = useToast();
  const invalidate = useInvalidate(a.id);
  const members = useMembers().data ?? [];
  const nameOf = useNameOf();
  const [cancel, setCancel] = useState<{ b: Booking; status: 'cancelled' | 'no_show' } | null>(null);
  const cancelM = useMutation({
    mutationFn: (x: { id: string; status: 'cancelled' | 'no_show' }) => api.post(`/interviews/${x.id}/cancel`, { status: x.status }),
    onSuccess: (_r, x) => {
      toast(x.status === 'no_show' ? 'Marked as did not come. They are back to booking.' : 'Interview cancelled. They are back to booking.');
      setCancel(null);
      invalidate();
    },
  });
  const reassign = useMutation({
    mutationFn: (x: { id: string; userId: string }) => api.post(`/interviews/${x.id}/reassign`, { userId: x.userId }),
    onSuccess: () => {
      toast('Interviewer changed. They get an email and a calendar invite.');
      invalidate();
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const write = can('applications.write');
  if (a.bookings.length === 0)
    return (
      <Panel title="Interview">
        <p className="muted small">No interview booked yet. {write && ['shortlisted', 'screening_sent', 'screening_done'].includes(a.stage) ? 'They can book from their own page, or use Book a slot above to book for them.' : ''}</p>
      </Panel>
    );
  return (
    <Panel title={a.bookings.length > 1 ? 'Interviews' : 'Interview'}>
      <ul className="list">
        {a.bookings.map((b) => {
          const active = b.status === 'booked';
          return (
            <li key={b.id}>
              <div className="row between" style={{ alignItems: 'flex-start' }}>
                <div>
                  <b>
                    {fmtDay(b.startsAt)}, {fmtTime(b.startsAt)}
                  </b>
                  <span className="muted small"> to {fmtTime(b.endsAt)}</span>
                  <div className="small muted" style={{ marginTop: 2 }}>
                    {b.location}
                  </div>
                </div>
                <Badge tone={active ? 'interview' : b.status === 'completed' ? 'ok' : b.status === 'no_show' ? 'danger' : 'closed'}>{BOOKING_LABEL[b.status]}</Badge>
              </div>
              <div className="row" style={{ marginTop: 10, gap: 8 }}>
                <UserCheck size={16} className="muted" aria-hidden />
                {active && write && members.length > 0 ? (
                  <label className="row" style={{ gap: 6 }}>
                    <span className="small">Interviewer</span>
                    <select
                      className="select sm"
                      style={{ width: 'auto' }}
                      value={b.interviewerUserId ?? ''}
                      disabled={reassign.isPending}
                      onChange={(e) => e.target.value && reassign.mutate({ id: b.id, userId: e.target.value })}
                    >
                      {!b.interviewerUserId && <option value="">Not assigned</option>}
                      {members.map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span className="small">Interviewer: {nameOf(b.interviewerUserId) ?? b.interviewerName ?? (b.interviewerUserId ? 'a team member' : 'not assigned')}</span>
                )}
                {active && write && (
                  <span className="btn-group" style={{ marginLeft: 'auto' }}>
                    <Button size="sm" onClick={() => setCancel({ b, status: 'no_show' })}>
                      Did not come
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => setCancel({ b, status: 'cancelled' })}>
                      Cancel interview
                    </Button>
                  </span>
                )}
              </div>
              {b.status !== 'cancelled' && (
                <div style={{ marginTop: 12 }}>
                  <h3 className="small strong" style={{ marginBottom: 6 }}>
                    Feedback
                  </h3>
                  <FeedbackBlock bookingId={b.id} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!activeBooking && a.stage === 'interview_booked' && (
        <div style={{ marginTop: 12 }}>
          <Alert tone="warn">The stage says Interview booked, but there is no active booking. Book a slot, or move the stage.</Alert>
        </div>
      )}
      <Confirm
        open={cancel !== null}
        title={cancel?.status === 'no_show' ? 'Mark as did not come?' : 'Cancel this interview?'}
        confirmLabel={cancel?.status === 'no_show' ? 'Mark did not come' : 'Cancel interview'}
        danger
        busy={cancelM.isPending}
        onClose={() => {
          setCancel(null);
          cancelM.reset();
        }}
        onConfirm={() => cancel && cancelM.mutate({ id: cancel.b.id, status: cancel.status })}
      >
        <div className="stack sm">
          <p>
            {cancel && `${fmtDay(cancel.b.startsAt)}, ${fmtTime(cancel.b.startsAt)}. `}
            The slot is released and the calendar event removed. {a.candidate.name} goes back to <b>Talked to Tara</b> so they can book again.
          </p>
          <ErrorNote error={cancelM.error} />
        </div>
      </Confirm>
    </Panel>
  );
}

// ---------------------------------------------------------------- Tara
export function KeyValues({ obj, order }: { obj: Record<string, unknown>; order?: string[] }) {
  const keys = Object.keys(obj).filter((k) => show(obj[k]) !== '');
  if (order) keys.sort((x, y) => (order.indexOf(x) + 1 || 99) - (order.indexOf(y) + 1 || 99));
  if (!keys.length) return <p className="muted small">Nothing recorded.</p>;
  return (
    <dl className="kv">
      {keys.map((k) => (
        <div key={k} style={{ display: 'contents' }}>
          <dt>{PROFILE_LABEL[k] ?? humanKey(k)}</dt>
          <dd>{k === 'portfolioLinks' ? <Linkify text={show(obj[k])} /> : show(obj[k])}</dd>
        </div>
      ))}
    </dl>
  );
}

function Linkify({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s,]+)/g);
  return (
    <>
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noreferrer noopener">
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

/** mm:ss */
const clock = (secs: number | null | undefined) => (secs == null ? '' : `${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, '0')}`);

/** The answers that matter most, as tags at the top of the panel. */
function TaraTags({ a }: { a: ApplicationDetail }) {
  const s = a.saidProfile ?? {};
  const tags: { label: string; value: string; tone?: string }[] = [];
  const add = (label: string, v: unknown, tone?: string) => {
    const value = show(v);
    if (value) tags.push({ label, value, tone });
  };
  add('Lives in', s.location);
  add('', s.candidateStatus);
  add('Earns now', s.currentCtc);
  add('Expects', s.expectedCtc);
  add('Can join', s.joiningDate);
  if (s.travelOk === true || s.travelOk === false) tags.push({ label: 'Travel to office', value: s.travelOk ? 'OK' : 'Not OK', tone: s.travelOk ? 'ok' : 'bad' });
  if (a.onsiteOk !== null) tags.push({ label: 'On-site work', value: a.onsiteOk ? 'OK' : 'Not OK', tone: a.onsiteOk ? 'ok' : 'bad' });
  if (a.interest) tags.push({ label: 'Interested', value: a.interest === 'yes' ? 'Yes' : a.interest === 'no' ? 'No' : 'Unclear', tone: a.interest === 'yes' ? 'ok' : a.interest === 'no' ? 'bad' : undefined });
  if (!tags.length) return null;
  return (
    <ul className="tags" aria-label="Key answers">
      {tags.map((t, i) => (
        <li key={i} className={cx('tag', t.tone && `tag-${t.tone}`)}>
          {t.label && <span className="tag-l">{t.label}</span>}
          <b>{t.value}</b>
        </li>
      ))}
    </ul>
  );
}

function Transcript({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['transcript', id],
    queryFn: () => api.get<{ transcript: TranscriptTurn[]; durationSecs: number | null; note?: string }>(`/screenings/${id}/transcript`),
    enabled: open,
    staleTime: Infinity,
  });
  return (
    <details className="disclosure" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <ChevronRight aria-hidden /> Full transcript
      </summary>
      <div style={{ marginTop: 10 }}>
        {q.isLoading && <SkeletonBlock lines={4} />}
        <ErrorNote error={q.error} />
        {q.data && !q.data.transcript.length && <p className="muted small">{q.data.note ?? 'No transcript was saved for this call.'}</p>}
        {q.data && q.data.transcript.length > 0 && (
          <ol className="transcript">
            {q.data.transcript.map((t, i) => {
              const tara = t.role !== 'user';
              return (
                <li key={i} className={tara ? 'tara' : 'cand'}>
                  <span className="who">
                    {tara ? 'Tara' : 'Candidate'}
                    {t.at != null && <span className="at">{clock(t.at)}</span>}
                  </span>
                  <p>{t.message}</p>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </details>
  );
}

function TaraPanel({ a }: { a: ApplicationDetail }) {
  const { can } = useAuth();
  const full = can('applications.read_salary');
  return (
    <Panel title="Conversation with Tara" desc="The voice screening the candidate takes from their link.">
      {a.screenings.length === 0 && !a.interest ? (
        <p className="muted small">
          {a.stage === 'screening_sent' ? 'The link was sent. They have not talked to Tara yet.' : 'No conversation yet.'}
        </p>
      ) : (
        <div className="stack">
          <TaraTags a={a} />
          {a.screenings.map((s, i) => (
            <div key={s.id} className="stack sm" style={i ? { borderTop: '1px solid var(--line)', paddingTop: 14 } : undefined}>
              <div className="row" style={{ gap: 8 }}>
                <Badge tone={s.status === 'completed' ? 'ok' : s.status === 'failed' ? 'danger' : 'warn'}>{SCREENING_LABEL[s.status] ?? s.status}</Badge>
                <span className="muted xs">
                  {fmtDateTime(s.startedAt)}
                  {s.durationSecs ? ` · ${clock(s.durationSecs)} long` : ''} · {s.candidateTurns} {s.candidateTurns === 1 ? 'reply' : 'replies'} from the candidate
                </span>
              </div>
              {full && s.conversationId && (
                <audio className="tara-audio" controls preload="none" src={`/v1/screenings/${s.id}/audio`}>
                  Your browser cannot play the recording.
                </audio>
              )}
              {s.summary && <p className="pre small">{s.summary}</p>}
              {full && s.conversationId && <Transcript id={s.id} />}
              {Object.keys(s.collected ?? {}).length > 0 && (
                <details className="disclosure">
                  <summary>
                    <ChevronRight aria-hidden /> Answers collected
                  </summary>
                  <div style={{ marginTop: 8 }}>
                    <KeyValues obj={s.collected} />
                  </div>
                </details>
              )}
            </div>
          ))}
          {!full && a.screenings.some((s) => s.conversationId) && <p className="muted xs">The recording and full transcript are shown to HR only (they include pay).</p>}
        </div>
      )}
    </Panel>
  );
}

function ProfilePanel({ a }: { a: ApplicationDetail }) {
  return (
    <Panel title="Profile from the application" desc="Read by the AI from the email and CV.">
      <KeyValues obj={a.profile ?? {}} order={PROFILE_ORDER} />
    </Panel>
  );
}

function EmailsPanel({ a }: { a: ApplicationDetail }) {
  return (
    <Panel title="Messages to this candidate" flush>
      {a.messages.length === 0 ? (
        <p className="muted small" style={{ padding: '14px 18px' }}>
          Nothing emailed yet.
        </p>
      ) : (
        <div className="table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>Message</th>
                <th>Status</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {a.messages.map((m) => (
                <tr key={m.id}>
                  <td>
                    <div className="small strong">{templateName(m.templateKey)}{m.channel === 'whatsapp' && <span className="channel-wa">WhatsApp</span>}</div>
                    <div className="sub ellipsis" style={{ maxWidth: 360 }} title={m.subject}>
                      {m.subject}
                    </div>
                  </td>
                  <td>
                    <Badge tone={m.status === 'sent' ? 'ok' : m.status === 'failed' ? 'danger' : m.status === 'skipped' ? 'warn' : 'neutral'}>{MESSAGE_LABEL[m.status]}</Badge>
                    {m.error && m.status !== 'sent' && (
                      <div className="sub" style={{ maxWidth: 260, overflowWrap: 'anywhere' }}>
                        {m.error}
                      </div>
                    )}
                  </td>
                  <td className="small nowrap">{fmtDateTime(m.sentAt ?? m.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- right column
function EditPanel({ a }: { a: ApplicationDetail }) {
  const toast = useToast();
  const invalidate = useInvalidate(a.id);
  const members = useMembers().data ?? [];
  const positions = usePositions().data ?? [];
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(`/applications/${a.id}`, body),
    onSuccess: () => {
      toast('Saved.');
      invalidate();
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  return (
    <Panel title="Assignment">
      <div className="stack">
        <SelectField
          label="Recruiter"
          value={a.ownerUserId ?? ''}
          disabled={patch.isPending}
          onChange={(e) => patch.mutate({ ownerUserId: e.target.value || null })}
          hint="Their phone is shown to the candidate as the contact."
        >
          <option value="">Not assigned</option>
          {members.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="Job" value={a.positionId ?? ''} disabled={patch.isPending} onChange={(e) => patch.mutate({ positionId: e.target.value || null })} hint="Score again after changing the job.">
          <option value="">No job matched</option>
          {positions.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
              {p.status !== 'open' ? ` (${p.status})` : ''}
            </option>
          ))}
        </SelectField>
        <label className="check">
          <input type="checkbox" checked={a.bringLaptop} disabled={patch.isPending} onChange={(e) => patch.mutate({ bringLaptop: e.target.checked })} />
          <span>
            Ask them to bring a laptop
            <span className="hint" style={{ display: 'block' }}>
              Shown in the invitation and confirmation emails.
            </span>
          </span>
        </label>
      </div>
    </Panel>
  );
}

function NotesPanel({ a }: { a: ApplicationDetail }) {
  const { can } = useAuth();
  const invalidate = useInvalidate(a.id);
  const [body, setBody] = useState('');
  const add = useMutation({
    mutationFn: () => api.post(`/applications/${a.id}/notes`, { body }),
    onSuccess: () => {
      setBody('');
      invalidate();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (body.trim()) add.mutate();
  };
  return (
    <Panel title="Notes">
      <div className="stack">
        {can('applications.write') && (
          <form onSubmit={submit} className="stack sm">
            <label className="sr-only" htmlFor="note">
              New note
            </label>
            <textarea
              id="note"
              className="textarea"
              rows={3}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Add a note for the team (e.g. called, will come Tuesday)"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(e);
              }}
            />
            <ErrorNote error={add.error} />
            <div>
              <Button type="submit" size="sm" variant="primary" loading={add.isPending} disabled={!body.trim()}>
                Add note
              </Button>
            </div>
          </form>
        )}
        {a.notes.length === 0 ? (
          <p className="muted small">No notes yet.</p>
        ) : (
          <ul className="list">
            {a.notes.map((n) => (
              <li key={n.id}>
                <div className="row" style={{ gap: 6 }}>
                  <b className="small">{n.author ?? 'Former team member'}</b>
                  <span className="muted xs" title={fmtDateTime(n.createdAt)}>
                    {fmtAgo(n.createdAt)}
                  </span>
                </div>
                <p className="note-body" style={{ marginTop: 2 }}>
                  {n.body}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

/** Files the browser can show: PDFs in its own viewer; Word, text and pictures through the server's preview. */
const canPreview = (filename: string) => /\.(pdf|docx|txt|png|jpe?g)$/i.test(filename);

function DocumentsPanel({ a }: { a: ApplicationDetail }) {
  const { can } = useAuth();
  const toast = useToast();
  const invalidate = useInvalidate(a.id);
  const [over, setOver] = useState(false);
  const [viewing, setViewing] = useState<ApplicationDetail['documents'][number] | null>(null);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return api.upload(`/applications/${a.id}/documents`, fd);
    },
    onSuccess: () => {
      toast('File uploaded. Use Score again to include it in the AI score.');
      invalidate();
    },
  });
  const pick = (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) {
      toast('The file is larger than 10 MB.', 'error');
      return;
    }
    upload.mutate(f);
  };
  return (
    <Panel title="CV and files">
      <div className="stack sm">
        {a.documents.length === 0 ? (
          <p className="muted small">No files.</p>
        ) : (
          <ul className="list">
            {a.documents.map((d) => (
              <li key={d.id} className="file-row">
                <FileText aria-hidden />
                <span className="grow">
                  {canPreview(d.filename) ? (
                    <button type="button" className="file-name ellipsis" title={`Preview ${d.filename}`} onClick={() => setViewing(d)}>
                      {d.filename}
                    </button>
                  ) : (
                    <span className="small strong ellipsis" style={{ display: 'block' }} title={d.filename}>
                      {d.filename}
                    </span>
                  )}
                  <span className="muted xs">
                    {fileSize(d.sizeBytes)} · {fmtShortDate(d.createdAt)}
                  </span>
                </span>
                {canPreview(d.filename) && (
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setViewing(d)} aria-label={`Preview ${d.filename}`}>
                    <Eye /> View
                  </button>
                )}
                <a className="btn btn-ghost btn-sm" href={`/v1/documents/${d.id}/download`} download={d.filename} aria-label={`Download ${d.filename}`} title="Download">
                  <Download />
                </a>
              </li>
            ))}
          </ul>
        )}
        <Modal
          open={!!viewing}
          onClose={() => setViewing(null)}
          title={viewing?.filename ?? ''}
          xl
          flush
          headActions={
            viewing && (
              <>
                <a className="btn btn-secondary btn-sm" href={`/v1/documents/${viewing.id}/preview`} target="_blank" rel="noopener">
                  <ExternalLink /> New tab
                </a>
                <a className="btn btn-secondary btn-sm" href={`/v1/documents/${viewing.id}/download`} download={viewing.filename}>
                  <Download /> Download
                </a>
              </>
            )
          }
        >
          {viewing && <iframe className="doc-frame" src={`/v1/documents/${viewing.id}/preview`} title={`Preview of ${viewing.filename}`} />}
        </Modal>
        {can('applications.write') && (
          <label
            className={cx('dropzone', over && 'over')}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              pick(e.dataTransfer.files);
            }}
          >
            <input type="file" accept=".pdf,.docx,.doc,.txt" onChange={(e) => pick(e.target.files)} disabled={upload.isPending} />
            {upload.isPending ? (
              'Uploading…'
            ) : (
              <>
                <Upload size={16} aria-hidden style={{ verticalAlign: '-3px', marginRight: 6 }} />
                Upload a CV (PDF, Word or text, up to 10 MB)
              </>
            )}
          </label>
        )}
        <ErrorNote error={upload.error} />
      </div>
    </Panel>
  );
}

function HistoryPanel({ a }: { a: ApplicationDetail }) {
  const nameOf = useNameOf();
  return (
    <Panel title="Stage history">
      {a.history.length === 0 ? (
        <p className="muted small">No stage changes yet.</p>
      ) : (
        <ol className="timeline">
          {[...a.history].reverse().map((h) => (
            <li key={h.id}>
              <div>
                <b>{STAGE_LABEL[h.toStage] ?? h.toStage}</b>
                {h.fromStage && <span className="muted"> from {STAGE_LABEL[h.fromStage] ?? h.fromStage}</span>}
              </div>
              <div className="when">
                {fmtDateTime(h.at)} · {h.actorUserId ? (nameOf(h.actorUserId) ?? 'a team member') : 'automatically'}
              </div>
              {h.reason && <div className="small" style={{ marginTop: 2 }}>{h.reason}</div>}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
