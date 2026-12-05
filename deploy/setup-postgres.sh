#!/usr/bin/env bash
# Installs PostgreSQL (if missing) and creates the database and its user. Prints the DATABASE_URL for .env.
# Usage: sudo bash deploy/setup-postgres.sh
set -euo pipefail
if ! command -v psql >/dev/null; then
  apt-get update && apt-get install -y postgresql
fi
PASS="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-28)"
sudo -u postgres psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'eyelevel') THEN
    CREATE ROLE eyelevel LOGIN PASSWORD '$PASS';
  ELSE
    ALTER ROLE eyelevel PASSWORD '$PASS';
  END IF;
END \$\$;
SQL
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname = 'eyelevel'" | grep -q 1 || sudo -u postgres createdb -O eyelevel eyelevel
echo
echo "Put this line in .env (it is shown only now):"
echo "DATABASE_URL=postgres://eyelevel:$PASS@127.0.0.1:5432/eyelevel"
