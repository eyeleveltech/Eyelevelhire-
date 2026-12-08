// Quick review: the "Needs review" candidates one after another, best AI match first. The CV on the left, the AI's
// reasons on the right, and one press to shortlist or reject; the next candidate opens straight away.
// Keys: S shortlist, R reject, N or → skip, P or ← back.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, ChevronRight, ExternalLink, FileText, PartyPopper, X } from 'lucide-react';
import { api } from '../api/client.ts';
import { usePositions } from '../api/hooks.ts';
import type { ApplicationDetail, ApplicationListItem, Page } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Alert, Button, Empty, ErrorNote, Skeleton, SkeletonBlock, usePageTitle, useToast } from '../components/ui.tsx';
import { fmtAgo, fmtPhone } from '../lib/format.ts';
import { SOURCE_LABEL } from '../lib/labels.ts';
import { EvalView, KeyValues, PROFILE_ORDER } from './CandidateDetail.tsx';

const REC_ORDER: Record<string, number> = { proceed: 0, hold: 1, reject: 2 };
const previewable = (f: string) => /\.(pdf|docx|txt|png|jpe?g)$/i.test(f);
const SHORT_PROFILE = ['totalExperienceYears', 'currentDesignation', 'currentCompany', 'highestEducation', 'keySkills', 'noticePeriod', 'expectedCtc', 'portfolioLinks'];

/** Best match first: Proceed, then Hold, then Reject (higher score first), then whoever has waited longest. */
function byMatch(a: ApplicationListItem, b: ApplicationListItem) {
  const ra = REC_ORDER[a.ai?.recommendation ?? ''] ?? 3;
  const rb = REC_ORDER[b.ai?.recommendation ?? ''] ?? 3;
  if (ra !== rb) return ra - rb;
  const sa = a.ai?.score ?? -1;
  const sb = b.ai?.score ?? -1;
  if (sa !== sb) return sb - sa;
  return a.receivedAt.localeCompare(b.receivedAt);
}

