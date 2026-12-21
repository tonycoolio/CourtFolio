#!/usr/bin/env bash
# Runs the Supabase migrations and behavioural tests against a throwaway local Postgres.
# Needs Postgres 15+ server binaries (initdb, pg_ctl) on PATH or in /usr/lib/postgresql/*/bin.
set -euo pipefail
cd "$(dirname "$0")/.."
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
export PATH="$PGBIN:$PATH"
DATA="$(mktemp -d)"
PORT="${PGPORT:-54329}"
RUN=()
if [ "$(id -u)" = "0" ]; then chown -R postgres "$DATA"; RUN=(runuser -u postgres --); fi
cleanup() { "${RUN[@]}" pg_ctl -D "$DATA" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DATA"; }
trap cleanup EXIT
"${RUN[@]}" initdb -D "$DATA" -U postgres -A trust >/dev/null
"${RUN[@]}" pg_ctl -D "$DATA" -o "-p $PORT -k /tmp -c listen_addresses=''" -w start >/dev/null
PSQL=(psql -h /tmp -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -o /dev/null)
"${PSQL[@]}" -f supabase/tests/00_supabase_stub.sql
for f in supabase/migrations/*.sql; do "${PSQL[@]}" -f "$f"; done
"${PSQL[@]}" -f supabase/tests/10_grants_stub.sql
for f in supabase/tests/[2-9]*.sql; do "${PSQL[@]}" -f "$f"; done
