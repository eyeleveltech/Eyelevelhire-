import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { api, ApiError } from '../api/client.ts';
import { useAuth } from '../auth.tsx';
import { Alert, Button, ErrorNote, TextField, useToast } from '../components/ui.tsx';

const MIN = 10;

export function ChangePasswordPage() {
  const { me, loading, refresh, signOut } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [tried, setTried] = useState(false);

  if (loading) return <div className="center-screen">Loading…</div>;
  if (!me) return <Navigate to="/login" replace />;
  const forced = me.user.mustChangePassword;

  const tooShort = next.length > 0 && next.length < MIN;
  const mismatch = again.length > 0 && again !== next;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (next.length < MIN || next !== again) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/password', { current, next });
      await refresh();
      toast('Password changed. Other devices were signed out.');
      nav('/', { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const fieldErr = error instanceof ApiError ? error : null;

  return (
    <div className="auth-page">
      <div className="auth-brand">
        <img src="/eyelevel-logo.png" alt="EyeLevel Growth Studio" />
        <h1>
          {forced ? (
            <>
              Welcome, <span>{me.user.name.split(' ')[0]}.</span>
            </>
          ) : (
            'Change your password'
          )}
        </h1>
        <p>{forced ? 'You signed in with a temporary password. Choose your own before you start.' : 'Your other devices will be signed out.'}</p>
      </div>
      <div className="auth-form">
        <form onSubmit={submit} noValidate>
          {!forced && (
            <Link to="/" className="back">
              <ArrowLeft /> Back
            </Link>
          )}
          <h2>{forced ? 'Set your password' : 'New password'}</h2>
          {forced && <Alert tone="info">Nothing else opens until you set a new password.</Alert>}
          <ErrorNote error={error && !fieldErr?.issues.length ? error : null} />
          <TextField
            label={forced ? 'Temporary password' : 'Current password'}
            type="password"
            autoComplete="current-password"
            required
            autoFocus
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            error={fieldErr?.field('current')}
          />
          <TextField
            label="New password"
            type="password"
            autoComplete="new-password"
            required
            value={next}
            onChange={(e) => setNext(e.target.value)}
            hint={`At least ${MIN} characters. A short sentence is easy to remember.`}
            error={fieldErr?.field('next') ?? (tooShort || (tried && next.length < MIN) ? `Use at least ${MIN} characters.` : undefined)}
          />
          <TextField
            label="New password again"
            type="password"
            autoComplete="new-password"
            required
            value={again}
            onChange={(e) => setAgain(e.target.value)}
            error={mismatch || (tried && again !== next) ? 'The two passwords do not match.' : undefined}
          />
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!current || !next || !again} className="btn-block">
            Save new password
          </Button>
          {forced && (
            <Button
              variant="ghost"
              onClick={async () => {
                await signOut();
                nav('/login', { replace: true });
              }}
            >
              Log out instead
            </Button>
          )}
        </form>
      </div>
    </div>
  );
}
