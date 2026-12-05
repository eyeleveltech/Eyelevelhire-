import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Inbox, Mail, Mic, RefreshCw, RotateCcw } from 'lucide-react';
import { api, ApiError } from '../../api/client.ts';
import type { IntakeResult, Integrations, SkippedMessage } from '../../api/types.ts';
import { useAuth } from '../../auth.tsx';
import { Alert, Badge, Button, Confirm, CopyField, Empty, ErrorNote, Panel, SkeletonBlock, TextArea, TextField, useToast } from '../../components/ui.tsx';
import { fmtAgo, fmtDateTime, fmtShortDate, usdExact } from '../../lib/format.ts';
import { SectionHead } from './SettingsLayout.tsx';

type Kind = 'google' | 'anthropic' | 'elevenlabs';

function useIntegrations() {
  return useQuery({ queryKey: ['integrations'], queryFn: () => api.get<Integrations>('/integrations') });
}

function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['integrations'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

export function IntegrationsPage() {
  const q = useIntegrations();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const google = params.get('google');
  useEffect(() => {
    if (!google) return;
    if (google === 'connected') toast('Google connected. The hiring inbox will be read on the next run.');
    else if (google === 'cancelled') toast('Google sign-in was cancelled. Nothing changed.', 'error');
    else toast('Google could not be connected. Try again, and sign in with the hiring mailbox.', 'error');
    setParams({}, { replace: true });
  }, [google, setParams, toast]);

  const d = q.data;
  return (
    <>
      <SectionHead title="Integrations" sub="The accounts the system works through. Keys are stored encrypted and are never shown again after saving." />
      <ErrorNote error={q.error} />
      {!d ? (
        <div className="stack">
          {[1, 2, 3].map((i) => (
            <div key={i} className="panel panel-body">
              <SkeletonBlock lines={4} />
            </div>
          ))}
        </div>
      ) : (
        <div className="stack">
          <GoogleCard g={d.google} />
          <IntakePanel connected={d.google.connected} />
          <AnthropicCard a={d.anthropic} />
          <ElevenLabsCard v={d.elevenlabs} />
          <SkippedPanel />
        </div>
      )}
    </>
  );
}

function CardHead({ icon, title, status, children }: { icon: ReactNode; title: string; status: ReactNode; children?: ReactNode }) {
  return (
    <div className="panel-head">
      <div className="int-head">
        <span className="int-logo" aria-hidden>
          {icon}
        </span>
        <div>
          <h2>{title}</h2>
          <div className="desc">{children}</div>
        </div>
      </div>
      {status}
    </div>
  );
}

function useTest(kind: Kind) {
  const toast = useToast();
  return useMutation({
    mutationFn: () => api.post<{ ok: boolean; message: string }>(`/integrations/${kind}/test`),
    onSuccess: (r) => toast(r.message, r.ok ? 'ok' : 'error'),
    onError: (e) => toast((e as Error).message, 'error'),
  });
}

function useRemove(kind: Kind, label: string) {
  const toast = useToast();
  const inv = useInvalidate();
  return useMutation({
    mutationFn: () => api.del(`/integrations/${kind}`),
    onSuccess: () => {
      toast(`${label} removed.`);
      inv();
    },
  });
}

// ---------------------------------------------------------------- Google
function GoogleCard({ g }: { g: Integrations['google'] }) {
  const { can } = useAuth();
  const write = can('integrations.write');
  const toast = useToast();
  const inv = useInvalidate();
  const test = useTest('google');
  const remove = useRemove('google', 'Google');
  const [confirm, setConfirm] = useState(false);
  const [query, setQuery] = useState(g.searchQuery);
  const [earliest, setEarliest] = useState(g.earliestDate ?? '');
  useEffect(() => {
    setQuery(g.searchQuery);
    setEarliest(g.earliestDate ?? '');
  }, [g.searchQuery, g.earliestDate]);
  const connect = useMutation({
    mutationFn: () => api.get<{ url: string }>('/integrations/google/connect'),
    onSuccess: (r) => {
      window.location.href = r.url;
    },
  });
  const patch = useMutation({
    mutationFn: () => api.patch('/integrations/google', { searchQuery: query.trim(), ...(earliest ? { earliestDate: earliest } : {}) }),
    onSuccess: () => {
      toast('Gmail search saved. It is used from the next inbox read.');
      inv();
    },
  });
  const patchErr = patch.error instanceof ApiError ? patch.error : null;
  const needsReconnect = !!g.status && g.status !== 'active';
  const exists = !!g.status;
  const status = !g.configured ? (
    <Badge tone="closed">Not set up on the server</Badge>
  ) : g.connected ? (
    <Badge tone="ok">Connected</Badge>
  ) : needsReconnect ? (
    <Badge tone="danger">Needs reconnecting</Badge>
  ) : (
    <Badge tone="warn">Not connected</Badge>
  );
  const changed = query.trim() !== g.searchQuery || earliest !== (g.earliestDate ?? '');

  return (
    <section className="panel" aria-label="Google">
      <CardHead icon={<Mail />} title="Google (Gmail and Calendar)" status={status}>
        Reads the hiring inbox, sends emails and puts interviews on the calendar.
      </CardHead>
      <div className="panel-body stack">
        {!g.configured ? (
          <Alert tone="info" title="Google sign-in is not set up on the server">
            Whoever runs the server must set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> (Google Cloud console › Credentials › OAuth client, type Web application) and restart it. The
            authorised redirect address is <code>{g.redirectUri}</code>.
          </Alert>
        ) : (
          <>
            {needsReconnect && (
              <Alert tone="error" title="Google access stopped working">
                {g.email} needs to sign in again. Until then new applications are not read and calendar invites do not go out.
              </Alert>
            )}
            {exists ? (
              <dl className="kv">
                <dt>Mailbox</dt>
                <dd>{g.email}</dd>
                <dt>Inbox last read</dt>
                <dd>{g.lastPolledAt ? `${fmtAgo(g.lastPolledAt)} (${fmtDateTime(g.lastPolledAt)})` : 'Not yet'}</dd>
              </dl>
            ) : (
              <p className="small">Sign in with the hiring mailbox (the one applications arrive at). You are sent to Google and brought back here.</p>
            )}
            {write && (
              <div className="btn-group">
                <Button variant={g.connected ? 'secondary' : 'primary'} loading={connect.isPending} onClick={() => connect.mutate()}>
                  {needsReconnect ? 'Reconnect Google' : g.connected ? 'Connect a different account' : 'Connect Google'}
                </Button>
                {exists && (
                  <Button loading={test.isPending} onClick={() => test.mutate()}>
                    Test
                  </Button>
                )}
                {exists && (
                  <Button variant="danger" onClick={() => setConfirm(true)}>
                    Disconnect
                  </Button>
                )}
              </div>
            )}
            <ErrorNote error={connect.error ?? remove.error} />
          </>
        )}
        {exists && (
          <div className="stack" style={{ borderTop: '1px solid var(--line)', paddingTop: 16 }}>
            <TextArea
              label="Gmail search for applications"
              mono
              rows={3}
              value={query}
              readOnly={!write}
              onChange={(e) => setQuery(e.target.value)}
              error={patchErr?.field('searchQuery')}
              hint="Gmail search words, as in the Gmail search box. Only matching emails are read."
            />
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <TextField label="Read emails from" type="date" value={earliest} readOnly={!write} onChange={(e) => setEarliest(e.target.value)} error={patchErr?.field('earliestDate')} hint="Older emails are never read." />
            </div>
            {write && (
              <div className="btn-group">
                <Button variant="primary" disabled={!changed || query.trim().length < 3} loading={patch.isPending} onClick={() => patch.mutate()}>
                  Save search
                </Button>
                <Button variant="ghost" disabled={query === g.defaultQuery} onClick={() => setQuery(g.defaultQuery)}>
                  Use default search
                </Button>
              </div>
            )}
            {patchErr && !patchErr.issues.length && <ErrorNote error={patchErr} />}
          </div>
        )}
      </div>
      <Confirm
        open={confirm}
        title="Disconnect Google?"
        confirmLabel="Disconnect"
        danger
        busy={remove.isPending}
        onClose={() => setConfirm(false)}
        onConfirm={() => remove.mutate(undefined, { onSuccess: () => setConfirm(false) })}
      >
        <p>The inbox stops being read, no emails can be sent and no calendar invites go out until Google is connected again.</p>
      </Confirm>
    </section>
  );
}

function IntakePanel({ connected }: { connected: boolean }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: () => api.post<IntakeResult>('/intake/run'),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['applications'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['skipped'] });
      void qc.invalidateQueries({ queryKey: ['integrations'] });
    },
  });
  if (!can('integrations.write')) return null;
  const r = run.data;
  return (
    <Panel
      title="Read the inbox now"
      desc="The inbox is read on its own every few minutes. Use this to check right away (up to 25 emails per run)."
      actions={
        <Button icon={<Inbox />} loading={run.isPending} disabled={!connected} title={connected ? undefined : 'Connect Google first'} onClick={() => run.mutate()}>
          Read the inbox now
        </Button>
      }
    >
      {run.isPending ? (
        <p className="small muted">Reading and scoring new emails. This can take up to a minute…</p>
      ) : run.error ? (
        <ErrorNote error={run.error} />
      ) : r ? (
        <div className="stack sm">
          {r.stoppedBecause ? (
            <Alert tone="warn" title="Stopped">
              {r.stoppedBecause}
            </Alert>
          ) : (
            <Alert tone="ok" title={`${r.added} new ${r.added === 1 ? 'application' : 'applications'} added`}>
              {r.found} matching emails found, {r.todo} not read before, {r.skipped} skipped as not applications.
              {r.remaining > 0 && ` ${r.remaining} more are waiting for the next run.`}
            </Alert>
          )}
          {r.errors.length > 0 && (
            <Alert tone="error" title={`${r.errors.length} ${r.errors.length === 1 ? 'email' : 'emails'} could not be read`}>
              <ul>
                {r.errors.slice(0, 10).map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </Alert>
          )}
        </div>
      ) : (
        <p className="small muted">{connected ? 'Nothing run yet from here.' : 'Connect Google to read the inbox.'}</p>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- Anthropic
function AnthropicCard({ a }: { a: Integrations['anthropic'] }) {
  const { can } = useAuth();
  const write = can('integrations.write');
  const toast = useToast();
  const inv = useInvalidate();
  const test = useTest('anthropic');
  const remove = useRemove('anthropic', 'The Anthropic key');
  const [key, setKey] = useState('');
  const [confirm, setConfirm] = useState(false);
  const save = useMutation({
    mutationFn: () => api.put('/integrations/anthropic', { apiKey: key.trim() }),
    onSuccess: () => {
      setKey('');
      toast('Anthropic key saved.');
      inv();
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  return (
    <section className="panel" aria-label="Anthropic">
      <CardHead icon={<Bot />} title="Anthropic (Claude)" status={a.connected ? <Badge tone="ok">Key saved</Badge> : <Badge tone="warn">No key</Badge>}>
        Reads applications, extracts the profile and scores them.
      </CardHead>
      <div className="panel-body stack">
        {a.connected && (
          <p className="small">
            Saved key: <code>{a.keyHint}</code>
          </p>
        )}
        {write && (
          <>
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <TextField
                className="grow"
                label={a.connected ? 'Replace the key' : 'API key'}
                type="password"
                autoComplete="off"
                placeholder="sk-ant-…"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                error={err?.field('apiKey')}
                hint="From console.anthropic.com › API keys."
              />
            </div>
            <div className="btn-group">
              <Button variant="primary" disabled={key.trim().length < 20} loading={save.isPending} onClick={() => save.mutate()}>
                Save key
              </Button>
              {a.connected && (
                <Button loading={test.isPending} onClick={() => test.mutate()}>
                  Test
                </Button>
              )}
              {a.connected && (
                <Button variant="danger" onClick={() => setConfirm(true)}>
                  Remove
                </Button>
              )}
            </div>
            {err && !err.issues.length && <ErrorNote error={err} />}
            <ErrorNote error={remove.error} />
          </>
        )}
      </div>
      <Confirm open={confirm} title="Remove the Anthropic key?" confirmLabel="Remove key" danger busy={remove.isPending} onClose={() => setConfirm(false)} onConfirm={() => remove.mutate(undefined, { onSuccess: () => setConfirm(false) })}>
        <p>New applications will not be read or scored until a key is saved again.</p>
      </Confirm>
    </section>
  );
}

// ---------------------------------------------------------------- ElevenLabs
function ElevenLabsCard({ v }: { v: Integrations['elevenlabs'] }) {
  const { can } = useAuth();
  const write = can('integrations.write');
  const toast = useToast();
  const inv = useInvalidate();
  const test = useTest('elevenlabs');
  const remove = useRemove('elevenlabs', 'ElevenLabs');
  const [key, setKey] = useState('');
  const [agentId, setAgentId] = useState(v.agentId ?? '');
  const [secret, setSecret] = useState('');
  const [confirm, setConfirm] = useState(false);
  useEffect(() => setAgentId(v.agentId ?? ''), [v.agentId]);
  const save = useMutation({
    mutationFn: () => api.put('/integrations/elevenlabs', { apiKey: key.trim() || undefined, agentId: agentId.trim(), webhookSecret: secret.trim() || undefined }),
    onSuccess: () => {
      setKey('');
      setSecret('');
      toast('ElevenLabs settings saved.');
      inv();
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  const changed = !!key.trim() || !!secret.trim() || agentId.trim() !== (v.agentId ?? '');
  return (
    <section className="panel" aria-label="ElevenLabs">
      <CardHead icon={<Mic />} title="ElevenLabs (Tara's voice)" status={v.connected ? <Badge tone="ok">Connected</Badge> : <Badge tone="warn">Not connected</Badge>}>
        Runs the voice conversation candidates have with Tara.
      </CardHead>
      <div className="panel-body stack">
        <div className="form-grid">
          <TextField
            label="API key"
            type="password"
            autoComplete="off"
            value={key}
            readOnly={!write}
            onChange={(e) => setKey(e.target.value)}
            placeholder={v.keyHint ? `Saved: ${v.keyHint}` : 'xi-…'}
            hint={v.connected ? 'Leave blank to keep the saved key.' : undefined}
            error={err?.field('apiKey')}
          />
          <TextField label="Agent ID" value={agentId} readOnly={!write} onChange={(e) => setAgentId(e.target.value)} placeholder="agent_…" hint="The Tara agent in ElevenLabs › Conversational AI." error={err?.field('agentId')} />
          <TextField
            label="Webhook secret"
            type="password"
            autoComplete="off"
            value={secret}
            readOnly={!write}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={v.webhookSecretSet ? 'Saved (hidden)' : 'Not set'}
            hint={v.webhookSecretSet ? 'Leave blank to keep the saved secret.' : 'From the webhook settings in ElevenLabs.'}
            error={err?.field('webhookSecret')}
          />
        </div>
        <CopyField label="Webhook address to paste into ElevenLabs (post-call webhook)" value={v.webhookUrl} />
        {write && (
          <div className="btn-group">
            <Button variant="primary" disabled={!changed || agentId.trim().length < 5} loading={save.isPending} onClick={() => save.mutate()}>
              Save
            </Button>
            {v.connected && (
              <Button loading={test.isPending} onClick={() => test.mutate()}>
                Test
              </Button>
            )}
            {v.connected && (
              <Button variant="danger" onClick={() => setConfirm(true)}>
                Remove
              </Button>
            )}
          </div>
        )}
        {err && !err.issues.length && <ErrorNote error={err} />}
        <ErrorNote error={remove.error} />
      </div>
      <Confirm open={confirm} title="Remove ElevenLabs?" confirmLabel="Remove" danger busy={remove.isPending} onClose={() => setConfirm(false)} onConfirm={() => remove.mutate(undefined, { onSuccess: () => setConfirm(false) })}>
        <p>Candidates will not be able to talk to Tara until it is connected again.</p>
      </Confirm>
    </section>
  );
}

// ---------------------------------------------------------------- skipped emails
function SkippedPanel() {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['skipped'], queryFn: () => api.get<SkippedMessage[]>('/intake/skipped') });
  const retry = useMutation({
    mutationFn: (id: string) => api.post(`/intake/skipped/${id}/retry`),
    onSuccess: () => {
      toast('It will be read again on the next inbox run.');
      void qc.invalidateQueries({ queryKey: ['skipped'] });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const rows = q.data ?? [];
  return (
    <Panel title="Skipped emails" desc="Emails that matched the search but were decided not to be applications. If one was a real application, read it again." flush>
      {q.isLoading ? (
        <div className="panel-body">
          <SkeletonBlock lines={4} />
        </div>
      ) : q.error ? (
        <div className="panel-body">
          <ErrorNote error={q.error} />
        </div>
      ) : rows.length === 0 ? (
        <Empty icon={<RefreshCw />} title="No skipped emails">
          Emails the AI decides are not applications (newsletters, replies, spam) are listed here.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>Email</th>
                <th>Why it was skipped</th>
                <th>Received</th>
                <th className="actions">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  <td>
                    <div className="small strong ellipsis" style={{ maxWidth: 340 }} title={s.subject}>
                      {s.subject || '(no subject)'}
                    </div>
                    <div className="sub ellipsis" style={{ maxWidth: 340 }}>
                      {s.fromAddress}
                    </div>
                  </td>
                  <td className="small" style={{ maxWidth: 360 }}>
                    {s.reason}
                    {s.costMicroUsd > 0 && <span className="muted xs"> · {usdExact(s.costMicroUsd / 1e6)}</span>}
                  </td>
                  <td className="small nowrap">{fmtShortDate(s.receivedAt ?? s.createdAt)}</td>
                  <td className="actions">
                    {can('integrations.write') && (
                      <Button size="sm" variant="ghost" icon={<RotateCcw />} loading={retry.isPending && retry.variables === s.id} onClick={() => retry.mutate(s.id)}>
                        Read again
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
  );
}
