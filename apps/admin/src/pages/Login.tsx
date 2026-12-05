import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client.ts';
import { useAuth } from '../auth.tsx';
import { Button, ErrorNote, TextField } from '../components/ui.tsx';

export function LoginPage() {
  const { me, loading } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const loc = useLocation();
  const from = (loc.state as { from?: string } | null)?.from ?? '/';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (!loading && me) return <Navigate to={me.user.mustChangePassword ? '/password' : from} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ ok: true; mustChangePassword: boolean }>('/auth/login', { email, password });
      await qc.invalidateQueries({ queryKey: ['me'] });
      nav(r.mustChangePassword ? '/password' : from, { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-brand">
        <img src="/eyelevel-logo.png" alt="EyeLevel Growth Studio" />
        <h1>
          Hiring, <span>without the spreadsheet.</span>
        </h1>
        <p>Applications, Tara's screening calls and interview bookings, all in one place for the EyeLevel team.</p>
        <p className="legal">For the EyeLevel Growth Studio team only. Forgot your password? Ask an owner or admin to reset your account.</p>
      </div>
      <div className="auth-form">
        <form onSubmit={submit} noValidate>
          <h2>Log in</h2>
          <ErrorNote error={error} />
          <TextField label="Work email" type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          <TextField label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!email || !password} className="btn-block">
            Log in
          </Button>
        </form>
      </div>
    </div>
  );
}
