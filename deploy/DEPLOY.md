# Putting EyeLevel Hire on the VPS

This guide is for whoever runs the server (the same Ubuntu VPS with Apache that runs the website and the old interview app).
**Address (since 2026-12-05): `https://interview.theeyelevelstudio.com`.** The new platform first went up on `hire.theeyelevelstudio.com`
(that name now redirects) and then took over the old app's address. The old app still answers its own links (`/?c=<code>`, `/api/...`) on the
same domain until its last candidate is through: see `deploy/apache-interview-shared.conf`. The new `.env` has
`APP_URL=https://interview.theeyelevelstudio.com`; after changing `.env` always restart with
`pm2 restart deploy/ecosystem.config.cjs --update-env` (restarting by app name does not re-read `.env`).
Nothing from the Google Sheet is moved: the new system starts empty and reads new applications from the inbox.

What runs:

| Piece | What it does |
|---|---|
| PostgreSQL | All data: candidates, applications, AI scores, bookings, emails sent, settings, audit log, the task queue |
| `eyelevel-api` (PM2) | The admin panel (`/admin`), the candidate page (`/c/<link>`), the API (`/v1`). Runs database migrations at start. |
| `eyelevel-worker` (PM2) | Everything in the background: reading the inbox, AI scoring, all emails, reminders, calendar invites |
| Apache | HTTPS, forwards `hire.theeyelevelstudio.com` to port 4310 (4000 is taken on the VPS) |
| `/var/lib/eyelevel-hire/files` | CVs (back it up together with the database) |

## 1. One-time setup

**Quick way.** Add the DNS `A` record for `hire.theeyelevelstudio.com` pointing at the server first. Then, logged in as
the user whose PM2 runs the other apps (root on the EyeLevel VPS):

```bash
sudo mkdir -p /var/www/eyelevel-hiring && sudo chown "$USER" /var/www/eyelevel-hiring
git clone https://github.com/eyeleveltech/Eyelevelhire-.git /var/www/eyelevel-hiring
cd /var/www/eyelevel-hiring && bash deploy/install.sh
```

The script does everything below: Node/pnpm/PM2 if missing, packages, admin build, `.env` with a new `MASTER_KEY`,
PostgreSQL, the CV folder, starting PM2, the owner account, Apache, the HTTPS certificate and the nightly backup.
It asks for the owner's email and (optionally) the Google client ID/secret. Safe to run again.
If DNS was not ready, run it again once it is, to get the certificate.

**By hand**, the same steps:

```bash
# Node 22 LTS (skip if `node -v` already shows v22.x or newer) and pnpm
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs
sudo corepack enable
sudo npm install -g pm2      # already there if the old app runs on PM2

# The code (a new folder; the old app keeps running from its own folder until the cutover)
sudo mkdir -p /var/www/eyelevel-hiring && sudo chown "$USER" /var/www/eyelevel-hiring
git clone https://github.com/eyeleveltech/Eyelevelhire-.git /var/www/eyelevel-hiring
cd /var/www/eyelevel-hiring
pnpm install --frozen-lockfile

# Database
sudo bash deploy/setup-postgres.sh          # prints DATABASE_URL=... once

# Settings file
cp deploy/env.production.example .env && chmod 600 .env
nano .env    # paste DATABASE_URL, set MASTER_KEY (openssl rand -base64 32), GOOGLE_CLIENT_ID / SECRET (step 2)
sudo mkdir -p /var/lib/eyelevel-hire/files && sudo chown "$USER" /var/lib/eyelevel-hire/files

# Admin panel
pnpm --filter @eyelevel/admin build

# First owner account (prints a password if you leave out --password) and the jobs from the old app
set -a; . ./.env; set +a
pnpm seed --owner-email akmal@eyelevelstudio.in --owner-name "Akmal Billekar" --roles scripts/roles.txt

# Start
pm2 start deploy/ecosystem.config.cjs && pm2 save
curl -s http://127.0.0.1:4310/healthz      # {"ok":true}

# Web address
sudo cp deploy/apache-hire.conf /etc/apache2/sites-available/hire-eyelevel.conf
sudo a2enmod proxy proxy_http headers && sudo a2ensite hire-eyelevel && sudo systemctl reload apache2
sudo certbot --apache -d hire.theeyelevelstudio.com
```

Add a DNS `A` record for `hire.theeyelevelstudio.com` pointing at the server before running certbot.

**Keep a copy of `MASTER_KEY` in a password manager.** It encrypts the Google, Anthropic and ElevenLabs keys
stored in the database; without it they must be entered again.

Backups (nightly, 14 days kept):

```bash
crontab -e
30 2 * * * /bin/bash /var/www/eyelevel-hiring/deploy/backup.sh >> /var/log/eyelevel-backup.log 2>&1
```

