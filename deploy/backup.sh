#!/usr/bin/env bash
# Nightly backup: the database (pg_dump) and the CV files. Keeps 14 days. Install with crontab -e:
#   30 2 * * * /bin/bash /var/www/eyelevel-hiring/deploy/backup.sh >> /var/log/eyelevel-backup.log 2>&1
# Copy /var/backups/eyelevel-hire somewhere off the server as well (another machine, cloud storage).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${BACKUP_DIR:-/var/backups/eyelevel-hire}"
mkdir -p "$DEST"
DB_URL="$(grep -E '^DATABASE_URL=' "$ROOT/.env" | cut -d= -f2-)"
FILES="$(grep -E '^STORAGE_DIR=' "$ROOT/.env" | cut -d= -f2-)"
STAMP="$(date +%Y-%m-%d_%H%M)"
pg_dump --format=custom --no-owner "$DB_URL" > "$DEST/db_$STAMP.dump"
if [ -n "$FILES" ] && [ -d "$FILES" ]; then tar -czf "$DEST/files_$STAMP.tar.gz" -C "$FILES" .; fi
find "$DEST" -type f -mtime +14 -delete
echo "$(date -Is) backup ok: $DEST/db_$STAMP.dump"
