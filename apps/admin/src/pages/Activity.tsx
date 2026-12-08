import { useState } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, ClipboardList, Mail, RotateCcw, Wrench } from 'lucide-react';
import { api } from '../api/client.ts';
import type { AuditRow, MessageRow, MessageStatus, Page, TaskRow, TaskStatus } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { Badge, Button, Empty, ErrorNote, PageHead, Pager, Panel, SkeletonRows, useToast } from '../components/ui.tsx';
import { fmtDateTime, humanKey } from '../lib/format.ts';
import { MESSAGE_LABEL, STAGE_LABEL, auditLabel, taskName, templateName } from '../lib/labels.ts';

const LIMIT = 50;

export function ActivityPage() {
  const { tab = 'audit' } = useParams();
  const { can } = useAuth();
  const tabs = [
    { id: 'audit', label: 'Audit log', show: can('audit.read') },
    { id: 'emails', label: 'Emails & WhatsApp', show: can('settings.read') },
    { id: 'tasks', label: 'Background tasks', show: can('settings.read') },
  ].filter((t) => t.show);
  return (
    <div className="page">
      <PageHead title="Activity" sub="Who changed what, every email the system sent, and background work that failed." />
      <nav className="subnav" aria-label="Activity">
        {tabs.map((t) => (
          <NavLink key={t.id} to={`/activity/${t.id}`}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      {tab === 'audit' && can('audit.read') && <AuditTab />}
      {tab === 'emails' && can('settings.read') && <EmailsTab />}
      {tab === 'tasks' && can('settings.read') && <TasksTab />}
      {!tabs.some((t) => t.id === tab) && <Empty title="This list is not open to your role" />}
    </div>
  );
}

function useParam(name: string): [string, (v: string) => void, URLSearchParams, (p: URLSearchParams) => void] {
  const [params, setParams] = useSearchParams();
  return [
    params.get(name) ?? '',
    (v) => {
      const n = new URLSearchParams(params);
      if (v) n.set(name, v);
      else n.delete(name);
      n.delete('offset');
      setParams(n, { replace: true });
    },
    params,
    (p) => setParams(p, { replace: true }),
  ];
}

// ---------------------------------------------------------------- audit
const ENTITY_TYPES: [string, string][] = [
  ['application', 'Candidates'],
  ['booking', 'Interviews'],
  ['settings', 'Settings'],
  ['email_template', 'Emails'],
  ['position', 'Jobs'],
  ['membership', 'Team'],
  ['routing_rules', 'Routing rules'],
  ['integration', 'Integrations'],
  ['ai_prompt', 'AI instructions'],
  ['task', 'Background tasks'],
  ['user', 'Sign-ins and passwords'],
];

function AuditTab() {
  const [entityType, setEntityType, params, setParams] = useParam('entityType');
  const entityId = params.get('entityId') ?? '';
  const offset = Number(params.get('offset') ?? 0) || 0;
  const q = useQuery({
    queryKey: ['audit', entityType, entityId, offset],
    queryFn: () => api.get<Page<AuditRow>>('/audit', { entityType, entityId, limit: LIMIT, offset }),
    placeholderData: keepPreviousData,
  });
  const rows = q.data?.items ?? [];
  return (
    <Panel flush>
      <div className="filters">
        <label>
          <span className="sr-only">What</span>
          <select className="select" value={entityType} onChange={(e) => setEntityType(e.target.value)}>
            <option value="">Everything</option>
            {ENTITY_TYPES.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </label>
        {entityId && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const n = new URLSearchParams(params);
              n.delete('entityId');
              setParams(n);
            }}
          >
            Showing one record · show all
          </Button>
        )}
      </div>
      {q.error ? (
        <div className="panel-body">
          <ErrorNote error={q.error} />
        </div>
      ) : q.isLoading ? (
        <SkeletonRows rows={8} cols={4} />
      ) : rows.length === 0 ? (
        <Empty icon={<ClipboardList />} title="Nothing recorded yet">
          Every change anyone makes is listed here with who, when, and what it was before.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} style={{ verticalAlign: 'top' }}>
                  <td className="small nowrap" style={{ verticalAlign: 'top' }}>
                    {fmtDateTime(r.at)}
                  </td>
                  <td className="small" style={{ verticalAlign: 'top' }}>
                    {r.actor ?? <span className="muted">System</span>}
                  </td>
                  <td style={{ verticalAlign: 'top' }}>
                    <div className="small strong">{auditLabel(r.action)}</div>
                    <div className="sub">
                      {r.entityType === 'application' ? (
                        <Link to={`/candidates/${r.entityId}`}>Open candidate</Link>
                      ) : r.entityType === 'settings' ? (
                        `${humanKey(r.entityId)} settings`
                      ) : r.entityType === 'email_template' ? (
                        templateName(r.entityId)
                      ) : r.entityType === 'integration' ? (
                        humanKey(r.entityId)
                      ) : (
                        <span title={r.entityId}>{humanKey(r.entityType)}</span>
                      )}
                    </div>
                  </td>
                  <td style={{ verticalAlign: 'top', minWidth: 260 }}>
                    <Diff before={r.before} after={r.after} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        offset={offset}
        limit={LIMIT}
        count={rows.length}
        nextOffset={q.data?.nextOffset ?? null}
        onChange={(o) => {
          const n = new URLSearchParams(params);
          if (o) n.set('offset', String(o));
          else n.delete('offset');
          setParams(n);
        }}
      />
    </Panel>
  );
}

const SECRET = /password|secret|token|apikey|api_key|hash/i;
const brief = (v: unknown, k = ''): string => {
  if (v === null || v === undefined) return '–';
  if (typeof v === 'string') {
    // stage codes and email kinds in plain English
    if (/^(stage|from|to)$/i.test(k) && v in STAGE_LABEL) return STAGE_LABEL[v as keyof typeof STAGE_LABEL];
    if (/^(kind|template|key)$/i.test(k)) return templateName(v);
    return v.length > 120 ? `${v.slice(0, 117)}…` : v || '(empty)';
  }
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (typeof v === 'number') return String(v);
  const s = JSON.stringify(v);
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
};
const blank = (v: unknown) => v === null || v === undefined || v === '';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function Diff({ before, after }: { before: unknown; after: unknown }) {
  const [open, setOpen] = useState(false);
  if (before == null && after == null) return <span className="muted xs">–</span>;
  // two objects: list only the keys that changed
  if (isObj(before) && isObj(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]) && !(blank(before[k]) && blank(after[k])));
    if (!keys.length) return <span className="muted xs">No change</span>;
    const shown = open ? keys : keys.slice(0, 4);
    return (
      <div>
        <div className="diff">
          {shown.map((k) => (
            <div key={k} style={{ display: 'contents' }}>
              <span className="k">{humanKey(k)}</span>
              <span>
                {SECRET.test(k) ? (
                  <i className="muted">changed</i>
                ) : (
                  <>
                    <del>{brief(before[k], k)}</del> → <ins>{brief(after[k], k)}</ins>
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
        {keys.length > 4 && (
          <button className="btn btn-ghost btn-sm" style={{ marginTop: 4 }} onClick={() => setOpen(!open)}>
            {open ? 'Show less' : `${keys.length - 4} more changes`}
          </button>
        )}
      </div>
    );
  }
  const only = after ?? before;
  const label = after == null ? 'Removed' : before == null ? '' : 'Was';
  if (isObj(only)) {
    // internal ids mean nothing to a reader; the row already links to the candidate
    const entries = Object.entries(only).filter(([k, v]) => v !== null && v !== '' && v !== undefined && !/(^id$|Id$|_id$)/.test(k));
    if (!entries.length) return <span className="muted xs">–</span>;
    return (
      <details className="disclosure" open={entries.length <= 3}>
        <summary className="xs">
          <ChevronRight aria-hidden /> {label ? `${label}: ` : ''}
          {entries.length} {entries.length === 1 ? 'field' : 'fields'}
        </summary>
        <div className="diff" style={{ marginTop: 4 }}>
          {entries.slice(0, 12).map(([k, v]) => (
            <div key={k} style={{ display: 'contents' }}>
              <span className="k">{humanKey(k)}</span>
              <span>{SECRET.test(k) ? <i className="muted">hidden</i> : after == null ? <del>{brief(v, k)}</del> : <ins>{brief(v, k)}</ins>}</span>
            </div>
          ))}
        </div>
      </details>
    );
  }
  return (
    <span className="diff" style={{ display: 'inline' }}>
      {before != null && <del>{brief(before)}</del>} {before != null && after != null && '→'} {after != null && <ins>{brief(after)}</ins>}
    </span>
  );
}

// ---------------------------------------------------------------- emails
function EmailsTab() {
  const [status, setStatus, params, setParams] = useParam('status');
  const offset = Number(params.get('offset') ?? 0) || 0;
  const q = useQuery({
    queryKey: ['messages', status, offset],
    queryFn: () => api.get<Page<MessageRow>>('/messages', { status, limit: LIMIT, offset }),
    placeholderData: keepPreviousData,
  });
  const rows = q.data?.items ?? [];
  return (
    <Panel flush>
      <div className="filters">
        <label>
          <span className="sr-only">Status</span>
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {(['sent', 'failed', 'skipped', 'queued'] as MessageStatus[]).map((s) => (
              <option key={s} value={s}>
                {MESSAGE_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {q.error ? (
        <div className="panel-body">
          <ErrorNote error={q.error} />
        </div>
      ) : q.isLoading ? (
        <SkeletonRows rows={8} cols={5} />
      ) : rows.length === 0 ? (
        <Empty icon={<Mail />} title={status ? 'No emails with this status' : 'No emails yet'}>
          {status === 'failed' ? 'Every email went out.' : 'Each email the system sends (or skips while emails are off) is listed here.'}
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>When</th>
                <th>Message</th>
                <th>To</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id} style={{ verticalAlign: 'top' }}>
                  <td className="small nowrap" style={{ verticalAlign: 'top' }}>
                    {fmtDateTime(m.sentAt ?? m.createdAt)}
                  </td>
                  <td style={{ verticalAlign: 'top' }}>
                    <div className="small strong">{templateName(m.templateKey)}{m.channel === 'whatsapp' && <span className="channel-wa">WhatsApp</span>}</div>
                    <div className="sub ellipsis" style={{ maxWidth: 420 }} title={m.subject}>
                      {m.subject}
                    </div>
                  </td>
                  <td className="small" style={{ verticalAlign: 'top' }}>
                    {m.applicationId && m.candidate ? <Link to={`/candidates/${m.applicationId}`}>{m.candidate}</Link> : null}
                    <div className="sub">{m.toAddress}</div>
                    {m.cc && <div className="sub">cc {m.cc}</div>}
                  </td>
                  <td style={{ verticalAlign: 'top', maxWidth: 320 }}>
                    <Badge tone={m.status === 'sent' ? 'ok' : m.status === 'failed' ? 'danger' : m.status === 'skipped' ? 'warn' : 'neutral'}>{MESSAGE_LABEL[m.status]}</Badge>
                    {m.error && (
                      <div className="sub" style={{ color: 'var(--bad-ink)', marginTop: 4, overflowWrap: 'anywhere' }}>
                        {m.error}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        offset={offset}
        limit={LIMIT}
        count={rows.length}
        nextOffset={q.data?.nextOffset ?? null}
        onChange={(o) => {
          const n = new URLSearchParams(params);
          if (o) n.set('offset', String(o));
          else n.delete('offset');
          setParams(n);
        }}
      />
    </Panel>
  );
}

// ---------------------------------------------------------------- tasks
const TASK_STATUS: Record<TaskStatus, string> = { failed: 'Failed', queued: 'Waiting', running: 'Running', done: 'Done', cancelled: 'Cancelled' };

function TasksTab() {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [statusParam, setStatus] = useParam('status');
  const status = (statusParam || 'failed') as TaskStatus;
  const q = useQuery({ queryKey: ['tasks', status], queryFn: () => api.get<TaskRow[]>('/tasks', { status }) });
  const retry = useMutation({
    mutationFn: (id: string) => api.post(`/tasks/${id}/retry`),
    onSuccess: () => {
      toast('Queued again. It runs within a minute.');
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const rows = q.data ?? [];
  return (
    <Panel flush>
      <div className="filters">
        <label>
          <span className="sr-only">Status</span>
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value === 'failed' ? '' : e.target.value)}>
            {(Object.keys(TASK_STATUS) as TaskStatus[]).map((s) => (
              <option key={s} value={s}>
                {TASK_STATUS[s]}
              </option>
            ))}
          </select>
        </label>
        <span className="muted small">Background work is tried 3 times (after 1, 5 and 25 minutes) before it is marked failed. Fix the cause (e.g. reconnect Google), then retry.</span>
      </div>
      {q.error ? (
        <div className="panel-body">
          <ErrorNote error={q.error} />
        </div>
      ) : q.isLoading ? (
        <SkeletonRows rows={6} cols={4} />
      ) : rows.length === 0 ? (
        <Empty icon={<Wrench />} title={status === 'failed' ? 'No failed tasks' : `No ${TASK_STATUS[status].toLowerCase()} tasks`}>
          {status === 'failed' ? 'Confirmations, calendar invites and alerts are all going through.' : undefined}
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>Task</th>
                <th>Tries</th>
                <th>Last error</th>
                <th>When</th>
                <th className="actions">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const appId = (t.payload as { applicationId?: string } | null)?.applicationId;
                return (
                  <tr key={t.id} style={{ verticalAlign: 'top' }}>
                    <td style={{ verticalAlign: 'top' }}>
                      <div className="small strong">{taskName(t.name)}</div>
                      <div className="sub">
                        <code>{t.name}</code>
                        {appId && (
                          <>
                            {' · '}
                            <Link to={`/candidates/${appId}`}>candidate</Link>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="small" style={{ verticalAlign: 'top' }}>
                      {t.attempts}
                    </td>
                    <td className="small" style={{ verticalAlign: 'top', maxWidth: 420, color: t.lastError ? 'var(--bad-ink)' : undefined, overflowWrap: 'anywhere' }}>
                      {t.lastError ?? <span className="muted">–</span>}
                    </td>
                    <td className="small nowrap" style={{ verticalAlign: 'top' }}>
                      {fmtDateTime(t.finishedAt ?? t.runAt ?? t.createdAt)}
                    </td>
                    <td className="actions" style={{ verticalAlign: 'top' }}>
                      {can('integrations.write') && (t.status === 'failed' || t.status === 'cancelled') && (
                        <Button size="sm" icon={<RotateCcw />} loading={retry.isPending && retry.variables === t.id} onClick={() => retry.mutate(t.id)}>
                          Retry
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
