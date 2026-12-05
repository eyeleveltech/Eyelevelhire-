#!/usr/bin/env bash
# One-time setup of EyeLevel Hire on the Ubuntu VPS (next to the old interview app, which is not touched).
#
#   sudo mkdir -p /var/www/eyelevel-hiring && sudo chown "$USER" /var/www/eyelevel-hiring
#   git clone -b platform-v2 https://github.com/eyeleveltech/eyelevel-interviews.git /var/www/eyelevel-hiring
#   cd /var/www/eyelevel-hiring && bash deploy/install.sh
#
# Run it as the normal login user that runs PM2 (not as root); it asks for sudo when needed.
# Safe to run again: every step checks what is already done. Emails to candidates stay OFF.
set -euo pipefail

DOMAIN="${DOMAIN:-hire.theeyelevelstudio.com}"
PORT=4000
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

step() { printf '\n\033[1;34m== %s\033[0m\n' "$*"; }
ok()   { printf '\033[32m   ok:\033[0m %s\n' "$*"; }
warn() { printf '\033[33m   note:\033[0m %s\n' "$*"; }
die()  { printf '\033[31m   stop:\033[0m %s\n' "$*"; exit 1; }

[ "$(id -u)" -eq 0 ] && die "run this as your normal user (the one that runs pm2), not root/sudo."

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
getenv() { grep -E "^$1=" .env | head -1 | cut -d= -f2- || true; }

if [ -z "$(getenv MASTER_KEY)" ]; then
  setenv MASTER_KEY "$(openssl rand -base64 32)"
  warn "a new MASTER_KEY was made. Save a copy in a password manager now:  grep MASTER_KEY $ROOT/.env"
fi
setenv APP_URL "https://$DOMAIN"
setenv PORT "$PORT"
setenv HOST 127.0.0.1

if [ -z "$(getenv DATABASE_URL)" ] || grep -q "PASSWORD@" <<<"$(getenv DATABASE_URL)"; then
  step "PostgreSQL"
  url="$(sudo bash deploy/setup-postgres.sh | grep '^DATABASE_URL=' | cut -d= -f2-)"
  [ -n "$url" ] || die "could not create the database (see the messages above)"
  setenv DATABASE_URL "$url"
  ok "database 'eyelevel' ready"
else
  ok "database already set in .env"
fi

STORAGE="$(getenv STORAGE_DIR)"; STORAGE="${STORAGE:-/var/lib/eyelevel/files}"
sudo mkdir -p "$STORAGE" && sudo chown "$USER" "$STORAGE"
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
if [ ! -f /etc/apache2/sites-available/hire.conf ]; then
  sed "s/hire.theeyelevelstudio.com/$DOMAIN/g" deploy/apache-hire.conf | sudo tee /etc/apache2/sites-available/hire.conf >/dev/null
fi
sudo a2enmod proxy proxy_http headers >/dev/null
sudo a2ensite hire >/dev/null
sudo apache2ctl configtest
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
sudo mkdir -p /var/backups/eyelevel && sudo chown "$USER" /var/backups/eyelevel && chmod 700 /var/backups/eyelevel
bash deploy/backup.sh || die "the test backup failed (see above)"
line="30 2 * * * /bin/bash $ROOT/deploy/backup.sh >> \$HOME/eyelevel-backup.log 2>&1"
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
