import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search, UserSquare2 } from 'lucide-react';
import { api, ApiError } from '../api/client.ts';
import { useMembers, usePositions } from '../api/hooks.ts';
import { CLOSED_STAGES, STAGES, type ApplicationListItem, type Page, type Stage } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Button, Empty, ErrorNote, Modal, PageHead, Pager, Panel, Score, SelectField, SkeletonRows, StageBadge, TextField } from '../components/ui.tsx';
import { fmtAgo, fmtPhone, fmtShortDate } from '../lib/format.ts';
import { SOURCE_LABEL, STAGE_LABEL } from '../lib/labels.ts';

const LIMIT = 50;
const OPEN_STAGES = STAGES.filter((s) => !CLOSED_STAGES.has(s));
const CLOSED = STAGES.filter((s) => CLOSED_STAGES.has(s));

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

  return (
    <div className="page">
      <PageHead
        title="Candidates"
        sub={me?.role === 'interviewer' ? 'The candidates you are booked to interview.' : 'Everyone who applied, newest first.'}
        actions={
          can('applications.write') && (
            <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
              Add candidate
            </Button>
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
            <table className="table cards">
              <thead>
                <tr>
                  <th>Candidate</th>
                  <th>Role</th>
                  <th>Stage</th>
                  <th>AI score</th>
                  <th>Recruiter</th>
                  <th>Received</th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.id} className="click" onClick={(e) => !(e.target as HTMLElement).closest('a') && nav(`/candidates/${a.id}`)}>
                    <td>
                      <Link className="name" to={`/candidates/${a.id}`}>
                        {a.candidate.name || 'No name'}
                      </Link>
                      <div className="sub ellipsis" style={{ maxWidth: 280 }}>
                        {[a.candidate.email, fmtPhone(a.candidate.phone), a.candidate.city].filter(Boolean).join(' · ')}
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
    </div>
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
