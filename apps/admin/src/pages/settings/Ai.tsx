import { useEffect, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, FlaskConical, History, RotateCcw, Search } from 'lucide-react';
import { api } from '../../api/client.ts';
import type { AiTestResult, AiUsage, ApplicationListItem, Page, PromptInfo } from '../../api/types.ts';
import { useAuth } from '../../auth.tsx';
import {
  Alert,
  Badge,
  Button,
  Confirm,
  ErrorNote,
  Field,
  Panel,
  SkeletonBlock,
  SwitchRow,
  TextField,
  cx,
  useToast,
} from '../../components/ui.tsx';
import { fmtDateTime, fmtShortDate, num, usd, usdExact } from '../../lib/format.ts';
import { REC_LABEL } from '../../lib/labels.ts';
import { SaveBar, SectionHead, useSectionForm } from './SettingsLayout.tsx';

const MODELS = [
  { id: 'claude-haiku-4-5', note: 'fastest and cheapest; good for most applications' },
  { id: 'claude-sonnet-5-5', note: 'more careful reading, costs more' },
  { id: 'claude-opus-5-5', note: 'most capable, costs the most' },
];

type Tab = 'scoring' | 'instructions' | 'try' | 'usage';
const TABS: { id: Tab; label: string }[] = [
  { id: 'scoring', label: 'Scoring' },
  { id: 'instructions', label: 'Instructions' },
  { id: 'try', label: 'Try it' },
  { id: 'usage', label: 'Usage' },
];

export function AiSettingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get('tab'))?.id ?? 'scoring') as Tab;
  // the instructions being edited, shared with "Try it" so unsaved text can be tried
  const [draftPrompt, setDraftPrompt] = useState<string | null>(null);
  return (
    <>
      <SectionHead title="AI scoring" sub="How Claude reads and scores each application, and what it costs." />
      <div className="subnav" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setParams(t.id === 'scoring' ? {} : { tab: t.id }, { replace: true })}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'scoring' && <ScoringTab />}
      {tab === 'instructions' && <InstructionsTab draft={draftPrompt} setDraft={setDraftPrompt} />}
      {tab === 'try' && <TryTab draft={draftPrompt} />}
      {tab === 'usage' && <UsageTab />}
    </>
  );
}

function ScoringTab() {
  const form = useSectionForm('ai');
  const d = form.draft;
  const ro = !form.canWrite;
  const listId = useId();
  if (!d)
    return (
      <Panel>
        <ErrorNote error={form.loadError} />
        <SkeletonBlock lines={6} />
      </Panel>
    );
  return (
    <div className="stack">
      <Panel title="Model and cutoffs">
        <div className="form-grid">
          <Field label="Model" htmlFor="ai-model" error={form.field('model')} hint={MODELS.find((m) => m.id === d.model)?.note ?? 'Any Claude model id.'}>
            <input id="ai-model" className="input" list={listId} value={d.model} disabled={ro} onChange={(e) => form.set('model', e.target.value.trim())} />
            <datalist id={listId}>
              {MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.note}
                </option>
              ))}
            </datalist>
          </Field>
          <TextField
            label="Monthly budget"
            type="number"
            min={0}
            step={1}
            affix="USD"
            value={d.monthlyBudgetUsd}
            disabled={ro}
            onChange={(e) => form.set('monthlyBudgetUsd', Number(e.target.value))}
            error={form.field('monthlyBudgetUsd')}
            hint="0 = no cap. When the month's spend reaches it, new applications wait unscored until next month."
          />
          <TextField
            label="Proceed at"
            type="number"
            min={1}
            max={10}
            affix="/ 10 or higher"
            value={d.proceedAt}
            disabled={ro}
            onChange={(e) => form.set('proceedAt', Number(e.target.value))}
            error={form.field('proceedAt')}
            hint="Scores at or above this are marked Proceed. A job can set its own."
          />
          <TextField
            label="Hold at"
            type="number"
            min={1}
            max={10}
            affix="/ 10 or higher"
            value={d.holdAt}
            disabled={ro}
            onChange={(e) => form.set('holdAt', Number(e.target.value))}
            error={form.field('holdAt') ?? (d.holdAt > d.proceedAt ? 'Must not be above the Proceed cutoff.' : undefined)}
            hint="Between Hold and Proceed is Hold; below Hold is Reject."
          />
        </div>
        <div className="row" style={{ marginTop: 14, gap: 6 }} aria-label="How scores map">
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => {
            const rec = n >= d.proceedAt ? 'proceed' : n >= d.holdAt ? 'hold' : 'reject';
            return (
              <span key={n} className={cx('score', rec)} title={REC_LABEL[rec]}>
                <span className="n">{n}</span>
              </span>
            );
          })}
          <span className="muted small">= Reject · Hold · Proceed</span>
        </div>
      </Panel>
      <Panel flush>
        <div className="section">
          <SwitchRow
            title="Score new applications automatically"
            hint="Off: applications arrive as New and wait until someone presses Score again on each."
            checked={d.autoScore}
            onChange={(v) => form.set('autoScore', v)}
            disabled={ro}
          />
        </div>
      </Panel>
      <SaveBar form={form} />
    </div>
  );
}

