#!/usr/bin/env bash
# Creates EyeLevel Hire's own PostgreSQL user and database (installs PostgreSQL only if it is missing).
# Prints the DATABASE_URL for .env. Usage: sudo bash deploy/setup-postgres.sh
#
# Shared servers: this never changes anything that already exists. If the user or the database
# "eyelevel_hire" is already there it stops, so no other app's database or password is touched.
set -euo pipefail
NAME="${DB_NAME:-eyelevel_hire}"
[[ "$NAME" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "bad DB_NAME"; exit 1; }

if ! command -v psql >/dev/null; then
  apt-get update && apt-get install -y postgresql
fi

if [ -n "$(sudo -u postgres psql -Atc "SELECT 1 FROM pg_roles WHERE rolname = '$NAME'")" ] || \
   [ -n "$(sudo -u postgres psql -Atc "SELECT 1 FROM pg_database WHERE datname = '$NAME'")" ]; then
  echo "STOP: a PostgreSQL user or database called '$NAME' already exists. Nothing was changed." >&2
  echo "If it is EyeLevel Hire's own from an earlier run, put its DATABASE_URL in .env by hand." >&2
  exit 3
fi

PASS="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-28)"
sudo -u postgres psql -v ON_ERROR_STOP=1 -q -c "CREATE ROLE $NAME LOGIN PASSWORD '$PASS'"
sudo -u postgres createdb -O "$NAME" "$NAME"
echo
echo "Put this line in .env (it is shown only now):"
echo "DATABASE_URL=postgres://$NAME:$PASS@127.0.0.1:5432/$NAME"
