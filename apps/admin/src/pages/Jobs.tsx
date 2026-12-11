import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Briefcase, ExternalLink, Globe, Laptop, Mic, Pencil, Plus, Sparkles, X } from 'lucide-react';
import { api, ApiError } from '../api/client.ts';
import { useMembers, usePositions, useSettings } from '../api/hooks.ts';
import type { JobDraft, Position, PositionStatus } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Badge, Button, Empty, ErrorNote, Field, Modal, PageHead, Panel, SelectField, SkeletonRows, SwitchRow, TextArea, TextField, useToast } from '../components/ui.tsx';
import { fmtShortDate } from '../lib/format.ts';

const STATUS: Record<PositionStatus, { label: string; tone: string; hint: string }> = {
  open: { label: 'Open', tone: 'ok', hint: 'Shown to the AI as an open role; applications are matched to it.' },
  draft: { label: 'Draft', tone: 'neutral', hint: 'Being written. Not given to the AI yet.' },
  closed: { label: 'Closed', tone: 'closed', hint: 'No longer hiring. Kept for past applications.' },
};

type Form = Omit<Position, 'id' | 'createdAt' | 'updatedAt' | 'slug' | 'publishedAt'>;
type ListKey = 'responsibilities' | 'requirements' | 'qualities' | 'whatYouGet' | 'benefits';
const blank: Form = {
  title: '',
  description: '',
  mustHaves: '',
  matchKeywords: [],
  cutoffScore: null,
  bringLaptop: true,
  screeningEnabled: true,
  screeningQuestion: '',
  ownerUserId: null,
  status: 'open',
  onWebsite: false,
  department: '',
  employmentType: 'Full-time · On-site',
  location: 'Chennai, India',
  experience: '',
  summary: '',
  responsibilities: [],
  requirements: [],
  qualities: [],
  whatYouGet: [],
  benefits: [],
};

const editable = (p: Position): Form => {
  const { id: _i, createdAt: _c, updatedAt: _u, slug: _s, publishedAt: _p, ...rest } = p;
  // jobs made before the website fields existed start with the usual type and place
  return { ...rest, employmentType: rest.employmentType || blank.employmentType, location: rest.location || blank.location };
};

/** The job's page on the website, once it has an address. */
const careersUrl = (websiteUrl: string | undefined, slug: string | null) => (slug ? `${(websiteUrl || 'https://theeyelevelstudio.com').replace(/\/$/, '')}/careers/${slug}` : null);

