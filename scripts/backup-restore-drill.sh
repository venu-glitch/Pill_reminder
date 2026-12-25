#!/usr/bin/env bash
# PRD Quality Gate 9: Backup & Restore Drill
# Runs a real pg_dump -> restore into a scratch DB -> verifies row counts & RLS -> cleans up.
set -euo pipefail
umask 077

PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5433}"
PGUSER="${PGUSER:-pillloop_admin}"
PGPASSWORD="${PGPASSWORD:-pillloop_dev_password}"
SOURCE_DB="${SOURCE_DB:-pillloop}"
SCRATCH_DB="pillloop_restore_drill_$(date +%s)"
DUMP_FILE=$(mktemp "/tmp/${SCRATCH_DB}_XXXXXX.sql")
chmod 600 "$DUMP_FILE"

export PGPASSWORD

run_pg_dump() {
  if command -v pg_dump >/dev/null 2>&1; then
    pg_dump -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$SOURCE_DB" --no-owner
  else
    docker compose exec -T postgres pg_dump -U "$PGUSER" -d "$SOURCE_DB" --no-owner
  fi
}

run_psql() {
  local db="$1"
  shift
  if command -v psql >/dev/null 2>&1; then
    psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$db" "$@"
  else
    docker compose exec -T postgres psql -U "$PGUSER" -d "$db" "$@"
  fi
}

cleanup() {
  echo "[backup-drill] 5. Cleaning up scratch DB ${SCRATCH_DB} and dump file..."
  run_psql postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS ${SCRATCH_DB};" >/dev/null 2>&1 || true
  rm -f "$DUMP_FILE"
}
trap cleanup EXIT

echo "[backup-drill] 1. Dumping ${SOURCE_DB}..."
run_pg_dump > "$DUMP_FILE"
DUMP_SIZE=$(wc -c < "$DUMP_FILE")
echo "[backup-drill]    Dump written: ${DUMP_FILE} (${DUMP_SIZE} bytes, mode 0600)"

echo "[backup-drill] 2. Creating scratch database ${SCRATCH_DB}..."
run_psql postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${SCRATCH_DB};" >/dev/null

echo "[backup-drill] 3. Restoring dump into ${SCRATCH_DB}..."
run_psql "$SCRATCH_DB" -v ON_ERROR_STOP=1 < "$DUMP_FILE" >/dev/null

echo "[backup-drill] 4. Verifying row counts & RLS parity between ${SOURCE_DB} and ${SCRATCH_DB}..."
for tbl in tenants users patients schedules consents audit_log; do
  SRC_CNT=$(run_psql "$SOURCE_DB" -tAc "SELECT COUNT(*) FROM ${tbl};" | tr -d '[:space:]')
  RST_CNT=$(run_psql "$SCRATCH_DB" -tAc "SELECT COUNT(*) FROM ${tbl};" | tr -d '[:space:]')
  echo "[backup-drill]    table=${tbl} source=${SRC_CNT} restored=${RST_CNT}"
  if [ "$SRC_CNT" != "$RST_CNT" ]; then
    echo "[backup-drill] FAIL: count mismatch on ${tbl}!"
    exit 1
  fi
done

RLS_FORCED=$(run_psql "$SCRATCH_DB" -tAc "SELECT relforcerowsecurity FROM pg_class WHERE relname = 'patients';" | tr -d '[:space:]')
if [ "$RLS_FORCED" != "t" ]; then
  echo "[backup-drill] FAIL: RLS not forced on restored patients table!"
  exit 1
fi

SAMPLE_TENANT=$(run_psql "$SCRATCH_DB" -tAc "SELECT tenant_id FROM patients LIMIT 1;" | tr -d '[:space:]')
if [ -n "$SAMPLE_TENANT" ]; then
  APP_READ_CNT=$(run_psql "$SCRATCH_DB" -q -v ON_ERROR_STOP=1 -tAc "
    BEGIN;
    SET LOCAL ROLE pillloop_app;
    SELECT set_config('app.current_tenant_id', '${SAMPLE_TENANT}', true);
    SELECT COUNT(*) FROM patients;
    COMMIT;
  " | grep -E '^[0-9]+$' | tail -n 1 | tr -d '[:space:]')
  echo "[backup-drill]    pillloop_app restored tenant (${SAMPLE_TENANT}) read count=${APP_READ_CNT}"
  if ! [[ "$APP_READ_CNT" =~ ^[0-9]+$ ]] || [ "$APP_READ_CNT" -lt 1 ]; then
    echo "[backup-drill] FAIL: pillloop_app cannot read restored patients table!"
    exit 1
  fi
else
  run_psql "$SCRATCH_DB" -q -v ON_ERROR_STOP=1 -tAc "
    BEGIN;
    SET LOCAL ROLE pillloop_app;
    SELECT COUNT(*) FROM patients;
    COMMIT;
  " >/dev/null
  echo "[backup-drill]    pillloop_app restored empty patients table read OK"
fi

echo "[backup-drill] PASS: PRD Quality Gate 9 backup & restore drill verified."
