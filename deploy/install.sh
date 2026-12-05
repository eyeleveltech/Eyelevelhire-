#!/usr/bin/env bash
# One-time setup of EyeLevel Hire on the Ubuntu VPS (next to the old interview app, which is not touched).
#
#   sudo mkdir -p /var/www/eyelevel-hiring && sudo chown "$ME" /var/www/eyelevel-hiring
#   git clone https://github.com/eyeleveltech/Eyelevelhire-.git /var/www/eyelevel-hiring
#   cd /var/www/eyelevel-hiring && bash deploy/install.sh
#
# Run it as the user whose PM2 runs the other apps (root on the EyeLevel VPS).
# Safe to run again: every step checks what is already done. Emails to candidates stay OFF.
#
# Shared server: it uses only its own names and never changes another app:
#   port 4310 (stops if taken), database/user "eyelevel_hire" (stops if it exists), Apache site
#   hire-eyelevel.conf (a new file, nothing else edited), /var/lib/eyelevel-hire, /var/backups/eyelevel-hire,
#   PM2 apps eyelevel-api + eyelevel-worker. Node and PostgreSQL are used as installed, not upgraded.
set -euo pipefail

DOMAIN="${DOMAIN:-hire.theeyelevelstudio.com}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
ME="$(id -un)"
SITE=hire-eyelevel
STORAGE_DEFAULT=/var/lib/eyelevel-hire/files
BACKUPS=/var/backups/eyelevel-hire

step() { printf '\n\033[1;34m== %s\033[0m\n' "$*"; }
ok()   { printf '\033[32m   ok:\033[0m %s\n' "$*"; }
warn() { printf '\033[33m   note:\033[0m %s\n' "$*"; }
die()  { printf '\033[31m   stop:\033[0m %s\n' "$*"; exit 1; }
getenv() { [ -f .env ] && grep -E "^$1=" .env | head -1 | cut -d= -f2- || true; }

# --- 0. Checks before changing anything -----------------------------------------------------------
step "Checking the server (nothing is changed yet)"
PORT="$(getenv PORT)"; [ -n "$PORT" ] && [ "$PORT" != 4000 ] || PORT="${HIRE_PORT:-4310}"
ours=0; pm2 describe eyelevel-api >/dev/null 2>&1 && ours=1
if [ "$ours" -eq 0 ] && ss -ltn "( sport = :$PORT )" | grep -q LISTEN; then
  die "port $PORT is already used by another program. Run again with a free port, e.g.: HIRE_PORT=4320 bash deploy/install.sh"
fi
ok "port $PORT is free for EyeLevel Hire"
if pm2 jlist 2>/dev/null | grep -q '"name":"eyelevel-worker"' && [ "$ours" -eq 0 ]; then
  die "a PM2 app called eyelevel-worker exists but eyelevel-api does not; check 'pm2 list' first."
fi
if [ -f "/etc/apache2/sites-available/$SITE.conf" ] && ! grep -q "$DOMAIN" "/etc/apache2/sites-available/$SITE.conf"; then
  die "/etc/apache2/sites-available/$SITE.conf exists and is for another site."
fi
ok "PM2 names and Apache site name are free (or already ours)"

# --- 1. Node and pnpm ---------------------------------------------------------------------------
step "Node.js and pnpm"
need_node=1
if command -v node >/dev/null; then
  # The app needs Node >= 20.11. An older Node is left alone if it is there, so the old app is not affected
  # unless an upgrade is really needed.
  if node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=11)?0:1)'; then
    need_node=0; ok "node $(node -v)"
  fi
fi
if [ "$need_node" -eq 1 ]; then
  warn "installing Node 22 LTS (the old app also runs on it)"
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
  ok "node $(node -v)"
fi
if ! command -v pnpm >/dev/null; then
  sudo npm install -g pnpm@11
fi
ok "pnpm $(pnpm -v)"
if ! command -v pm2 >/dev/null; then
  sudo npm install -g pm2
