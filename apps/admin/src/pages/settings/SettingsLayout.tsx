import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bot, Building2, CalendarClock, Mail, Mic, Plug, Route, Zap } from 'lucide-react';
import { api, ApiError } from '../../api/client.ts';
import { useSettings } from '../../api/hooks.ts';
import type { OrgSettings, SettingsSection } from '../../api/types.ts';
import { useAuth } from '../../auth.tsx';
import { Button, ErrorNote, SavedNote, cx, usePageTitle } from '../../components/ui.tsx';

const NAV = [
  { to: 'company', label: 'Company', icon: <Building2 /> },
  { to: 'scheduling', label: 'Interview slots', icon: <CalendarClock /> },
  { to: 'automation', label: 'Automation', icon: <Zap /> },
  { to: 'ai', label: 'AI scoring', icon: <Bot /> },
  { to: 'screening', label: 'Tara screening', icon: <Mic /> },
  { to: 'routing', label: 'Routing rules', icon: <Route /> },
  { to: 'emails', label: 'Emails', icon: <Mail /> },
  { to: 'integrations', label: 'Integrations', icon: <Plug /> },
];

export function SettingsLayout() {
  return (
    <div className="page">
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          <span className="eyebrow">Settings</span>
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to}>
              {n.icon}
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div style={{ minWidth: 0 }}>
          <Outlet />
        </div>
      </div>
    </div>
  );
}

/** Load one settings section into a local draft, and save it back as a whole. */
export function useSectionForm<S extends SettingsSection>(section: S) {
  const { can } = useAuth();
  const q = useSettings();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<OrgSettings[S] | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const saved = q.data?.[section];
  useEffect(() => {
    if (saved && draft === null) setDraft(structuredClone(saved));
  }, [saved, draft]);
  const save = useMutation({
    mutationFn: (value: OrgSettings[S]) => api.put<OrgSettings[S]>(`/settings/${section}`, value),
    onSuccess: (value) => {
      qc.setQueryData<OrgSettings>(['settings'], (old) => (old ? { ...old, [section]: value } : old));
      setDraft(structuredClone(value));
      setSavedAt(Date.now());
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['integrations'] });
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  return {
    loading: q.isLoading,
    loadError: q.error,
    draft,
    saved,
    set: <K extends keyof OrgSettings[S]>(k: K, v: OrgSettings[S][K]) => setDraft((d) => (d ? { ...d, [k]: v } : d)),
    setDraft,
    dirty: !!draft && !!saved && JSON.stringify(draft) !== JSON.stringify(saved),
    canWrite: can('settings.write'),
    save,
    savedAt,
    err,
    field: (path: string) => err?.field(path),
    discard: () => {
      if (saved) setDraft(structuredClone(saved));
      save.reset();
    },
  };
}

interface SaveBarForm {
  canWrite: boolean;
  err: ApiError | null;
  savedAt: number | null;
  dirty: boolean;
  draft: unknown;
  discard: () => void;
  save: { isPending: boolean; mutate: (v: never) => void };
}

export function SaveBar({ form, label = 'Save changes' }: { form: SaveBarForm; label?: string }) {
  if (!form.canWrite) return <p className="muted small">You can view these settings. Only owners and admins can change them.</p>;
  const err = form.err;
  return (
    <div className={cx('stack sm save-bar', form.dirty && 'dirty')}>
      {err && <ErrorNote error={err} title={err.issues.length ? 'Please fix these first' : undefined} />}
      <div className="form-actions">
        {form.dirty && <span className="unsaved">You have unsaved changes</span>}
        <SavedNote at={form.savedAt} />
        {form.dirty && (
          <Button variant="ghost" onClick={form.discard}>
            Discard changes
          </Button>
        )}
        <Button variant="primary" disabled={!form.dirty} loading={form.save.isPending} onClick={() => form.draft && form.save.mutate(form.draft as never)}>
          {label}
        </Button>
      </div>
    </div>
  );
}

export function SectionHead({ title, sub }: { title: string; sub?: string }) {
  usePageTitle('Settings', undefined, `${title} · Settings`);
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
    </div>
  );
}
