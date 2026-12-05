# EyeLevel Hire

The hiring software that replaces the Google-Sheet interview app: its own database, an admin panel where everything is
controlled, and a background worker that does the work the old 10-minute cron did.
The plan: [EyeLevel Interviews: Software Product Plan](https://claude.ai/artifact/Fw2u4GtKqAhWGTzvCWrxyb).

No data comes over from the Sheet: the system starts empty and takes in applications from the hiring inbox.
The old Sheet-based app has been removed from this repository (it is in the git history up to commit `629f8f2`). Its
copy on the server keeps running until the cutover.
**Emails are off by default** (Settings → Automation) so the two systems never both email a candidate.
Server setup and the cutover steps: [deploy/DEPLOY.md](deploy/DEPLOY.md).

## What it does

1. **Inbox → application.** Every few minutes the worker searches the hiring Gmail, reads each new email and its CV
   (PDF, Word, text), and Claude extracts the details and scores the fit against the open jobs. Spam and pitches are
   set aside (Settings → Integrations → Skipped). The application is matched to a job and a recruiter, who gets a
   new-lead email (or a summary when many arrive).
2. **Shortlist → Tara.** Moving a candidate to Shortlisted emails them a private link to a voice conversation with
   Tara (ElevenLabs). Two reminders, then the link expires. Saying no (or no to on-site work) closes the application.
3. **Booking.** After the conversation the candidate picks an interview slot on the same page (seat limits, blocked
   dates, notice period). They get a confirmation and a calendar invite; the interviewer gets the candidate's AI review
   and Tara's notes. Rescheduling moves the calendar guests. On the day: a morning reminder to the candidate and the
   day's schedule to each interviewer.
4. **The admin panel** (`/admin`) controls all of it: candidates and their stages, interviews and feedback, jobs, the
   team and their permissions, every email's text (with live preview), the AI's instructions (versioned, with a test
   box and spend), slots, automation timings, integrations (Google, Anthropic, ElevenLabs), the audit log, sent emails
   and failed tasks.

Each email is sent at most once (an idempotency key per email), every automation re-checks the candidate's current
stage before acting, and every change by a person is in the audit log with before and after.

## Run it locally (no database install needed)

```bash
pnpm install
cp .env.example .env
pnpm seed --owner-email you@example.com --owner-name "Your Name"    # prints a password once
pnpm dev:api                                   # API + worker on http://127.0.0.1:4000
pnpm --filter @eyelevel/admin dev              # admin panel on http://localhost:5173/admin/
pnpm test                                      # 66 tests, including the whole candidate journey with fake integrations
pnpm typecheck
```

Locally the database is PGlite: real Postgres running inside Node, stored in `.data/pg`.
On the server `DATABASE_URL=postgres://...`; the same code and migrations run on both.
Without Google/Anthropic/ElevenLabs connected the app still runs; those parts wait until an admin connects them in
Settings → Integrations.

## Layout

| Folder | What it is |
| --- | --- |
| `packages/core` | Rules with no database: stages and allowed moves, the Proceed/Hold/Reject rule, slots, time zones, settings and defaults, permissions, email templates and their renderer, encryption |
| `packages/db` | The schema, migrations, and the Postgres task queue (retries after 1, 5, 25 min) |
| `packages/services` | The business logic shared by API and worker: inbox intake, AI scoring, Tara, booking, emails, automations, and the Google / Anthropic / ElevenLabs clients behind small interfaces (with in-memory fakes for tests) |
| `apps/api` | Fastify: the `/v1` API, the candidate page `/c/<link>`, the ElevenLabs webhook, and the built admin panel at `/admin` |
| `apps/worker` | Runs the queued tasks and, once a minute, schedules the recurring ones (inbox reading, interviewers' day schedule) |
| `apps/admin` | The admin panel (Vite + React) |
| `deploy/` | PM2, Apache, Postgres setup, backups, and the deployment / cutover guide |

## How the automations work

A change (new application, stage move, booking) writes a task in the same database transaction. The worker runs it
when due; a failure is retried, then shown under Activity → Failed tasks with a Retry button.

| Task | Does |
| --- | --- |
| `intake.poll` | Reads the inbox (every `intakeEveryMinutes`) |
| `application.created` | Scores applications added by hand; queues the recruiter's new-lead email |
| `application.stage_changed` | Shortlisted → Tara link (or the invitation if Tara is off); talked → invitation; closed → frees the interview slot |
| `email.screening_link`, `screening.reminder`, `screening.expire` | The Tara link, two reminders, expiry |
| `email.invitation` | The booking invitation |
| `booking.confirmed`, `booking.calendar`, `booking.interviewer`, `booking.day_of`, `booking.released` | Confirmation, calendar guests, interviewer email, morning reminder, cancellation |
| `leads.flush`, `interviewers.daily`, `alert.admin` | Recruiter lead emails, the interviewers' day schedule, alerts to admins |

Candidate emails wait for the sending window (default 08:00–21:00 company time); the invitation right after a Tara
conversation goes at any hour, because it answers what the candidate just did.

## Changing the database

Edit `packages/db/src/schema.ts`, then `pnpm db:generate`. A new SQL file appears in `packages/db/migrations`;
commit it. The API applies pending migrations when it starts.

## API

All under `/v1`, cookie session, every write checks the `Origin` header and the user's permissions.

| Area | Endpoints |
| --- | --- |
| Login | `POST /auth/login`, `/auth/logout`, `/auth/password`; `GET /auth/me` |
| Candidates | `GET/POST /applications`, `GET/PATCH /applications/:id`, `POST /applications/:id/stage`, `/notes`, `/rescore`, `/documents` (CV upload), `/resend`, `/book`, `/link`; `GET /documents/:id/download` |
| Interviews | `GET /interviews`, `POST /interviews/:id/cancel`, `/reassign`, `GET/POST /interviews/:id/feedback`, `GET /slots` |
| Jobs, team | `GET/POST /positions`, `PATCH /positions/:id`; `GET/POST /members`, `PATCH/DELETE /members/:id` |
| Settings | `GET /settings`, `PUT /settings/:section`; `GET/PUT /routing-rules` |
| Emails | `GET /templates`, `GET/PUT/DELETE /templates/:key`, `POST /templates/:key/preview`, `/test` |
| AI | `GET/POST /ai/prompt`, `POST /ai/prompt/:id/activate`, `POST /ai/test`, `GET /ai/usage` |
| Integrations | `GET /integrations`, `PUT /integrations/anthropic`, `/elevenlabs`, `DELETE /integrations/:kind`, `GET /integrations/google/connect` + `/callback`, `PATCH /integrations/google`, `POST /integrations/:kind/test`, `POST /intake/run`, `GET /intake/skipped`, `POST /intake/skipped/:id/retry` |
| Activity | `GET /dashboard`, `/audit`, `/messages`, `/tasks`, `POST /tasks/:id/retry` |
| Candidate page (no login, the link is the key) | `GET /c/:token`, `POST /c/:token/screening/start`, `/screening/finish`, `/book` |
| Webhook | `POST /hooks/elevenlabs` (HMAC-signed) |