export function JobsPage() {
  const { can } = useAuth();
  const q = usePositions();
  const members = useMembers().data ?? [];
  const [editing, setEditing] = useState<Position | 'new' | null>(null);
  const write = can('positions.write');
  const order: PositionStatus[] = ['open', 'draft', 'closed'];
  const jobs = [...(q.data ?? [])].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.title.localeCompare(b.title));
  const owner = (id: string | null) => (id ? (members.find((m) => m.userId === id)?.name ?? 'A team member') : null);
  const websiteUrl = useSettings().data?.company.websiteUrl;

  return (
    <div className="page">
      <PageHead
        title="Jobs"
        sub="The roles you are hiring for. Open jobs are given to the AI when it scores applications."
        actions={
          write && (
            <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
              New job
            </Button>
          )
        }
      />
      <Panel flush>
        {q.error ? (
          <div className="panel-body">
            <ErrorNote error={q.error} />
          </div>
        ) : q.isLoading ? (
          <SkeletonRows rows={5} cols={5} />
        ) : jobs.length === 0 ? (
          <Empty
            icon={<Briefcase />}
            title="No jobs yet"
            action={
              write ? (
                <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
                  Add the first job
                </Button>
              ) : undefined
            }
          >
            Add the roles you are hiring for so applications are matched and scored against them.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Status</th>
                  <th>Website</th>
                  <th>Recruiter</th>
                  <th>Screening</th>
                  <th>Cutoff</th>
                  <th className="actions">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <Link className="name" to={`/candidates?positionId=${p.id}`} title="See its candidates">
                        {p.title}
                      </Link>
                      <div className="sub">
                        {p.mustHaves ? `Must-have: ${p.mustHaves}` : 'No must-have'}
                        {p.bringLaptop && (
                          <>
                            {' · '}
                            <Laptop size={12} aria-hidden style={{ verticalAlign: '-1px' }} /> laptop
                          </>
                        )}
                      </div>
                    </td>
                    <td>
                      <Badge tone={STATUS[p.status].tone} title={STATUS[p.status].hint}>
                        {STATUS[p.status].label}
                      </Badge>
                    </td>
                    <td className="small">
                      {p.onWebsite && p.status === 'open' && p.slug ? (
                        <a href={careersUrl(websiteUrl, p.slug)!} target="_blank" rel="noopener" className="row" style={{ gap: 4, display: 'inline-flex', whiteSpace: 'nowrap' }}>
                          <Globe size={13} aria-hidden /> On the website <ExternalLink size={11} aria-hidden />
                        </a>
                      ) : p.onWebsite ? (
                        <span className="muted" title="Only open jobs are shown on the website.">
                          Hidden: not open
                        </span>
                      ) : (
                        <span className="muted">Not shown</span>
                      )}
                    </td>
                    <td className="small">{owner(p.ownerUserId) ?? <span className="muted">By routing rules</span>}</td>
                    <td className="small">
                      {p.screeningEnabled ? (
                        <span>
                          <Mic size={13} aria-hidden style={{ verticalAlign: '-2px' }} /> Tara
                        </span>
                      ) : (
                        <span className="muted">Off: straight to booking</span>
                      )}
                    </td>
                    <td className="small">{p.cutoffScore ?? <span className="muted">Default</span>}</td>
                    <td className="actions">
                      {write && (
                        <Button size="sm" variant="ghost" icon={<Pencil />} onClick={() => setEditing(p)}>
                          Edit
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {editing && <JobForm job={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function JobForm({ job, onClose }: { job: Position | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const members = useMembers().data ?? [];
  const settings = useSettings().data;
  const [f, setF] = useState<Form>(job ? editable(job) : blank);
  const [reading, setReading] = useState(false);
  const [filled, setFilled] = useState(0); // a new key re-reads the lists after the AI fills the form
  const [kw, setKw] = useState('');
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, title: f.title.trim() };
      return job ? api.patch<Position>(`/positions/${job.id}`, body) : api.post<Position>('/positions', body);
    },
    onSuccess: () => {
      toast(job ? 'Job saved.' : 'Job created.');
      void qc.invalidateQueries({ queryKey: ['positions'] });
      void qc.invalidateQueries({ queryKey: ['ai-prompt'] });
      onClose();
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  const addKw = () => {
    const v = kw.trim().replace(/,$/, '');
    if (v.length >= 2 && !f.matchKeywords.includes(v) && f.matchKeywords.length < 30) set('matchKeywords', [...f.matchKeywords, v]);
    setKw('');
  };
  const onKw = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addKw();
    } else if (e.key === 'Backspace' && !kw && f.matchKeywords.length) set('matchKeywords', f.matchKeywords.slice(0, -1));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (kw.trim()) addKw();
    save.mutate();
  };
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={job ? `Edit: ${job.title}` : 'New job'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="job-form" loading={save.isPending} disabled={f.title.trim().length < 2}>
            {job ? 'Save job' : 'Create job'}
          </Button>
        </>
      }
    >
      <form id="job-form" onSubmit={submit} className="stack">
        {err && <ErrorNote error={err.issues.length ? null : err} />}
        <div className="ai-fill">
          <div className="grow">
            <b>Have a job description?</b>
            <span className="muted small" style={{ display: 'block' }}>
              Paste it and the AI fills in everything below: the website post, what it scores applications on, and Tara's question. You check it before saving.
            </span>
          </div>
          <Button icon={<Sparkles />} onClick={() => setReading(true)}>
            Fill from job description
          </Button>
        </div>
        <div className="form-grid">
          <TextField label="Job title" required autoFocus value={f.title} onChange={(e) => set('title', e.target.value)} error={err?.field('title') ?? (err?.status === 409 ? err.message : undefined)} placeholder="e.g. Performance Marketing Executive" />
          <SelectField label="Status" value={f.status} onChange={(e) => set('status', e.target.value as PositionStatus)} hint={STATUS[f.status].hint}>
            <option value="open">Open</option>
            <option value="draft">Draft</option>
            <option value="closed">Closed</option>
          </SelectField>
          <TextArea
            className="full"
            label="Description"
            rows={6}
            value={f.description}
            onChange={(e) => set('description', e.target.value)}
            error={err?.field('description')}
            hint="What the role does and what good looks like. The AI reads this as the role brief."
          />
          <TextField className="full" label="Must-have" optional value={f.mustHaves} onChange={(e) => set('mustHaves', e.target.value)} error={err?.field('mustHaves')} placeholder="e.g. a portfolio link" hint="The AI flags applications that do not show it." />
          <Field className="full" label="Match words" hint="If the role a candidate wrote contains one of these, the application is matched to this job. Press Enter after each." error={err?.field('matchKeywords')}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {f.matchKeywords.map((k) => (
                <span key={k} className="tag">
                  {k}
                  <button type="button" aria-label={`Remove ${k}`} onClick={() => set('matchKeywords', f.matchKeywords.filter((x) => x !== k))}>
                    <X />
                  </button>
                </span>
              ))}
              <input className="input sm" style={{ width: 200 }} value={kw} onChange={(e) => setKw(e.target.value)} onKeyDown={onKw} onBlur={addKw} placeholder="e.g. meta ads" aria-label="Add a match word" />
            </div>
          </Field>
          <SelectField label="Recruiter" value={f.ownerUserId ?? ''} onChange={(e) => set('ownerUserId', e.target.value || null)} hint="Gets new applications for this job. Empty = routing rules decide." error={err?.field('ownerUserId')}>
            <option value="">Use the routing rules</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name}
              </option>
            ))}
          </SelectField>
          <TextField
            label="AI cutoff score"
            type="number"
            min={1}
            max={10}
            value={f.cutoffScore ?? ''}
            onChange={(e) => set('cutoffScore', e.target.value === '' ? null : Math.max(1, Math.min(10, Number(e.target.value))))}
            hint={`Score needed to "Proceed". Empty = company default${settings ? ` (${settings.ai.proceedAt})` : ''}.`}
            error={err?.field('cutoffScore')}
            placeholder="Default"
          />
        </div>
        <div className="panel" style={{ boxShadow: 'none' }}>
          <div className="section">
            <SwitchRow title="Ask them to bring a laptop" hint="Added to the invitation and confirmation emails." checked={f.bringLaptop} onChange={(v) => set('bringLaptop', v)} />
          </div>
          <div className="section">
            <SwitchRow
              title="Voice screening with Tara"
              hint="On: shortlisted candidates get the Tara link first. Off: they are invited to book an interview straight away."
              checked={f.screeningEnabled}
              onChange={(v) => set('screeningEnabled', v)}
            />
            {f.screeningEnabled && (
              <div style={{ marginTop: 12 }}>
                <TextField
                  label="Question Tara asks for this job"
                  optional
                  value={f.screeningQuestion}
                  onChange={(e) => set('screeningQuestion', e.target.value)}
                  maxLength={400}
                  placeholder={settings?.screening.defaultQuestion || 'Uses the default question'}
                  hint="Empty = the default question from Settings › Tara screening."
                  error={err?.field('screeningQuestion')}
                />
              </div>
            )}
          </div>
        </div>
        <WebsiteSection key={filled} f={f} set={set} job={job} websiteUrl={settings?.company.websiteUrl} errorOf={(k) => err?.field(k)} />
        {job && <p className="muted xs">Created {fmtShortDate(job.createdAt)} · last changed {fmtShortDate(job.updatedAt)}</p>}
      </form>
      {reading && (
        <DraftFromText
          onClose={() => setReading(false)}
          onDraft={(d) => {
            // a title already typed is kept; everything else comes from the description
            setF((x) => ({ ...x, ...d, title: x.title.trim() || d.title }));
            setFilled((n) => n + 1);
            setReading(false);
            toast('Filled in from the description. Check the fields, then save.');
          }}
        />
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- the website's careers page
const LISTS: { key: ListKey; label: string; hint: string }[] = [
  { key: 'responsibilities', label: 'What you will do', hint: 'Responsibilities, one per line.' },
  { key: 'requirements', label: 'What we are looking for', hint: 'Requirements, one per line. The AI scores applications against these too.' },
  { key: 'qualities', label: 'Qualities', hint: 'One per line.' },
  { key: 'whatYouGet', label: 'What you get', hint: 'Learning, mentorship, growth. One per line; empty = not shown.' },
  { key: 'benefits', label: 'Benefits', hint: 'One per line.' },
];
const lines = (t: string) => t.split('\n').map((x) => x.trim().replace(/^[-•*]\s*/, '')).filter(Boolean);

function WebsiteSection({
  f,
  set,
  job,
  websiteUrl,
  errorOf,
}: {
  f: Form;
  set: <K extends keyof Form>(k: K, v: Form[K]) => void;
  job: Position | null;
  websiteUrl: string | undefined;
  errorOf: (k: string) => string | undefined;
}) {
  // the lists are edited as text, one item per line, and turned into lists as they are typed
  const [text, setText] = useState<Record<ListKey, string>>(() => Object.fromEntries(LISTS.map((l) => [l.key, f[l.key].join('\n')])) as Record<ListKey, string>);
  const url = careersUrl(websiteUrl, job?.slug ?? null);
  return (
    <div className="panel" style={{ boxShadow: 'none' }}>
      <div className="section">
        <SwitchRow
          title="Show on the website"
          hint={
            f.onWebsite
              ? f.status === 'open'
                ? 'Listed on the careers page while the job is open. Close it or switch this off to take it down.'
                : 'Will be listed once the job is open.'
              : 'Off: the job is not on the careers page.'
          }
          checked={f.onWebsite}
          onChange={(v) => set('onWebsite', v)}
        />
        {url && (
          <p className="small" style={{ marginTop: 8 }}>
            <a href={url} target="_blank" rel="noopener">
              {url} <ExternalLink size={11} aria-hidden />
            </a>
          </p>
        )}
      </div>
      <div className="section">
        <p className="muted small" style={{ margin: '0 0 12px' }}>
          The job post for the careers page. The AI also scores applications against the requirements.
        </p>
        <div className="form-grid">
          <TextField label="Department" value={f.department} onChange={(e) => set('department', e.target.value)} placeholder="e.g. Creative Design" error={errorOf('department')} />
          <TextField
            label="Type"
            value={f.employmentType}
            onChange={(e) => set('employmentType', e.target.value)}
            placeholder="e.g. Full-time · Internship · On-site"
            error={errorOf('employmentType')}
          />
          <TextField label="Location" value={f.location} onChange={(e) => set('location', e.target.value)} placeholder="e.g. Chennai, India" error={errorOf('location')} />
          <TextField label="Experience" optional value={f.experience} onChange={(e) => set('experience', e.target.value)} placeholder="e.g. 0–1 years" error={errorOf('experience')} />
          <TextArea
            className="full"
            label="Short description"
            rows={2}
            maxLength={400}
            value={f.summary}
            onChange={(e) => set('summary', e.target.value)}
            hint="One sentence on the list of openings."
            error={errorOf('summary')}
          />
          {LISTS.map((l) => (
            <TextArea
              key={l.key}
              className="full"
              label={l.label}
              optional={l.key !== 'responsibilities' && l.key !== 'requirements'}
              rows={Math.min(8, Math.max(3, f[l.key].length + 1))}
              value={text[l.key]}
              onChange={(e) => {
                setText((t) => ({ ...t, [l.key]: e.target.value }));
                set(l.key, lines(e.target.value));
              }}
              hint={l.hint}
              error={errorOf(l.key)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function DraftFromText({ onClose, onDraft }: { onClose: () => void; onDraft: (d: JobDraft) => void }) {
  const [text, setText] = useState('');
  const read = useMutation({
    mutationFn: () => api.post<JobDraft>('/positions/ai-draft', { text }),
    onSuccess: onDraft,
  });
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title="Fill from a job description"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon={<Sparkles />} loading={read.isPending} disabled={text.trim().length < 40} onClick={() => read.mutate()}>
            Read with AI
          </Button>
        </>
      }
    >
      <div className="stack">
        <TextArea
          label="Job description"
          rows={14}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={20000}
          placeholder="Paste the job description: from a document, an old post, or a few lines about the role."
          hint="The AI uses only what this says. Nothing is saved until you save the job."
        />
        {read.error && <ErrorNote error={read.error} />}
      </div>
    </Modal>
  );
}