export function ReviewPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const positionId = params.get('positionId') ?? '';
  const positions = usePositions().data ?? [];
  usePageTitle('Quick review', 'Shortlist or reject, and the next candidate opens.');

  const list = useQuery({
    queryKey: ['applications', { review: true, positionId }],
    queryFn: () => api.get<Page<ApplicationListItem>>('/applications', { stage: 'ai_scored', positionId, limit: 200 }),
  });
  // the order is fixed when the list loads, so a decision does not reshuffle what is coming next
  const [queue, setQueue] = useState<ApplicationListItem[] | null>(null);
  const [at, setAt] = useState(0);
  const [done, setDone] = useState({ shortlisted: 0, rejected: 0 });
  useEffect(() => {
    if (list.data && queue === null) setQueue([...list.data.items].sort(byMatch));
  }, [list.data, queue]);
  useEffect(() => {
    setQueue(null);
    setAt(0);
  }, [positionId]);

  const current = queue?.[at] ?? null;
  const detail = useQuery({
    queryKey: ['application', current?.id],
    queryFn: () => api.get<ApplicationDetail>(`/applications/${current!.id}`),
    enabled: !!current,
  });
  // the next one loads in the background, so it opens at once
  const next = queue?.[at + 1];
  useEffect(() => {
    if (next) void qc.prefetchQuery({ queryKey: ['application', next.id], queryFn: () => api.get<ApplicationDetail>(`/applications/${next.id}`) });
  }, [next?.id]);

  const decide = useMutation({
    mutationFn: (to: 'shortlisted' | 'rejected') => api.post<{ to: string }>(`/applications/${current!.id}/stage`, { to, reason: 'Quick review' }),
    onSuccess: (_r, to) => {
      const name = current?.candidate.name || 'Candidate';
      toast(to === 'shortlisted' ? `${name} shortlisted.` : `${name} rejected.`);
      setDone((d) => ({ ...d, [to]: d[to] + 1 }));
      setQueue((q) => (q ? q.filter((x) => x.id !== current!.id) : q));
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['applications'], predicate: (q) => !(q.queryKey[1] as { review?: boolean })?.review });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });

  const total = queue?.length ?? 0;
  const write = can('applications.write');
  const busy = decide.isPending;
  const skip = () => setAt((i) => Math.min(i + 1, Math.max(total - 1, 0)));
  const back = () => setAt((i) => Math.max(i - 1, 0));
  useEffect(() => {
    if (at > 0 && at >= total) setAt(Math.max(total - 1, 0));
  }, [total, at]);

  // keyboard: only when not typing somewhere
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || document.querySelector('dialog[open]')) return;
      if (!current || busy) return;
      const k = e.key.toLowerCase();
      if (k === 's' && write) decide.mutate('shortlisted');
      else if (k === 'r' && write) decide.mutate('rejected');
      else if (k === 'n' || k === 'arrowright') skip();
      else if (k === 'p' || k === 'arrowleft') back();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current?.id, busy, write, total]);

  const jobFilter = (
    <label>
      <span className="sr-only">Job</span>
      <select className="select" value={positionId} onChange={(e) => setParams(e.target.value ? { positionId: e.target.value } : {}, { replace: true })}>
        <option value="">All jobs</option>
        {positions.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
      </select>
    </label>
  );

  if (list.error) return <ErrorNote error={list.error} title="Could not load the candidates" />;
  if (!queue)
    return (
      <div className="page">
        <SkeletonBlock lines={8} />
      </div>
    );
  if (!current)
    return (
      <div className="page">
        <div className="review-top">{jobFilter}</div>
        <Empty icon={<PartyPopper />} title={done.shortlisted + done.rejected ? 'All reviewed' : 'Nothing waiting for review'}>
          {done.shortlisted + done.rejected
            ? `You shortlisted ${done.shortlisted} and rejected ${done.rejected}. New applications appear here when the AI has scored them.`
            : 'New applications appear here when the AI has scored them.'}
          <div style={{ marginTop: 12 }}>
            <Link to="/candidates" className="btn btn-secondary">
              Go to Candidates
            </Link>
          </div>
        </Empty>
      </div>
    );

  const a = detail.data?.id === current.id ? detail.data : null;
  const cv = a?.documents.find((d) => previewable(d.filename)) ?? null;
  const latest = a?.evaluations[0];

  return (
    <div className="page review">
      <div className="review-top">
        {jobFilter}
        <span className="muted small">
          <b className="strong">{at + 1}</b> of {total} waiting
          {done.shortlisted + done.rejected > 0 && ` · ${done.shortlisted} shortlisted, ${done.rejected} rejected`}
        </span>
        <span className="review-keys muted xs" aria-hidden>
          <kbd>S</kbd> shortlist <kbd>R</kbd> reject <kbd>←</kbd>
          <kbd>→</kbd> back / skip
        </span>
      </div>

      <div className="review-grid">
        <section className="review-cv panel" aria-label="CV">
          {!a ? (
            <div className="panel-body">
              <SkeletonBlock lines={10} />
            </div>
          ) : cv ? (
            <>
              <div className="review-cv-head">
                <FileText aria-hidden />
                <span className="ellipsis grow small strong" title={cv.filename}>
                  {cv.filename}
                </span>
                <a className="btn btn-ghost btn-sm" href={`/v1/documents/${cv.id}/preview`} target="_blank" rel="noopener">
                  <ExternalLink /> Open
                </a>
              </div>
              <iframe key={cv.id} className="review-frame" src={`/v1/documents/${cv.id}/preview`} title={`CV of ${a.candidate.name}`} />
            </>
          ) : (
            <div className="panel-body stack">
              <Alert tone="info">{a.documents.length ? 'The CV file cannot be shown here: download it from the candidate page.' : 'No CV file with this application.'}</Alert>
              <h3 className="small strong">From the application</h3>
              <KeyValues obj={a.profile ?? {}} order={PROFILE_ORDER} />
            </div>
          )}
        </section>

        <section className="review-side" aria-label="Candidate and AI review">
          <div className="panel panel-body stack">
            <div>
              <div className="row between" style={{ alignItems: 'flex-start', gap: 8 }}>
                <h2 className="review-name">{current.candidate.name || 'No name given'}</h2>
                <Link to={`/candidates/${current.id}`} className="btn btn-ghost btn-sm" title="Open the full candidate page">
                  Full page <ExternalLink />
                </Link>
              </div>
              <p className="small">
                <b>{current.positionTitle ?? (current.roleApplied || 'Role not given')}</b>
                <span className="muted">
                  {' '}
                  · {fmtAgo(current.receivedAt)} · {SOURCE_LABEL[current.source] ?? current.source}
                </span>
              </p>
              <p className="muted xs" style={{ marginTop: 2 }}>
                {[current.candidate.city, current.candidate.phone && fmtPhone(current.candidate.phone), current.candidate.email].filter(Boolean).join(' · ')}
              </p>
              {cv && (
                <a className="btn btn-secondary btn-sm review-cv-mobile" href={`/v1/documents/${cv.id}/preview`} target="_blank" rel="noopener">
                  <FileText /> View CV
                </a>
              )}
            </div>
            <ErrorNote error={detail.error} />
            {!a ? (
              <>
                <Skeleton h={64} />
                <SkeletonBlock lines={5} />
              </>
            ) : latest ? (
              <EvalView e={latest} />
            ) : (
              <Alert tone="warn">Not scored by the AI. Open the full page to score it again.</Alert>
            )}
            {a && cv && (
              <details className="disclosure">
                <summary>
                  <ChevronRight aria-hidden /> From the application
                </summary>
                <div style={{ marginTop: 8 }}>
                  <KeyValues obj={a.profile ?? {}} order={SHORT_PROFILE} />
                </div>
              </details>
            )}
            {a && a.otherApplications.length > 0 && (
              <Alert tone="info">Applied {a.otherApplications.length} other time{a.otherApplications.length === 1 ? '' : 's'}: see the full page.</Alert>
            )}
            {a && a.duplicates.length > 0 && <Alert tone="warn">Possibly the same person as another candidate record: see the full page to check and merge.</Alert>}
          </div>
        </section>
      </div>

      <div className="review-bar" role="group" aria-label="Decision">
        <Button icon={<ArrowLeft />} onClick={back} disabled={at === 0 || busy} aria-label="Previous candidate" className="review-nav" />
        {write ? (
          <>
            <Button variant="danger" size="lg" icon={<X />} loading={busy && decide.variables === 'rejected'} disabled={busy} onClick={() => decide.mutate('rejected')}>
              Reject
            </Button>
            <Button variant="primary" size="lg" icon={<Check />} loading={busy && decide.variables === 'shortlisted'} disabled={busy} onClick={() => decide.mutate('shortlisted')}>
              Shortlist
            </Button>
          </>
        ) : (
          <span className="muted small">You can look, but not decide.</span>
        )}
        <Button icon={<ArrowRight />} onClick={skip} disabled={at >= total - 1 || busy} aria-label="Skip to the next candidate" className="review-nav" />
      </div>
    </div>
  );
}