Copy `/var/backups/eyelevel-hire` off the server regularly. Restore: `pg_restore --clean --no-owner -d "$DATABASE_URL" db_<date>.dump`
and unpack `files_<date>.tar.gz` into the `STORAGE_DIR`.

## 2. Google (Gmail + Calendar)

The platform reads the hiring inbox, sends email as it, and keeps the interview calendar, through one Google sign-in.

1. [Google Cloud console](https://console.cloud.google.com/) → the project the old app uses (or a new one).
2. **APIs & Services → Library**: enable **Gmail API** and **Google Calendar API**.
3. **OAuth consent screen**: user type **Internal** (the hiring mailbox is on the company's Google Workspace).
   Internal apps need no Google review and their sign-in does not expire after 7 days.
4. **Credentials → Create credentials → OAuth client ID → Web application**.
   Authorised redirect URI: `https://interview.theeyelevelstudio.com/v1/integrations/google/callback`
5. Put the client ID and secret in `.env` (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), then
   `pm2 restart deploy/ecosystem.config.cjs --update-env`.

The rest is done in the admin panel.

## 3. Connect everything in the admin panel

Log in at `https://interview.theeyelevelstudio.com/admin` with the owner account and change the password. Then:

1. **Settings → Integrations → Google → Connect**, and sign in **as the hiring mailbox** (hr@eyelevelstudio.in).
   Check the Gmail search and set **Read applications from** to the cutover date (see section 5).
2. **Anthropic**: paste the API key (console.anthropic.com → API keys). Press **Test**.
3. **ElevenLabs**: paste the API key and Tara's agent ID (the same agent the old app uses). Press **Test**.
   Then in ElevenLabs → Agents → Settings → **Post-call webhook**: URL `https://interview.theeyelevelstudio.com/v1/hooks/elevenlabs`,
   turn on HMAC authentication, copy the secret into **Webhook secret** here and save.
   If the agent has an allow-list of websites, it must include `interview.theeyelevelstudio.com`.
4. **Settings → Company, Interview slots, AI, Tara, Routing rules**: check the values (they start as the old app's).
5. **Team**: add the recruiters with their phone numbers (shown to candidates) and tick "copy me on interview emails" for whoever should be copied.
6. **Jobs**: check each job's owner, must-haves, cutoff and screening question.
7. **Settings → Emails**: read through the emails, use **Send me a test** on a few.

Emails stay **switched off** (Settings → Automation) until the cutover. Until then everything works except sending:
each email is recorded as "skipped", so you can try the whole flow with a test candidate and see in **Activity → Emails**
what would have gone out.

## 4. Trying it before the cutover

1. **Candidates → Add candidate** with your own email; move it to **Shortlisted**.
2. **Activity → Emails** shows the Tara link email as *skipped*, and the candidate stays in Shortlisted.
   On the candidate's page use **Copy candidate link** and open it: talk to Tara, book a slot. (Booking confirmations
   are again recorded as *skipped*; the calendar invite is real, so remove yourself from the event afterwards.)
3. **Settings → Integrations → Read the inbox now** shows what the AI does with recent applications. They are created
   as candidates and scored; with emails off nobody is contacted. Before the cutover, move test candidates to
   **Withdrawn** so they do not clutter the lists (no email is sent for that).

## 5. Cutover day

Only one system may email candidates. On the day:

1. **Old app: stop its scheduler.** In the old app's folder on the server, set `DISABLE_INTERNAL_CRON=1` in its `.env`, then
   `pm2 restart ecosystem.config.js --update-env` from that folder. (The old app's code is no longer in this repository;
   the copy already on the server is what keeps running.) Its pages keep working, so candidates who
   already have an old link can still talk to Tara and book; recruiters follow those up from the Sheet as before.
2. **New system: Settings → Integrations → Google → Read applications from** = today's date. Only applications that
   arrive from today are taken in, so nobody already handled by the old app is contacted again.
3. **New system: Settings → Automation → Send emails: ON.**
4. Watch **Dashboard** and **Activity → Emails** for the first hours.

If something goes wrong: switch **Send emails** off in the new system, set `DISABLE_INTERNAL_CRON=0` in the old app and restart it.

When the last old-app candidate is through (about two weeks), stop the old app: `pm2 delete eyelevel-interview && pm2 save`.

## 6. Updating

```bash
cd /var/www/eyelevel-hiring
git pull
pnpm install --frozen-lockfile
pnpm --filter @eyelevel/admin build
pm2 restart deploy/ecosystem.config.cjs --update-env      # migrations run when the API starts
```

Take a backup first (`bash deploy/backup.sh`). To go back: `git checkout <previous commit>`, the same commands, and if a
migration ran, restore the backup.

## 7. Day to day

- `pm2 status`, `pm2 logs eyelevel-worker --lines 100`
- **Dashboard → health** shows: emails on/off, the Google connection (and when it needs reconnecting), failed emails and tasks.
- **Activity → Failed tasks → Retry** after fixing the cause (for example after reconnecting Google).
- Admins get an email when the AI is out of credit or over the monthly budget.

## 8. The website's apply form

The apply page on theeyelevelstudio.com (repository `modern-eyelevel`, `src/pages/Apply.tsx`) can post straight to
EyeLevel Hire instead of the n8n webhook: set

```ts
const JOB_APPLY_WEBHOOK_URL = "https://interview.theeyelevelstudio.com/v1/hooks/apply";
```

and redeploy the website. The form's data (`payload` JSON + `resume` file) is accepted as it is: the candidate appears
at once with the exact typed details, the CV is stored, the full form is kept as a note, and the worker scores it with AI.

- Allowed senders: the origins in `FORM_ORIGINS` (default `https://theeyelevelstudio.com,https://www.theeyelevelstudio.com`).
  A server without a browser Origin (for example n8n forwarding the form) must send the header `X-Form-Secret: <FORM_SECRET>`.
- Limits: 5 submissions per 10 minutes per address, one CV (PDF, DOC, DOCX, ODT, RTF, TXT; checked by content) up to 10 MB.
- The same submission sent twice is stored once. If n8n still emails the same application to the inbox, the inbox
  reader skips that email ("Already received directly from the website form") without spending AI credit.
- Do the switch on cutover day: once the website posts here, the old app no longer sees form applications.

**Keeping the email as well (current setup):** the website keeps posting to n8n, and n8n forwards each submission
here with an HTTP Request node (POST this URL, header `X-Form-Secret: <FORM_SECRET from .env>`, body form-data:
`payload` = the webhook's `payload` field, `resume` = the uploaded file as an n8n binary file, On Error: continue).
n8n still sends its email; the inbox reader skips that email for applications that already arrived this way.
Requests with the secret are not rate-limited (every applicant reaches the app from n8n's one address).

## 9. WhatsApp (Meta WhatsApp Cloud API)

WhatsApp is extra to email: when it is connected, a WhatsApp message goes out with the Tara link, the Tara reminders,
the interview invitation, the booking confirmation, the morning-of reminder, and the team alerts (new lead to the job's
recruiter, new booking to the interviewer). Each one has a switch in **Settings → Automation → WhatsApp**, and the master
switch at the top of that page covers WhatsApp too. If a WhatsApp message fails, the email still goes and the
application still moves on; the failure and Meta's reason show in **Activity → Emails & WhatsApp** and on the candidate's page.

Numbers: candidates' numbers come from their application (or the one they type when booking); team members' from the
**Team** page. Indian 10-digit numbers need no +91. A candidate with a phone number but no email address still gets the
Tara link on WhatsApp.

### One-time setup at Meta

1. **business.facebook.com**: a Meta Business account for EyeLevel (verify the business when Meta asks; until then
   sending is limited to 250 people a day).
2. **developers.facebook.com → My apps → Create app → Business**, then add the **WhatsApp** product. This creates a
   WhatsApp Business account and a free test number.
3. **WhatsApp → API Setup → Add phone number**: the number candidates should see messages from. It must not be in use
   on the WhatsApp phone app (or WhatsApp Business app); a fresh SIM or a number you move over is simplest. Set the
   display name (Meta reviews it) and verify the number by SMS. Add a payment method in WhatsApp Manager
   (Utility messages to India cost a little each; see Meta's pricing page).
4. **A permanent token**: Business settings → Users → **System users → Add** (role Admin) → **Add assets**: the app
   (full control) and the WhatsApp account (full control) → **Generate token** for the app, expiry **Never**, with
   `whatsapp_business_messaging` and `whatsapp_business_management`. Copy it once; Meta never shows it again.
   (The token on the API Setup page expires after 24 hours: fine for a first try, not for running.)
5. **Templates**: WhatsApp only lets a business start a chat with a template Meta approved. The admin panel lists the 8
   the app uses (**Settings → Integrations → WhatsApp → Templates to create**, with Copy buttons). In **WhatsApp
   Manager → Message templates → Create template**, for each: category **Utility**, type **Default**, language
   **English** (code `en`; all 8 in the same language), then copy the **name**, **body** and **footer**. Where a button
   is shown, add a **Visit website** button with that text and URL (URL type **Dynamic** when it ends in `{{1}}`).
   Enter the sample values shown when Meta asks. Approval usually takes minutes to a few hours.
   Names of deleted templates cannot be reused for 30 days, so the names start with `el_` (older `hire_*` ones can be deleted).

### Connect it in the admin panel

**Settings → Integrations → WhatsApp**: the **Phone number ID** (API Setup page, under the number; not the number
itself), the permanent **Access token**, and the **Template language** (`en`, or `en_US` if you chose English (US)).
**Save**, then **Test** (shows the business name and number). Then **Send a test message** to your own phone:
`hello_world` first, then each of the 8 templates once they are approved; a template that is not approved yet says so.

Nothing is sent to candidates while the master switch is off (before the cutover); test messages always go.
