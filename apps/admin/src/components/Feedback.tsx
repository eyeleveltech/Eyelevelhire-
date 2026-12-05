// Interview feedback: what interviewers said, and the form to add yours.
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client.ts';
import type { Feedback } from '../api/types.ts';
import { useAuth } from '../auth.tsx';
import { fmtAgo } from '../lib/format.ts';
import { Badge, Button, ErrorNote, Field, SkeletonBlock, StarIcon, Stars, TextArea, cx, useToast } from './ui.tsx';

const REC: Record<string, { label: string; tone: string }> = {
  hire: { label: 'Hire', tone: 'ok' },
  maybe: { label: 'Maybe', tone: 'warn' },
  no: { label: 'Do not hire', tone: 'danger' },
};

export function FeedbackBlock({ bookingId, startOpen = false }: { bookingId: string; startOpen?: boolean }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['feedback', bookingId], queryFn: () => api.get<Feedback[]>(`/interviews/${bookingId}/feedback`) });
  const [open, setOpen] = useState(startOpen);
  const [rating, setRating] = useState<number | null>(null);
  const [rec, setRec] = useState<'' | 'hire' | 'maybe' | 'no'>('');
  const [notes, setNotes] = useState('');
  const m = useMutation({
    mutationFn: () => api.post(`/interviews/${bookingId}/feedback`, { rating, recommendation: rec, notes }),
    onSuccess: () => {
      setRating(null);
      setRec('');
      setNotes('');
      setOpen(false);
      toast('Feedback saved.');
      void qc.invalidateQueries({ queryKey: ['feedback', bookingId] });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    m.mutate();
  };
  const items = q.data ?? [];
  return (
    <div className="stack sm">
      {q.isLoading ? (
        <SkeletonBlock lines={2} />
      ) : q.error ? (
        <ErrorNote error={q.error} />
      ) : items.length === 0 ? (
        !open && <p className="muted small">No feedback yet.</p>
      ) : (
        <ul className="list">
          {items.map((f) => (
            <li key={f.id}>
              <div className="row" style={{ gap: 8 }}>
                <b className="small">{f.author ?? 'Former team member'}</b>
                <Stars value={f.rating} />
                {f.recommendation && REC[f.recommendation] && <Badge tone={REC[f.recommendation]!.tone}>{REC[f.recommendation]!.label}</Badge>}
                <span className="muted xs">{fmtAgo(f.createdAt)}</span>
              </div>
              {f.notes && <p className="note-body" style={{ marginTop: 4 }}>{f.notes}</p>}
            </li>
          ))}
        </ul>
      )}
      {can('interviews.feedback') &&
        (open ? (
          <form onSubmit={submit} className="stack sm" style={{ background: 'var(--paper)', padding: 12, borderRadius: 8 }}>
            <Field label="Rating" optional>
              <div className="stars" role="radiogroup" aria-label="Rating out of 5">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    role="radio"
                    aria-checked={rating === n}
                    aria-label={`${n} of 5`}
                    className={cx(rating !== null && n <= rating && 'on')}
                    onClick={() => setRating(rating === n ? null : n)}
                  >
                    <StarIcon />
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Your call" optional>
              <div className="chips" role="radiogroup">
                {(['hire', 'maybe', 'no'] as const).map((r) => (
                  <button key={r} type="button" className="chip" role="radio" aria-checked={rec === r} aria-pressed={rec === r} onClick={() => setRec(rec === r ? '' : r)}>
                    {REC[r]!.label}
                  </button>
                ))}
              </div>
            </Field>
            <TextArea label="Notes" optional rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What stood out, what to check in the next round" />
            <ErrorNote error={m.error} />
            <div className="btn-group">
              <Button type="submit" variant="primary" size="sm" loading={m.isPending} disabled={!rating && !rec && !notes.trim()}>
                Save feedback
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div>
            <Button size="sm" onClick={() => setOpen(true)}>
              Add feedback
            </Button>
          </div>
        ))}
    </div>
  );
}
