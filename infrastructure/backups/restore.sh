#!/usr/bin/env bash
set -euo pipefail
# ZapFlow SaaS 360° — Controlled Restore
# IMPORTANT: Stop Baileys workers BEFORE restoring sessions to avoid concurrent socket sessions!
BACKUP_SRC="${1:?Usage: restore.sh <backup_dir>}"

echo "[restore] Verifying SHA-256 integrity..."
(cd "${BACKUP_SRC}" && sha256sum -c SHA256SUMS)

echo "[restore] Restoring PostgreSQL..."
pg_restore --clean --if-exists --no-owner --dbname="${DATABASE_URL}" "${BACKUP_SRC}/postgres.dump"

if [ -f "${BACKUP_SRC}/baileys-sessions.tar.gz" ]; then
  echo "[restore] Restoring Baileys sessions (ensure workers are stopped first!)..."
  mkdir -p "${BAILEYS_SESSIONS_DIR:-/app/data/baileys-sessions}"
  tar -xzf "${BACKUP_SRC}/baileys-sessions.tar.gz" -C "${BAILEYS_SESSIONS_DIR:-/app/data/baileys-sessions}"
fi

echo "[restore] Restore completed cleanly."
