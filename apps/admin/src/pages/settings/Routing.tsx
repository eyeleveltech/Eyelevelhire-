import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { api } from '../../api/client.ts';
import { useMembers } from '../../api/hooks.ts';
import type { RoutingRule } from '../../api/types.ts';
import { useAuth } from '../../auth.tsx';
import { Button, ErrorNote, IconButton, Panel, SavedNote, SelectField, SkeletonBlock } from '../../components/ui.tsx';
import { SectionHead } from './SettingsLayout.tsx';

type Draft = { key: number; keyword: string; userId: string };
let seq = 0;

export function RoutingSettingsPage() {
  const { can } = useAuth();
  const ro = !can('settings.write');
  const qc = useQueryClient();
  const members = useMembers().data ?? [];
  const q = useQuery({ queryKey: ['routing-rules'], queryFn: () => api.get<RoutingRule[]>('/routing-rules') });
  const [rules, setRules] = useState<Draft[] | null>(null);
  const [fallback, setFallback] = useState('');
  const [savedAt, setSavedAt] = useState<number | null>(null);

  const load = (rows: RoutingRule[]) => {
    setRules(rows.filter((r) => !r.isFallback).map((r) => ({ key: ++seq, keyword: r.keyword, userId: r.userId })));
    setFallback(rows.find((r) => r.isFallback)?.userId ?? '');
  };
  useEffect(() => {
    if (q.data && rules === null) load(q.data);
  }, [q.data]);

  const save = useMutation({
    mutationFn: () =>
      api.put<RoutingRule[]>('/routing-rules', {
        rules: [
          ...(rules ?? []).filter((r) => r.keyword.trim() && r.userId).map((r) => ({ keyword: r.keyword.trim(), userId: r.userId, isFallback: false })),
          ...(fallback ? [{ keyword: '', userId: fallback, isFallback: true }] : []),
        ],
      }),
    onSuccess: (rows) => {
      qc.setQueryData(['routing-rules'], rows);
      load(rows);
      setSavedAt(Date.now());
    },
  });

  const move = (i: number, by: number) =>
    setRules((rs) => {
      if (!rs) return rs;
      const next = [...rs];
      const [x] = next.splice(i, 1);
      next.splice(i + by, 0, x!);
      return next;
    });
  const upd = (i: number, patch: Partial<Draft>) => setRules((rs) => rs && rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const incomplete = (rules ?? []).some((r) => (r.keyword.trim() && !r.userId) || (!r.keyword.trim() && r.userId));

  return (
    <>
      <SectionHead
        title="Routing rules"
        sub="Who gets a new application when its job has no recruiter of its own. The first rule whose word appears in the role the candidate wrote wins."
      />
      <ErrorNote error={q.error} />
      {!rules ? (
        <Panel>
          <SkeletonBlock lines={5} />
        </Panel>
      ) : (
        <div className="stack">
          <Panel title="Rules, in order" desc='e.g. "design" → Priya sends "Graphic Design Intern" to Priya.'>
            {rules.length === 0 ? (
              <p className="muted small">No rules yet. Every application goes to the fallback recruiter.</p>
            ) : (
              <div>
                {rules.map((r, i) => (
                  <div className="rule-row" key={r.key}>
                    <div className="ord">
                      <IconButton label="Move up" disabled={ro || i === 0} onClick={() => move(i, -1)}>
                        <ArrowUp />
                      </IconButton>
                      <IconButton label="Move down" disabled={ro || i === rules.length - 1} onClick={() => move(i, 1)}>
                        <ArrowDown />
                      </IconButton>
                    </div>
                    <input className="input sm" aria-label={`Rule ${i + 1}: word in the role`} placeholder="Word in the role, e.g. design" value={r.keyword} disabled={ro} maxLength={80} onChange={(e) => upd(i, { keyword: e.target.value })} />
                    <span className="arrow" aria-hidden>
                      →
                    </span>
                    <select className="select sm" aria-label={`Rule ${i + 1}: recruiter`} value={r.userId} disabled={ro} onChange={(e) => upd(i, { userId: e.target.value })}>
                      <option value="">Choose a recruiter</option>
                      {members.map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                    {!ro && (
                      <IconButton label="Remove rule" onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                        <Trash2 />
                      </IconButton>
                    )}
                  </div>
                ))}
              </div>
            )}
            {!ro && (
              <div style={{ marginTop: 12 }}>
                <Button size="sm" icon={<Plus />} onClick={() => setRules([...rules, { key: ++seq, keyword: '', userId: '' }])}>
                  Add a rule
                </Button>
              </div>
            )}
          </Panel>
          <Panel title="Fallback">
            <SelectField label="When no rule matches, assign to" value={fallback} disabled={ro} onChange={(e) => setFallback(e.target.value)} hint="Empty = the application stays unassigned until someone picks it up.">
              <option value="">Nobody (leave unassigned)</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
            </SelectField>
          </Panel>
          {ro ? (
            <p className="muted small">You can view these rules. Only owners and admins can change them.</p>
          ) : (
            <div className="stack sm">
              <ErrorNote error={save.error} />
              {incomplete && <p className="hint">Rules without both a word and a recruiter are left out when you save.</p>}
              <div className="form-actions">
                <SavedNote at={savedAt} />
                <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
                  Save rules
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
