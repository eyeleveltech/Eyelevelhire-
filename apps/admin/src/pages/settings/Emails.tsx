import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, RotateCcw, Send } from 'lucide-react';
import { api } from '../../api/client.ts';
import type { TemplateContent, TemplateDetail, TemplateListItem, TemplatePreview } from '../../api/types.ts';
import { useAuth } from '../../auth.tsx';
import { Alert, Badge, Button, Confirm, ErrorNote, Panel, Skeleton, SkeletonBlock, TextField, useToast } from '../../components/ui.tsx';
import { fmtAgo } from '../../lib/format.ts';
import { BLOCK_HINT } from '../../lib/labels.ts';
import { SectionHead } from './SettingsLayout.tsx';

export function EmailsListPage() {
  const q = useQuery({ queryKey: ['templates'], queryFn: () => api.get<TemplateListItem[]>('/templates') });
  const groups: { audience: 'candidate' | 'internal'; title: string }[] = [
    { audience: 'candidate', title: 'To candidates' },
    { audience: 'internal', title: 'To the team' },
  ];
  return (
    <>
      <SectionHead title="Emails" sub="Every email the system sends. Change the wording here; the layout, logo and footer stay the same." />
      <ErrorNote error={q.error} />
      {!q.data ? (
        <div className="panel panel-body">
          <SkeletonBlock lines={8} />
        </div>
      ) : (
        groups.map((g) => (
          <div className="tpl-group" key={g.audience}>
            <h3>{g.title}</h3>
            <ul className="tpl-list">
              {q.data
                .filter((t) => t.audience === g.audience)
                .map((t) => (
                  <li key={t.key}>
                    <Link to={t.key}>
                      <b>{t.name}</b>
                      <span className="row" style={{ gap: 8 }}>
                        {t.customized ? <Badge tone="progress">Customised · v{t.version}</Badge> : <Badge tone="closed">Default text</Badge>}
                        <ChevronRight size={16} className="muted" aria-hidden />
                      </span>
                      <span className="when">
                        Sent when: {t.when}
                        {t.updatedAt && ` · edited ${fmtAgo(t.updatedAt)}`}
                      </span>
                    </Link>
                  </li>
                ))}
            </ul>
          </div>
        ))
      )}
    </>
  );
}

const SYNTAX: [string, string][] = [
  ['{{first_name}}', 'Insert a variable'],
  ['{{#if laptop}}…{{else}}…{{/if}}', 'Show text only when a variable is set ({{else}} is optional)'],
  ['**bold**', 'Bold text'],
  ['a blank line', 'Starts a new paragraph'],
  ['## Label', 'A small heading'],
  ['1. Title | detail', 'A numbered step; lines in a row make one list'],
  ['[[button Label]]', 'A designed block (see the list for this email)'],
];