fi
ok "pm2 $(pm2 -v)"

# --- 2. Packages and admin panel ----------------------------------------------------------------
step "Installing packages and building the admin panel"
pnpm install --frozen-lockfile
pnpm --filter @eyelevel/admin build
ok "admin panel built"

# --- 3. Settings file and database --------------------------------------------------------------
step "Settings file (.env)"
if [ ! -f .env ]; then
  cp deploy/env.production.example .env
  chmod 600 .env
  ok "created .env"
fi
setenv() { # setenv KEY VALUE: replace or add a line in .env
  local k="$1" v="$2"
  if grep -q "^$k=" .env; then
    local esc; esc="$(printf '%s' "$v" | sed -e 's/[\/&|]/\\&/g')"
    sed -i "s|^$k=.*|$k=$esc|" .env
  else
    printf '%s=%s\n' "$k" "$v" >> .env
  fi
}
if [ -z "$(getenv MASTER_KEY)" ]; then
  setenv MASTER_KEY "$(openssl rand -base64 32)"
  warn "a new MASTER_KEY was made. Save a copy in a password manager now:  grep MASTER_KEY $ROOT/.env"
fi
# Keep an address that is already set (on the VPS the app moved to interview.theeyelevelstudio.com).
cur="$(getenv APP_URL)"
if [ -z "$cur" ] || [ "$cur" = "https://hire.theeyelevelstudio.com" -a "$DOMAIN" != hire.theeyelevelstudio.com ]; then
  setenv APP_URL "https://$DOMAIN"
elif [ "$cur" != "https://$DOMAIN" ]; then
  warn "keeping APP_URL=$cur (the app's public address); the $DOMAIN steps below only manage that extra name"
fi
setenv PORT "$PORT"
setenv HOST 127.0.0.1

if [ -z "$(getenv DATABASE_URL)" ] || grep -q "PASSWORD@" <<<"$(getenv DATABASE_URL)"; then
  step "PostgreSQL"
  out="$(sudo bash deploy/setup-postgres.sh)" || die "database step stopped (see the message above); no database was changed"
  url="$(printf '%s
' "$out" | grep '^DATABASE_URL=' | cut -d= -f2-)"
  [ -n "$url" ] || die "could not create the database (see the messages above)"
  setenv DATABASE_URL "$url"
  ok "database 'eyelevel_hire' ready (its own user and database)"
else
  ok "database already set in .env"
fi

STORAGE="$(getenv STORAGE_DIR)"; if [ -z "$STORAGE" ] || [ "$STORAGE" = /var/lib/eyelevel/files ]; then STORAGE="$STORAGE_DEFAULT"; setenv STORAGE_DIR "$STORAGE"; fi
sudo mkdir -p "$STORAGE" && sudo chown "$ME" "$STORAGE"
ok "CV folder $STORAGE"

if [ -z "$(getenv GOOGLE_CLIENT_ID)" ]; then
  echo
  echo "   Google sign-in (Gmail + Calendar). Paste the OAuth client ID and secret, or press Enter to add them later"
  echo "   (see deploy/DEPLOY.md section 2; redirect URI: https://$DOMAIN/v1/integrations/google/callback)."
  read -r -p "   GOOGLE_CLIENT_ID: " gid || true
  if [ -n "${gid:-}" ]; then
    read -r -p "   GOOGLE_CLIENT_SECRET: " gsec || true
    setenv GOOGLE_CLIENT_ID "$gid"
    setenv GOOGLE_CLIENT_SECRET "${gsec:-}"
    ok "Google client saved"
  else
    warn "Google skipped: add GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET to .env later, then: pm2 restart deploy/ecosystem.config.cjs --update-env"
  fi
fi

# --- 4. Start (migrations run when the API starts) ----------------------------------------------
step "Starting the API and the worker (PM2)"
if pm2 describe eyelevel-api >/dev/null 2>&1; then
  pm2 restart deploy/ecosystem.config.cjs --update-env
