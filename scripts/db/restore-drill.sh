#!/usr/bin/env sh
# Restore drill (COM-36): dump a database, restore it into a fresh Postgres 18, prove the copy
# is complete. Runs in CI on every PR and by hand against staging/production dumps.
#
#   SOURCE_URL=postgres://user:pass@host:5432/db   database to dump (or DUMP_FILE to skip the dump)
#   DUMP_FILE=./backup.dump                        existing pg_dump -Fc file (optional)
#   NETWORK=<docker network>                       when SOURCE host is a container name (CI)
#   API_IMAGE=complete-athlete-api:ci              when set, starts the API against the copy and checks /health
#   PG_IMAGE=postgres:18-alpine
#
# Exit 0 only when: restore succeeds, row counts match per table (when dumped here),
# and the API (when given) reports database ok with the migration ledger intact.
set -eu

PG_IMAGE="${PG_IMAGE:-postgres:18-alpine}"
NETWORK="${NETWORK:-}"
RESTORED="restore-drill-db-$$"
DUMP="${DUMP_FILE:-/tmp/restore-drill-$$.dump}"
TABLES="users athletes exercises skill_ladders program_templates assessments program_assignments workouts exercise_sets cardio_logs pain_reports body_logs"
netflag=""
[ -n "$NETWORK" ] && netflag="--network $NETWORK"

cleanup() {
  docker rm -f "$RESTORED" restore-drill-api-$$ >/dev/null 2>&1 || true
  [ -z "${DUMP_FILE:-}" ] && rm -f "$DUMP"
}
trap cleanup EXIT

started=$(date +%s)

if [ -z "${DUMP_FILE:-}" ]; then
  : "${SOURCE_URL:?SOURCE_URL or DUMP_FILE is required}"
  echo "1/4 dumping source (custom format, compressed)"
  # shellcheck disable=SC2086
  docker run --rm $netflag "$PG_IMAGE" pg_dump --format=custom --no-owner --no-privileges "$SOURCE_URL" > "$DUMP"
  echo "    dump: $(wc -c < "$DUMP") bytes"
else
  echo "1/4 using dump $DUMP"
fi

echo "2/4 starting a fresh Postgres 18"
# shellcheck disable=SC2086
docker run -d --name "$RESTORED" $netflag -e POSTGRES_PASSWORD=restore -e POSTGRES_DB=restored "$PG_IMAGE" >/dev/null
# `pg_isready` answers for the image's bootstrap server too, which runs on the socket while the
# real database is still being created — and then pg_restore fails with `database "restored" does
# not exist`. Asking for the database over TCP is the first moment the real server is up (COM-55).
i=0
until docker exec "$RESTORED" psql -h 127.0.0.1 -U postgres -d restored -tAc 'select 1' >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -gt 60 ] && { echo "postgres did not start"; exit 1; }; sleep 1
done

echo "3/4 restoring"
docker exec -i "$RESTORED" pg_restore --username=postgres --dbname=restored --no-owner --no-privileges --exit-on-error < "$DUMP"

echo "4/4 verifying"
count() { docker exec "$RESTORED" psql -U postgres -d restored -tAc "select count(*) from $1"; }
if [ -z "${DUMP_FILE:-}" ]; then
  # shellcheck disable=SC2086
  src_count() { docker run --rm $netflag "$PG_IMAGE" psql -tAc "select count(*) from $1" "$SOURCE_URL"; }
  for t in $TABLES; do
    a=$(src_count "$t"); b=$(count "$t")
    printf '    %-20s source=%-6s restored=%s\n' "$t" "$a" "$b"
    [ "$a" = "$b" ] || { echo "row count mismatch in $t"; exit 1; }
  done
else
  for t in $TABLES; do printf '    %-20s restored=%s\n' "$t" "$(count "$t")"; done
fi
migrations=$(docker exec "$RESTORED" psql -U postgres -d restored -tAc "select count(*) from drizzle.__drizzle_migrations")
echo "    migration ledger: $migrations applied"
[ "$migrations" -ge 1 ] || { echo "migration ledger missing: the dump did not include schema drizzle"; exit 1; }

if [ -n "${API_IMAGE:-}" ]; then
  [ -n "$NETWORK" ] || { echo "API_IMAGE needs NETWORK so the API can reach $RESTORED"; exit 1; }
  echo "    starting API against the restored copy"
  docker run -d --name "restore-drill-api-$$" --network "$NETWORK" -e NODE_ENV=production \
    -e JWT_SECRET="restore-drill-only-secret-0123456789abcdef0123456789" \
    -e DATABASE_URL="postgres://postgres:restore@$RESTORED:5432/restored" "$API_IMAGE" >/dev/null
  i=0
  until docker exec "restore-drill-api-$$" node -e "fetch('http://127.0.0.1:3000/health').then(r=>r.json()).then(j=>process.exit(j.database==='ok'?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; do
    i=$((i + 1)); [ "$i" -gt 30 ] && { docker logs "restore-drill-api-$$"; echo "API not healthy on restored copy"; exit 1; }; sleep 1
  done
  echo "    /health: database ok on the restored copy"
  echo "    seed:load on the copy must change nothing:"
  docker exec "restore-drill-api-$$" node dist/cli/seed-load.js | tee /tmp/restore-drill-seed-$$.json
  grep -q '"inserted":0,"updated":0' /tmp/restore-drill-seed-$$.json || { echo "restored content differs from seed"; exit 1; }
  rm -f /tmp/restore-drill-seed-$$.json
fi

echo "restore drill OK in $(( $(date +%s) - started )) s"