export function EmailEditorPage() {
  const { key = '' } = useParams();
  const { can } = useAuth();
  const ro = !can('settings.write');
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['template', key], queryFn: () => api.get<TemplateDetail>(`/templates/${key}`) });
  const t = q.data;
  const [c, setC] = useState<TemplateContent | null>(null);
  const [warnings, setWarnings] = useState<string[] | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (t) setC({ ...t.content });
  }, [t]);
  useEffect(() => {
    if (t) document.title = `${t.name} · Emails · EyeLevel Hire`;
  }, [t]);

  // live preview of the unsaved text, a moment after typing stops
  const [debounced, setDebounced] = useState<TemplateContent | null>(null);
  useEffect(() => {
    if (!c) return;
    const h = window.setTimeout(() => setDebounced(c), 450);
    return () => window.clearTimeout(h);
  }, [c]);
  const preview = useQuery({
    queryKey: ['template-preview', key, debounced],
    queryFn: () => api.post<TemplatePreview>(`/templates/${key}/preview`, debounced),
    enabled: !!debounced && debounced.subject.trim().length > 0,
    placeholderData: (prev) => prev,
    staleTime: Infinity,
    retry: false,
  });

  const save = useMutation({
    mutationFn: () => api.put<{ ok: true; version: number; warnings: string[] }>(`/templates/${key}`, c),
    onSuccess: (r) => {
      setWarnings(r.warnings);
      toast(r.warnings.length ? `Saved as version ${r.version}, with ${r.warnings.length} warning${r.warnings.length > 1 ? 's' : ''}.` : `Saved as version ${r.version}. Emails use it from now on.`);
      void qc.invalidateQueries({ queryKey: ['template', key] });
      void qc.invalidateQueries({ queryKey: ['templates'] });
    },
  });
  const test = useMutation({
    mutationFn: () => api.post<{ ok: boolean; message: string }>(`/templates/${key}/test`, c),
    onSuccess: (r) => toast(r.ok ? `Test sent. ${r.message}` : r.message, r.ok ? 'ok' : 'error'),
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const reset = useMutation({
    mutationFn: () => api.del(`/templates/${key}`),
    onSuccess: () => {
      toast('Back to the default text.');
      setConfirmReset(false);
      setWarnings(null);
      void qc.invalidateQueries({ queryKey: ['template', key] });
      void qc.invalidateQueries({ queryKey: ['templates'] });
    },
  });

  const insert = (snippet: string) => {
    if (ro || !c) return;
    const el = bodyRef.current;
    const start = el?.selectionStart ?? c.body.length;
    const end = el?.selectionEnd ?? c.body.length;
    const body = c.body.slice(0, start) + snippet + c.body.slice(end);
    setC({ ...c, body });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + snippet.length, start + snippet.length);
    });
  };

  const dirty = !!(t && c && JSON.stringify(c) !== JSON.stringify(t.content));
  const shownWarnings = preview.data?.warnings ?? warnings ?? [];

  return (
    <>
      <Link to="/settings/emails" className="back">
        <ArrowLeft /> All emails
      </Link>
      {q.error ? (
        <ErrorNote error={q.error} />
      ) : !t || !c ? (
        <div className="stack">
          <Skeleton w={300} h={28} />
          <div className="panel panel-body">
            <SkeletonBlock lines={10} />
          </div>
        </div>
      ) : (
        <>
          <div className="page-head">
            <div>
              <h1>{t.name}</h1>
              <p className="sub">
                {t.audience === 'candidate' ? 'To the candidate. ' : 'To the team. '}Sent when: {t.when}
              </p>
            </div>
            <div className="actions">
              {t.customized ? <Badge tone="progress">Customised · v{t.version}</Badge> : <Badge tone="closed">Default text</Badge>}
            </div>
          </div>
          <div className="editor">
            <div className="stack">
              <Panel title="Wording">
                <div className="stack">
                  <TextField label="Subject" value={c.subject} readOnly={ro} onChange={(e) => setC({ ...c, subject: e.target.value })} error={c.subject.trim() ? undefined : 'The subject is empty.'} />
                  <TextField label="Preview text" optional value={c.preheader} readOnly={ro} onChange={(e) => setC({ ...c, preheader: e.target.value })} hint="The grey line inboxes show after the subject." />
                  <div className="form-grid">
                    <TextField label="Small label above the heading" optional value={c.eyebrow} readOnly={ro} onChange={(e) => setC({ ...c, eyebrow: e.target.value })} />
                    <TextField label="Heading" optional value={c.headline} readOnly={ro} onChange={(e) => setC({ ...c, headline: e.target.value })} />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor="tpl-body">
                      Message
                    </label>
                    <textarea id="tpl-body" ref={bodyRef} className="textarea mono" rows={20} value={c.body} readOnly={ro} spellCheck onChange={(e) => setC({ ...c, body: e.target.value })} />
                  </div>
                  {shownWarnings.length > 0 && (
                    <Alert tone="warn" title="Check these">
                      <ul>
                        {shownWarnings.map((w) => (
                          <li key={w}>{w}</li>
                        ))}
                      </ul>
                    </Alert>
                  )}
                  <ErrorNote error={save.error ?? reset.error} />
                  {!ro && (
                    <div className="form-actions" style={{ justifyContent: 'space-between' }}>
                      <span className="btn-group">
                        <Button variant="ghost" icon={<RotateCcw />} disabled={!t.customized} onClick={() => setConfirmReset(true)} title={t.customized ? undefined : 'Already the default text'}>
                          Reset to default
                        </Button>
                        <Button icon={<Send />} loading={test.isPending} disabled={!c.subject.trim()} onClick={() => test.mutate()}>
                          Send me a test
                        </Button>
                      </span>
                      <span className="btn-group">
                        {dirty && (
                          <Button variant="ghost" onClick={() => setC({ ...t.content })}>
                            Discard
                          </Button>
                        )}
                        <Button variant="primary" disabled={!dirty || !c.subject.trim()} loading={save.isPending} onClick={() => save.mutate()}>
                          Save
                        </Button>
                      </span>
                    </div>
                  )}
                </div>
              </Panel>
              <Panel title="What you can use in this email">
                <div className="stack ref">
                  <div>
                    <b className="small">Variables</b> <span className="muted xs">{ro ? '' : '(click to insert)'}</span>
                    <dl>
                      {Object.entries(t.variables).map(([k, v]) => (
                        <div key={k} style={{ display: 'contents' }}>
                          <dt>
                            <code role={ro ? undefined : 'button'} tabIndex={ro ? undefined : 0} onClick={() => insert(`{{${k}}}`)} onKeyDown={(e) => e.key === 'Enter' && insert(`{{${k}}}`)}>
                              {`{{${k}}}`}
                            </code>
                          </dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                  {t.blocks.length > 0 && (
                    <div>
                      <b className="small">Blocks</b> <span className="muted xs">(each on its own line)</span>
                      <dl>
                        {t.blocks.map((b) => (
                          <div key={b} style={{ display: 'contents' }}>
                            <dt>
                              <code role={ro ? undefined : 'button'} tabIndex={ro ? undefined : 0} onClick={() => insert(`[[${b}]]`)} onKeyDown={(e) => e.key === 'Enter' && insert(`[[${b}]]`)}>
                                {`[[${b}]]`}
                              </code>
                            </dt>
                            <dd>{BLOCK_HINT[b] ?? 'A designed block filled from the email’s data.'}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  )}
                  <details className="disclosure">
                    <summary>
                      <ChevronRight aria-hidden /> Writing help
                    </summary>
                    <div className="syntax">
                      {SYNTAX.map(([a, b]) => (
                        <div key={a} style={{ display: 'contents' }}>
                          <code>{a}</code>
                          <span>{b}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                  {t.reason && (
                    <p className="hint">
                      Footer line on this email: “{t.reason}”
                    </p>
                  )}
                </div>
              </Panel>
            </div>
            <div style={{ position: 'sticky', top: 76 }}>
              <section className="panel" aria-label="Preview">
                <div className="panel-head">
                  <h2>Preview with sample data</h2>
                  {preview.isFetching && <span className="muted xs">Updating…</span>}
                </div>
                {preview.data ? (
                  <>
                    <div className="preview-subject">
                      <span className="muted">Subject</span>
                      <b>{preview.data.subject}</b>
                    </div>
                    <iframe className="preview-frame" title={`Preview of ${t.name}`} sandbox="allow-popups" srcDoc={preview.data.html} />
                  </>
                ) : preview.error ? (
                  <div className="panel-body">
                    <ErrorNote error={preview.error} />
                  </div>
                ) : (
                  <div className="panel-body">
                    <SkeletonBlock lines={12} />
                  </div>
                )}
                {preview.error && preview.data && (
                  <div className="panel-body">
                    <ErrorNote error={preview.error} />
                  </div>
                )}
              </section>
            </div>
          </div>
          <Confirm
            open={confirmReset}
            title="Go back to the default text?"
            confirmLabel="Reset to default"
            danger
            busy={reset.isPending}
            onClose={() => setConfirmReset(false)}
            onConfirm={() => reset.mutate()}
          >
            <p>Your wording for “{t.name}” is removed and the built-in text is used from the next email. This cannot be undone.</p>
          </Confirm>
        </>
      )}
    </>
  );
}