else
  pm2 start deploy/ecosystem.config.cjs
fi
pm2 save
healthy=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then healthy=1; break; fi
  sleep 2
done
[ "$healthy" -eq 1 ] || die "the API did not come up. Look at: pm2 logs eyelevel-api --lines 80"
ok "API is answering on port $PORT"

# --- 5. Owner account and jobs ------------------------------------------------------------------
step "Owner account"
if [ ! -f .seeded ]; then
  read -r -p "   Owner email [akmal@eyelevelstudio.in]: " oe || true
  read -r -p "   Owner name  [Akmal Billekar]: " on || true
  set -a; . ./.env; set +a
  pnpm seed --owner-email "${oe:-akmal@eyelevelstudio.in}" --owner-name "${on:-Akmal Billekar}" --roles scripts/roles.txt
  touch .seeded
  warn "write down the password printed above; change it after the first login"
else
  ok "already done"
fi

# --- 6. Apache and HTTPS ------------------------------------------------------------------------
step "Web address https://$DOMAIN"
if [ ! -f "/etc/apache2/sites-available/$SITE.conf" ]; then
  sed -e "s/hire.theeyelevelstudio.com/$DOMAIN/g" -e "s/127.0.0.1:4310/127.0.0.1:$PORT/g" deploy/apache-hire.conf     | sudo tee "/etc/apache2/sites-available/$SITE.conf" >/dev/null
fi
sudo a2enmod proxy proxy_http headers >/dev/null
sudo a2ensite "$SITE" >/dev/null
# Check the whole Apache config before reloading; if anything is wrong, take our site out again and stop,
# so the other websites keep running exactly as before.
if ! sudo apache2ctl configtest; then
  sudo a2dissite "$SITE" >/dev/null
  die "Apache config test failed; EyeLevel Hire's site was disabled again and Apache was not reloaded."
fi
sudo systemctl reload apache2
ok "Apache forwards $DOMAIN to port $PORT"

server_ip="$(curl -fsS https://api.ipify.org || true)"
dns_ip="$(getent hosts "$DOMAIN" | awk '{print $1}' | head -1 || true)"
if [ -n "$server_ip" ] && [ "$dns_ip" = "$server_ip" ]; then
  if ! command -v certbot >/dev/null; then sudo apt-get install -y certbot python3-certbot-apache; fi
  sudo certbot --apache -d "$DOMAIN" --non-interactive --agree-tos --redirect --register-unsafely-without-email || \
    sudo certbot --apache -d "$DOMAIN" --redirect
  ok "HTTPS certificate installed"
else
  warn "DNS for $DOMAIN points to '${dns_ip:-nothing}', this server is '${server_ip:-unknown}'."
  warn "Add an A record: $DOMAIN -> ${server_ip:-<server IP>}, wait a few minutes, then run this script again for HTTPS."
fi

# --- 7. Nightly backup --------------------------------------------------------------------------
step "Nightly backup"
sudo mkdir -p "$BACKUPS" && sudo chown "$ME" "$BACKUPS" && chmod 700 "$BACKUPS"
BACKUP_DIR="$BACKUPS" bash deploy/backup.sh || die "the test backup failed (see above)"
line="30 2 * * * BACKUP_DIR=$BACKUPS /bin/bash $ROOT/deploy/backup.sh >> \$HOME/eyelevel-backup.log 2>&1"
if crontab -l 2>/dev/null | grep -qF "deploy/backup.sh"; then
  ok "already scheduled"
else
  (crontab -l 2>/dev/null; echo "$line") | crontab -
  ok "scheduled for 02:30 every night"
fi

step "Done"
echo "   Admin panel:  https://$DOMAIN/admin"
echo "   Status:       pm2 status   |   logs: pm2 logs eyelevel-worker --lines 100"
echo "   Emails to candidates are OFF. Next: deploy/DEPLOY.md section 3 (connect Google, Anthropic, ElevenLabs)."
