import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, CircleCheck, Mail, Pencil, Trash2, UserPlus, Users } from 'lucide-react';
import { api, ApiError } from '../api/client.ts';
import { useMembers } from '../api/hooks.ts';
import { ROLES, type Member, type Role } from '../api/types.ts';
import { useAuth, useMe } from '../auth.tsx';
import { Alert, Badge, Button, Confirm, CopyButton, Empty, ErrorNote, Modal, PageHead, Panel, SelectField, SkeletonRows, SwitchRow, TextField, useToast } from '../components/ui.tsx';
import { fmtAgo, fmtPhone, initials } from '../lib/format.ts';
import { ROLE_HINT, ROLE_LABEL } from '../lib/labels.ts';

export function TeamPage() {
  const { can } = useAuth();
  const me = useMe();
  const q = useMembers();
  const qc = useQueryClient();
  const toast = useToast();
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const write = can('members.write');
  const mayTouch = (m: Member) => write && (m.role !== 'owner' || me.role === 'owner');

  const toggle = useMutation({
    mutationFn: (m: Member) => api.patch(`/members/${m.id}`, { disabled: !m.disabled }),
    onSuccess: (_r, m) => {
      toast(m.disabled ? `${m.name} can log in again.` : `${m.name} is disabled: signed out, no login, no emails. Their candidates stay.`);
      void qc.invalidateQueries({ queryKey: ['members'] });
    },
    onError: (e) => toast((e as Error).message, 'error'),
  });
  const remove = useMutation({
    mutationFn: (m: Member) => api.del(`/members/${m.id}`),
    onSuccess: (_r, m) => {
      toast(`${m.name} was removed from the team and signed out.`);
      setRemoving(null);
      void qc.invalidateQueries({ queryKey: ['members'] });
    },
  });

  const members = q.data ?? [];
  return (
    <div className="page">
      <PageHead
        title="Team"
        sub="Who can sign in, and what they can do."
        actions={
          write && (
            <Button variant="primary" icon={<UserPlus />} onClick={() => setInviting(true)}>
              Add a team member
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
          <SkeletonRows rows={4} cols={5} />
        ) : members.length === 0 ? (
          <Empty icon={<Users />} title="No team members">
            Add recruiters and interviewers so applications can be assigned to them.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Phone for candidates</th>
                  <th>Copied on interviews</th>
                  <th>Last sign-in</th>
                  <th className="actions">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <div className="row" style={{ gap: 10, flexWrap: 'nowrap' }}>
                        <span className="avatar sm" aria-hidden>
                          {initials(m.name)}
                        </span>
                        <span style={{ minWidth: 0 }}>
                          <span className="strong">{m.name}</span>
                          {m.userId === me.user.id && <span className="muted small"> (you)</span>}
                          <div className="sub">{m.email}</div>
                        </span>
                      </div>
                    </td>
                    <td>
                      <Badge tone={m.role === 'owner' ? 'hired' : m.role === 'admin' ? 'progress' : 'neutral'} title={ROLE_HINT[m.role]}>
                        {ROLE_LABEL[m.role]}
                      </Badge>
                      {m.disabled && (
                        <>
                          {' '}
                          <Badge tone="danger">Disabled</Badge>
                        </>
                      )}
                    </td>
                    <td className="small">{m.phone ? fmtPhone(m.phone) : <span className="muted">Not set</span>}</td>
                    <td className="small">{m.ccOnInterviews ? 'Yes' : <span className="muted">No</span>}</td>
                    <td className="small">{m.lastLoginAt ? fmtAgo(m.lastLoginAt) : <span className="muted">Never</span>}</td>
                    <td className="actions">
                      {mayTouch(m) && (
                        <span className="btn-group" style={{ justifyContent: 'flex-end' }}>
                          <Button size="sm" variant="ghost" icon={<Pencil />} onClick={() => setEditing(m)}>
                            Edit
                          </Button>
                          {m.userId !== me.user.id && (
                            <Button size="sm" variant="ghost" icon={m.disabled ? <CircleCheck /> : <Ban />} loading={toggle.isPending && toggle.variables?.id === m.id} onClick={() => toggle.mutate(m)}>
                              {m.disabled ? 'Enable' : 'Disable'}
                            </Button>
                          )}
                          {m.userId !== me.user.id && (
                            <Button size="sm" variant="ghost" icon={<Trash2 />} aria-label={`Remove ${m.name}`} onClick={() => setRemoving(m)}>
                              Remove
                            </Button>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <Panel title="What each role can do" className="" >
        <dl className="kv">
          {ROLES.map((r) => (
            <div key={r} style={{ display: 'contents' }}>
              <dt>{ROLE_LABEL[r]}</dt>
              <dd>{ROLE_HINT[r]}</dd>
            </div>
          ))}
        </dl>
      </Panel>
      {inviting && <InviteForm onClose={() => setInviting(false)} />}
      {editing && <EditForm m={editing} onClose={() => setEditing(null)} />}
      <Confirm
        open={removing !== null}
        title={`Remove ${removing?.name ?? ''}?`}
        confirmLabel="Remove from team"
        danger
        busy={remove.isPending}
        onClose={() => {
          setRemoving(null);
          remove.reset();
        }}
        onConfirm={() => removing && remove.mutate(removing)}
      >
        <div className="stack sm">
          <p>They are signed out at once and can no longer sign in. Candidates assigned to them stay assigned until you change the recruiter.</p>
          <ErrorNote error={remove.error} />
        </div>
      </Confirm>
    </div>
  );
}

function roleOptions(myRole: Role) {
  return ROLES.filter((r) => r !== 'owner' || myRole === 'owner');
}

function InviteForm({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', email: '', role: 'recruiter' as Role, phone: '', ccOnInterviews: false });
  const [result, setResult] = useState<{ tempPassword: string | null } | null>(null);
  const add = useMutation({
    mutationFn: () => api.post<{ membershipId: string; userId: string; tempPassword: string | null }>('/members', f),
    onSuccess: (r) => {
      setResult({ tempPassword: r.tempPassword });
      void qc.invalidateQueries({ queryKey: ['members'] });
    },
  });
  const err = add.error instanceof ApiError ? add.error : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    add.mutate();
  };
  if (result)
    return (
      <Modal
        open
        onClose={onClose}
        title={`${f.name} is on the team`}
        footer={
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        }
      >
        {result.tempPassword ? (
          <div className="stack">
            <p>
              Send {f.name.split(' ')[0]} this temporary password with the address of this app. They sign in with <b>{f.email}</b> and must choose their own password straight away.
            </p>
            <div className="temp-pass" aria-label="Temporary password">
              {result.tempPassword}
            </div>
            <div className="row">
              <CopyButton text={result.tempPassword} label="Copy password" />
              <CopyButton text={`Sign in at ${window.location.origin}/admin/ with ${f.email}\nTemporary password: ${result.tempPassword}`} label="Copy sign-in message" />
            </div>
            <Alert tone="warn">This password is shown only once. Copy it now.</Alert>
          </div>
        ) : (
          <p>{f.email} already had an account, so they sign in with their existing password.</p>
        )}
      </Modal>
    );
  return (
    <Modal
      open
      onClose={onClose}
      title="Add a team member"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="invite" loading={add.isPending} disabled={!f.name.trim() || !f.email.trim()}>
            Add to team
          </Button>
        </>
      }
    >
      <form id="invite" onSubmit={submit} className="stack">
        {err && !err.issues.length && <ErrorNote error={err} />}
        <div className="form-grid">
          <TextField label="Full name" required autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={err?.field('name')} />
          <TextField label="Work email" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} error={err?.field('email')} />
          <SelectField label="Role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })} hint={ROLE_HINT[f.role]}>
            {roleOptions(me.role).map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </SelectField>
          <TextField label="Phone" optional type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} error={err?.field('phone')} hint="Shown to candidates as their contact." />
        </div>
        <SwitchRow title="Copy them on interview emails" hint="They get a copy of every interview booking email, like the owner did in the old app." checked={f.ccOnInterviews} onChange={(v) => setF({ ...f, ccOnInterviews: v })} />
        <p className="muted small">
          <Mail size={14} aria-hidden style={{ verticalAlign: '-2px' }} /> No email is sent: you get a temporary password to pass on.
        </p>
      </form>
    </Modal>
  );
}

function EditForm({ m, onClose }: { m: Member; onClose: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({ role: m.role, phone: m.phone ?? '', ccOnInterviews: m.ccOnInterviews });
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {};
      if (f.role !== m.role) body.role = f.role;
      if (f.phone !== (m.phone ?? '')) body.phone = f.phone;
      if (f.ccOnInterviews !== m.ccOnInterviews) body.ccOnInterviews = f.ccOnInterviews;
      return api.patch(`/members/${m.id}`, body);
    },
    onSuccess: () => {
      toast('Saved.');
      void qc.invalidateQueries({ queryKey: ['members'] });
      if (m.userId === me.user.id) void qc.invalidateQueries({ queryKey: ['me'] });
      onClose();
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  const changed = f.role !== m.role || f.phone !== (m.phone ?? '') || f.ccOnInterviews !== m.ccOnInterviews;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit ${m.name}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!changed} onClick={() => save.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="stack">
        {err && !err.issues.length && <ErrorNote error={err} />}
        <p className="muted small">{m.email}</p>
        <SelectField label="Role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })} hint={ROLE_HINT[f.role]} error={err?.field('role')}>
          {roleOptions(me.role).map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </SelectField>
        {m.userId === me.user.id && f.role !== m.role && <Alert tone="warn">You are changing your own role. You may lose access to this page.</Alert>}
        <TextField label="Phone for candidates" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} error={err?.field('phone')} hint="Shown in candidate emails as the person to call. Leave empty to hide." />
        <SwitchRow title="Copy them on interview emails" checked={f.ccOnInterviews} onChange={(v) => setF({ ...f, ccOnInterviews: v })} />
      </div>
    </Modal>
  );
}
