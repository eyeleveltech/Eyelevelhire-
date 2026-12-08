import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks, Plus, Search, UserSquare2, X } from 'lucide-react';
import { api, ApiError } from '../api/client.ts';
import { useMembers, usePositions } from '../api/hooks.ts';
import { CLOSED_STAGES, STAGES, type ApplicationListItem, type Page, type Stage } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Badge, Button, Confirm, Empty, ErrorNote, Modal, PageHead, Pager, Panel, Score, SelectField, SkeletonRows, StageBadge, TextArea, TextField, useToast } from '../components/ui.tsx';
import { RejectionChoice } from '../components/Rejection.tsx';
import { fmtAgo, fmtPhone, fmtShortDate } from '../lib/format.ts';
import { SOURCE_LABEL, STAGE_LABEL } from '../lib/labels.ts';

const LIMIT = 50;
const OPEN_STAGES = STAGES.filter((s) => !CLOSED_STAGES.has(s));
const CLOSED = STAGES.filter((s) => CLOSED_STAGES.has(s));
/** Open stages a candidate can be rejected from (after the interview it is "Not selected" instead). */
const canReject = (s: string) => !CLOSED_STAGES.has(s as Stage) && s !== 'interviewed';

export function CandidatesPage() {
  const { can, me } = useAuth();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const stage = params.get('stage') ?? '';
  const positionId = params.get('positionId') ?? '';
  const owner = params.get('owner') ?? '';
  const q = params.get('q') ?? '';
  const offset = Number(params.get('offset') ?? 0) || 0;
  const [search, setSearch] = useState(q);
  const [adding, setAdding] = useState(false);
  const positions = usePositions().data ?? [];
  const members = useMembers().data ?? [];

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('offset' in patch)) next.delete('offset');
    setParams(next, { replace: true });
  };

  // search as you type, after a short pause
  useEffect(() => {
    if (search === q) return;
    const t = window.setTimeout(() => set({ q: search.trim() }), 300);
    return () => window.clearTimeout(t);
  }, [search]);

  const stageParam = stage === 'open' ? OPEN_STAGES.join(',') : stage === 'closed' ? CLOSED.join(',') : stage;
  const list = useQuery({
    queryKey: ['applications', { stageParam, positionId, owner, q, offset }],
    queryFn: () => api.get<Page<ApplicationListItem>>('/applications', { stage: stageParam, positionId, owner, q, limit: LIMIT, offset }),
    placeholderData: keepPreviousData,
  });
  const items = list.data?.items ?? [];
  const filtered = !!(stage || positionId || owner || q);

  // selection for bulk actions: only rows on this page; cleared when the filters or the page change
  const bulk = can('applications.write');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [rejecting, setRejecting] = useState(false);
  useEffect(() => setPicked(new Set()), [stageParam, positionId, owner, q, offset]);
  const pickable = items.filter((a) => canReject(a.stage));
  const allPicked = pickable.length > 0 && pickable.every((a) => picked.has(a.id));
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(pickable.map((a) => a.id)));

  return (
    <div className="page">
      <PageHead
        title="Candidates"
        sub={
          me?.role === 'interviewer'
            ? 'The candidates you are booked to interview.'
            : me?.role === 'recruiter'
              ? 'Candidates assigned to you, newest first.'
              : 'Everyone who applied, newest first.'
        }
        actions={
          can('applications.write') && (
            <>
              <Link to={positionId ? `/review?positionId=${positionId}` : '/review'} className="btn btn-secondary">
                <ListChecks /> Quick review
              </Link>
              <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
                Add candidate
              </Button>
            </>
          )
        }
      />
      <Panel flush>
        <div className="filters" role="search">
          <label className="search">
            <Search aria-hidden />
            <span className="sr-only">Search candidates</span>
            <input className="input" type="search" placeholder="Name, email, phone or role" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label>
            <span className="sr-only">Stage</span>
            <select className="select" value={stage} onChange={(e) => set({ stage: e.target.value })}>
              <option value="">All stages</option>
              <option value="open">All open</option>
              <option value="closed">All closed</option>
              <optgroup label="Open">
                {OPEN_STAGES.map((s) => (
                  <option key={s} value={s}>
                    {STAGE_LABEL[s]}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Closed">
                {CLOSED.map((s) => (
                  <option key={s} value={s}>
                    {STAGE_LABEL[s]}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          {positions.length > 0 && (
            <label>
              <span className="sr-only">Job</span>
              <select className="select" value={positionId} onChange={(e) => set({ positionId: e.target.value })}>
                <option value="">All jobs</option>
                {positions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                    {p.status !== 'open' ? ` (${p.status})` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {me?.role !== 'interviewer' && (
            <label>
              <span className="sr-only">Recruiter</span>
              <select className="select" value={owner} onChange={(e) => set({ owner: e.target.value })}>
                <option value="">Any recruiter</option>
                <option value="me">Mine</option>
                <option value="none">Not assigned</option>
                {members
                  .filter((m) => m.userId !== me?.user.id)
                  .map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {filtered && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearch('');
                setParams(new URLSearchParams(), { replace: true });
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
        {list.error ? (
          <div className="panel-body">
            <ErrorNote error={list.error} />
          </div>
        ) : list.isLoading ? (
          <SkeletonRows rows={8} cols={6} />
        ) : items.length === 0 ? (
          filtered ? (
            <Empty icon={<Search />} title="No candidates match">
              Try another stage or job, or clear the filters.
            </Empty>
          ) : (
            <Empty
              icon={<UserSquare2 />}
              title="No candidates yet"
              action={
                can('applications.write') ? (
                  <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
                    Add the first one
                  </Button>
                ) : undefined
              }
            >
              Applications arrive here once Google is connected and the hiring inbox is read. You can also add someone by hand.
            </Empty>
          )
        ) : (
          <div className="table-wrap" aria-busy={list.isFetching}>
            {bulk && picked.size > 0 && (
              <div className="bulkbar" role="region" aria-label="Selected candidates">
                <b>{picked.size} selected</b>
                <Button variant="danger-solid" size="sm" onClick={() => setRejecting(true)}>
                  Reject {picked.size === 1 ? 'candidate' : `${picked.size} candidates`}
                </Button>
                <Button variant="ghost" size="sm" icon={<X />} onClick={() => setPicked(new Set())}>
                  Clear
                </Button>
              </div>
            )}
            <table className="table cards">
              <thead>
                <tr>
                  <th>
                    {bulk && pickable.length > 0 ? (
                      <label className="pick">
                        <input type="checkbox" checked={allPicked} onChange={toggleAll} aria-label="Select all on this page" />
                        Candidate
                      </label>
                    ) : (
                      'Candidate'
                    )}
                  </th>
                  <th>Role</th>
                  <th>Stage</th>
                  <th>AI score</th>
                  <th>Recruiter</th>
                  <th>Received</th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.id} className={picked.has(a.id) ? 'click picked' : 'click'} onClick={(e) => !(e.target as HTMLElement).closest('a, .pick-box') && nav(`/candidates/${a.id}`)}>
                    <td>
                      <div className={bulk ? 'pick' : undefined}>
                        {bulk && (
                          <span className="pick-box">
                            <input
                              type="checkbox"
                              checked={picked.has(a.id)}
                              disabled={!canReject(a.stage)}
                              title={canReject(a.stage) ? undefined : 'Already closed'}
                              onChange={() => toggle(a.id)}
                              aria-label={`Select ${a.candidate.name || 'candidate'}`}
                            />
                          </span>
                        )}
                        <div style={{ minWidth: 0 }}>
                          <Link className="name" to={`/candidates/${a.id}`}>
                            {a.candidate.name || 'No name'}
                          </Link>
                          {a.possibleDuplicate && (
                            <span className="cell-dup">
                              <Badge tone="warn" title="Another record looks like the same person. Open the candidate to check and merge.">
                                Possible duplicate
                              </Badge>
                            </span>
                          )}
                          <div className="sub ellipsis" style={{ maxWidth: 280 }}>
                            {[a.candidate.email, fmtPhone(a.candidate.phone), a.candidate.city].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="small">{a.positionTitle ?? (a.roleApplied || <span className="muted">Not given</span>)}</div>
                      {a.positionTitle && a.roleApplied && a.roleApplied !== a.positionTitle && <div className="sub ellipsis" style={{ maxWidth: 220 }}>Wrote: {a.roleApplied}</div>}
                    </td>
                    <td>
                      <StageBadge stage={a.stage as Stage} />
                      <div className="sub">{fmtAgo(a.stageChangedAt)}</div>
                    </td>
                    <td>
                      <Score score={a.ai?.score} recommendation={a.ai?.recommendation} />
                    </td>
                    <td className="small">{a.ownerName ?? <span className="muted">Not assigned</span>}</td>
                    <td className="nowrap">
                      <div className="small">{fmtShortDate(a.receivedAt)}</div>
                      <div className="sub">{SOURCE_LABEL[a.source] ?? a.source}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager offset={offset} limit={LIMIT} count={items.length} nextOffset={list.data?.nextOffset ?? null} onChange={(o) => set({ offset: o ? String(o) : '' })} />
      </Panel>
      <AddCandidate open={adding} onClose={() => setAdding(false)} />
      <BulkReject ids={[...picked]} open={rejecting} onClose={() => setRejecting(false)} onDone={() => setPicked(new Set())} />
    </div>
  );
}

function BulkReject({ ids, open, onClose, onDone }: { ids: string[]; open: boolean; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  const m = useMutation({
    mutationFn: () => api.post<{ moved: number; skipped: { id: string; reason: string }[] }>('/applications/bulk/stage', { ids, to: 'rejected', reason: reason.trim(), notify }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['applications'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      const n = r.moved;
      toast(r.skipped.length ? `${n} rejected. ${r.skipped.length} could not be changed (moved on since).` : `${n} ${n === 1 ? 'candidate' : 'candidates'} rejected.`, r.skipped.length && !n ? 'error' : 'ok');
      setReason('');
      onDone();
      onClose();
    },
  });
  const n = ids.length;
  return (
    <Confirm open={open} title={`Reject ${n} ${n === 1 ? 'candidate' : 'candidates'}?`} confirmLabel={`Reject ${n}`} danger busy={m.isPending} onConfirm={() => m.mutate()} onClose={onClose}>
      <div className="stack">
        <p>They move to Rejected. You can reopen anyone later from their page.</p>
        <RejectionChoice notify={notify} onChange={setNotify} many={n > 1} />
        {m.error && <ErrorNote error={m.error} />}
        <TextArea label="Reason" optional rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. No portfolio, not relevant experience" hint="Saved in each candidate's history." />
      </div>
    </Confirm>
  );
}

function AddCandidate({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const positions = (usePositions().data ?? []).filter((p) => p.status !== 'closed');
  const [f, setF] = useState({ name: '', email: '', phone: '', city: '', roleApplied: '', positionId: '' });
  const m = useMutation({
    mutationFn: () =>
      api.post<{ id: string }>('/applications', {
        name: f.name,
        email: f.email,
        phone: f.phone || undefined,
        city: f.city || undefined,
        roleApplied: f.roleApplied,
        positionId: f.positionId || null,
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['applications'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      setF({ name: '', email: '', phone: '', city: '', roleApplied: '', positionId: '' });
      onClose();
      nav(`/candidates/${r.id}`);
    },
  });
  const err = m.error instanceof ApiError ? m.error : null;
  const upd = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    m.mutate();
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add a candidate"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="add-cand" loading={m.isPending} disabled={f.name.trim().length < 2 || (!f.email.trim() && !f.phone.trim())}>
            Add candidate
          </Button>
        </>
      }
    >
      <form id="add-cand" onSubmit={submit} className="stack">
        <p className="muted small">For someone who applied by phone, walk-in or referral. They start as New and are scored by the AI if it is connected.</p>
        {err && !err.issues.length && <ErrorNote error={err} />}
        <TextField label="Full name" required autoFocus value={f.name} onChange={upd('name')} error={err?.field('name')} />
        <div className="form-grid">
          <TextField label="Email" type="email" value={f.email} onChange={upd('email')} error={err?.field('email')} hint="The email or the phone is needed." />
          <TextField label="Phone" type="tel" inputMode="tel" value={f.phone} onChange={upd('phone')} error={err?.field('phone')} placeholder="98400 12345" />
          <TextField label="City" optional value={f.city} onChange={upd('city')} />
          <SelectField label="Job" optional value={f.positionId} onChange={upd('positionId')}>
            <option value="">Match from the role text</option>
            {positions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </SelectField>
          <TextField className="full" label="Role they applied for" optional value={f.roleApplied} onChange={upd('roleApplied')} placeholder="e.g. Performance Marketing Intern" hint="As they said it. Used to pick the job and the recruiter when no job is chosen." />
        </div>
      </form>
    </Modal>
  );
}