function InstructionsTab({ draft, setDraft }: { draft: string | null; setDraft: (v: string | null) => void }) {
  const { can } = useAuth();
  const ro = !can('settings.write');
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['ai-prompt'], queryFn: () => api.get<PromptInfo>('/ai/prompt') });
  const [confirmReset, setConfirmReset] = useState(false);
  const p = q.data;
  useEffect(() => {
    if (p && draft === null) setDraft(p.active.systemPrompt);
  }, [p, draft, setDraft]);
  const save = useMutation({
    mutationFn: (systemPrompt: string) => api.post<{ version: number }>('/ai/prompt', { systemPrompt }),
    onSuccess: (r, text) => {
      toast(`Saved as version ${r.version}. New applications are scored with it.`);
      setDraft(text);
      setConfirmReset(false);
      void qc.invalidateQueries({ queryKey: ['ai-prompt'] });
    },
  });
  const activate = useMutation({
    mutationFn: (id: string) => api.post(`/ai/prompt/${id}/activate`),
    onSuccess: () => {
      toast('That version is now in use.');
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ['ai-prompt'] });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  if (!p || draft === null)
    return (
      <Panel>
        <ErrorNote error={q.error} />
        <SkeletonBlock lines={10} />
      </Panel>
    );
  const dirty = draft !== p.active.systemPrompt;
  const tooShort = draft.trim().length < 50;
  return (
    <div className="stack">
      <Panel
        title={p.isDefault ? 'Instructions (built-in default)' : `Instructions (version ${p.active.version}, in use)`}
        desc="What Claude is told before it reads each application."
        actions={
          !ro && (
            <Button size="sm" variant="ghost" icon={<RotateCcw />} disabled={p.isDefault && !dirty} onClick={() => setConfirmReset(true)}>
              Reset to default
            </Button>
          )
        }
      >
        <div className="stack">
          <label className="sr-only" htmlFor="prompt">
            Instructions
          </label>
          <textarea id="prompt" className="textarea mono" rows={22} value={draft} readOnly={ro} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
          <div className="ref">
            <b className="small">Placeholders</b>
            <dl>
              <dt>
                <code>{'{{company_name}}'}</code>
              </dt>
              <dd>Your company name from Settings › Company.</dd>
              <dt>
                <code>{'{{open_roles}}'}</code>
              </dt>
              <dd>The list of open jobs with their must-haves and descriptions (below). If you leave it out, the list is added at the end.</dd>
            </dl>
          </div>
          <details className="disclosure">
            <summary>
              <ChevronRight aria-hidden /> What {'{{open_roles}}'} becomes right now
            </summary>
            <div className="code-block" style={{ marginTop: 8 }}>
              {p.openRoles}
            </div>
            <p className="hint" style={{ marginTop: 6 }}>
              Edit the jobs in <Link to="/jobs">Jobs</Link>. Only open jobs are listed.
            </p>
          </details>
          {!ro && (
            <>
              <ErrorNote error={save.error} />
              <div className="form-actions">
                {tooShort && <span className="err-text">The instructions need at least 50 characters.</span>}
                {dirty && (
                  <Button variant="ghost" onClick={() => setDraft(p.active.systemPrompt)}>
                    Discard changes
                  </Button>
                )}
                <Link to="?tab=try" className="btn btn-secondary">
                  <FlaskConical /> Try before saving
                </Link>
                <Button variant="primary" disabled={!dirty || tooShort} loading={save.isPending} onClick={() => save.mutate(draft)}>
                  Save as new version
                </Button>
              </div>
            </>
          )}
        </div>
      </Panel>
      <Panel title="Versions" desc="Every saved version is kept. Switch back to an earlier one at any time." flush>
        {p.versions.length === 0 ? (
          <p className="muted small" style={{ padding: '14px 18px' }}>
            No saved versions. The built-in default is in use.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="table compact">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Saved</th>
                  <th>By</th>
                  <th className="actions">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {p.versions.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <b>Version {v.version}</b> {v.active && <Badge tone="ok">In use</Badge>}
                    </td>
                    <td className="small">{fmtDateTime(v.createdAt)}</td>
                    <td className="small">{v.createdBy ?? '–'}</td>
                    <td className="actions">
                      <span className="btn-group" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" variant="ghost" icon={<History />} onClick={() => setDraft(v.systemPrompt)}>
                          Load into editor
                        </Button>
                        {!ro && !v.active && (
                          <Button size="sm" loading={activate.isPending && activate.variables === v.id} onClick={() => activate.mutate(v.id)}>
                            Use this version
                          </Button>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <Confirm
        open={confirmReset}
        title="Reset to the built-in instructions?"
        confirmLabel="Save default as new version"
        busy={save.isPending}
        onClose={() => setConfirmReset(false)}
        onConfirm={() => save.mutate(p.defaultPrompt)}
      >
        <p>The built-in text is saved as a new version and used from now on. Your current version stays in the list, so you can switch back.</p>
      </Confirm>
    </div>
  );
}

function TryTab({ draft }: { draft: string | null }) {
  const { can } = useAuth();
  const [mode, setMode] = useState<'app' | 'text'>('app');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<ApplicationListItem | null>(null);
  const [text, setText] = useState('');
  const prompt = useQuery({ queryKey: ['ai-prompt'], queryFn: () => api.get<PromptInfo>('/ai/prompt') });
  const unsaved = draft !== null && prompt.data && draft !== prompt.data.active.systemPrompt;
  const [useDraft, setUseDraft] = useState(true);
  const apps = useQuery({
    queryKey: ['applications', 'picker', search],
    queryFn: () => api.get<Page<ApplicationListItem>>('/applications', { q: search, limit: 8 }),
    enabled: mode === 'app',
  });
  const run = useMutation({
    mutationFn: () =>
      api.post<AiTestResult>('/ai/test', {
        applicationId: mode === 'app' ? picked?.id : undefined,
        text: mode === 'text' ? text : undefined,
        systemPrompt: unsaved && useDraft ? draft : undefined,
      }),
  });
  if (!can('settings.write')) return <Alert tone="info">Only owners and admins can try the AI here.</Alert>;
  const r = run.data;
  return (
    <div className="two-col" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)' }}>
      <Panel title="Try the instructions" desc="Scores one application without saving anything. It costs the same as a real score.">
        <div className="stack">
          <div className="subnav" role="tablist" style={{ marginBottom: 0 }}>
            <button role="tab" aria-selected={mode === 'app'} onClick={() => setMode('app')}>
              A candidate
            </button>
            <button role="tab" aria-selected={mode === 'text'} onClick={() => setMode('text')}>
              Pasted text
            </button>
          </div>
          {mode === 'app' ? (
            <div className="stack sm">
              <label className="search" style={{ maxWidth: 'none' }}>
                <Search aria-hidden />
                <span className="sr-only">Find a candidate</span>
                <input className="input" type="search" placeholder="Find a candidate by name, email or role" value={search} onChange={(e) => setSearch(e.target.value)} />
              </label>
              <div className="list" role="listbox" aria-label="Candidates" style={{ border: '1px solid var(--line)', borderRadius: 8, maxHeight: 280, overflowY: 'auto' }}>
                {apps.isLoading && (
                  <div style={{ padding: 12 }}>
                    <SkeletonBlock lines={3} />
                  </div>
                )}
                {apps.data?.items.length === 0 && <p className="muted small" style={{ padding: 12 }}>No candidates found.</p>}
                {apps.data?.items.map((a) => (
                  <button
                    key={a.id}
                    role="option"
                    aria-selected={picked?.id === a.id}
                    className="row between"
                    style={{
                      width: '100%',
                      border: 0,
                      borderTop: '1px solid var(--line)',
                      padding: '9px 12px',
                      textAlign: 'left',
                      cursor: 'pointer',
                      background: picked?.id === a.id ? 'var(--lime-2)' : 'var(--card)',
                    }}
                    onClick={() => setPicked(a)}
                  >
                    <span>
                      <b className="small">{a.candidate.name}</b>
                      <span className="muted xs" style={{ display: 'block' }}>
                        {a.positionTitle ?? a.roleApplied} · {fmtShortDate(a.receivedAt)}
                      </span>
                    </span>
                    {a.ai && <span className="muted xs">now {a.ai.score ?? '–'}/10</span>}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <textarea className="textarea" rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste an application email or CV text here" aria-label="Application text" />
          )}
          {unsaved && (
            <label className="check">
              <input type="checkbox" checked={useDraft} onChange={(e) => setUseDraft(e.target.checked)} />
              <span>
                Use my unsaved instructions
                <span className="hint" style={{ display: 'block' }}>
                  From the Instructions tab. Untick to try the version in use.
                </span>
              </span>
            </label>
          )}
          <div>
            <Button variant="primary" icon={<FlaskConical />} loading={run.isPending} disabled={mode === 'app' ? !picked : !text.trim()} onClick={() => run.mutate()}>
              Score it
            </Button>
          </div>
        </div>
      </Panel>
      <Panel title="Result">
        {run.isPending ? (
          <SkeletonBlock lines={6} />
        ) : run.error ? (
          <ErrorNote error={run.error} />
        ) : !r ? (
          <p className="muted small">Pick a candidate or paste text, then press Score it.</p>
        ) : !r.ok ? (
          <Alert tone="error" title="The AI could not score it">
            {r.message}
          </Alert>
        ) : (
          <div className="stack">
            <div className="eval-top">
              <div className={cx('big-score', r.recommendation ?? 'none')}>
                <span>
                  {r.score ?? '–'}
                  <small>/10</small>
                </span>
              </div>
              <div className="grow">
                <div className="row" style={{ gap: 8 }}>
                  {r.recommendation && <Badge tone={r.recommendation === 'proceed' ? 'ok' : r.recommendation === 'hold' ? 'warn' : 'danger'}>{REC_LABEL[r.recommendation]}</Badge>}
                  {r.mustHavesMet === false && <Badge tone="danger">Must-have missing</Badge>}
                  <span className="muted xs">Cost {usdExact(r.costUsd)}</span>
                </div>
                <p style={{ marginTop: 8 }}>{r.why}</p>
              </div>
            </div>
            <div className="split">
              <div>
                <h3 className="small strong">Strengths</h3>
                <p className="small pre">{r.strengths || '–'}</p>
              </div>
              <div>
                <h3 className="small strong">Gaps</h3>
                <p className="small pre">{r.gaps || '–'}</p>
              </div>
            </div>
            {r.mustHaveNote && <Alert tone={r.mustHavesMet === false ? 'warn' : 'info'} title="Must-have">{r.mustHaveNote}</Alert>}
            {Object.keys(r.extracted ?? {}).length > 0 && (
              <details className="disclosure">
                <summary>
                  <ChevronRight aria-hidden /> What it read from the application
                </summary>
                <div className="code-block" style={{ marginTop: 8 }}>
                  {JSON.stringify(r.extracted, null, 2)}
                </div>
              </details>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}

function UsageTab() {
  const q = useQuery({ queryKey: ['ai-usage'], queryFn: () => api.get<AiUsage>('/ai/usage') });
  const u = q.data;
  if (!u)
    return (
      <Panel>
        <ErrorNote error={q.error} />
        <SkeletonBlock lines={6} />
      </Panel>
    );
  const pct = u.budgetUsd > 0 ? Math.min(100, (u.spentUsd / u.budgetUsd) * 100) : 0;
  // every day of the month so far, including days with nothing scored
  const [y, m] = u.month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  const todayNum = new Date().getUTCMonth() + 1 === m ? new Date().getUTCDate() : daysInMonth;
  const byDay = new Map(u.daily.map((d) => [d.day, d]));
  const days = Array.from({ length: todayNum }, (_, i) => {
    const key = `${u.month}-${String(i + 1).padStart(2, '0')}`;
    return { day: key, n: i + 1, scored: byDay.get(key)?.scored ?? 0, usd: byDay.get(key)?.usd ?? 0 };
  });
  const max = Math.max(1, ...days.map((d) => d.scored));
  const monthName = new Date(Date.UTC(y!, m! - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <div className="stack">
      <Panel title={`Spend in ${monthName}`}>
        <div className="stack">
          <div className="row" style={{ alignItems: 'baseline', gap: 10 }}>
            <span style={{ font: '700 22px/1.2 var(--display)', letterSpacing: '-0.6px', color: 'var(--ink)' }}>{usd(u.spentUsd)}</span>
            <span className="muted">{u.budgetUsd > 0 ? `of ${usd(u.budgetUsd)} budget` : 'no monthly cap'}</span>
          </div>
          {u.budgetUsd > 0 && (
            <div className={cx('meter', pct >= 90 ? 'bad' : pct >= 70 && 'warn')} role="meter" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Budget used">
              <i style={{ width: `${pct}%` }} />
            </div>
          )}
          <dl className="kv" style={{ maxWidth: 520 }}>
            <dt>Applications scored</dt>
            <dd>{num(u.scored)}</dd>
            <dt>Emails read that were not applications</dt>
            <dd>{num(u.notApplications)}</dd>
            <dt>Model</dt>
            <dd>{u.model}</dd>
            <dt>Tokens in / out</dt>
            <dd>
              {num(u.tokensIn)} / {num(u.tokensOut)}
            </dd>
          </dl>
        </div>
      </Panel>
      <Panel title="Applications scored per day">
        <div className="chart" role="img" aria-label={`Applications scored per day in ${monthName}`}>
          {days.map((d) => (
            <span key={d.day} className={cx('b', d.scored === 0 && 'zero')} style={{ height: `${(d.scored / max) * 100}%` }} title={`${d.n} ${monthName.split(' ')[0]}: ${d.scored} scored, ${usdExact(d.usd)}`} />
          ))}
        </div>
        <div className="chart-axis">
          <span>1</span>
          <span>{todayNum}</span>
        </div>
      </Panel>
    </div>
  );
}
