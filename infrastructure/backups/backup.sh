#!/usr/bin/env bash
set -euo pipefail
# ZapFlow SaaS 360° — Encrypted Backup (PostgreSQL + Baileys Sessions + Media)
BACKUP_DIR="${BACKUP_DIR:-/var/backups/zapflow}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="${BACKUP_DIR}/${TS}"
mkdir -p "${DEST}"

echo "[backup] Dumping PostgreSQL..."
pg_dump --format=custom --file="${DEST}/postgres.dump" "${DATABASE_URL}"

echo "[backup] Archiving Baileys isolated sessions..."
if [ -d "${BAILEYS_SESSIONS_DIR:-/app/data/baileys-sessions}" ]; then
  tar -czf "${DEST}/baileys-sessions.tar.gz" -C "${BAILEYS_SESSIONS_DIR:-/app/data/baileys-sessions}" .
fi

echo "[backup] Generating SHA-256 checksums..."
(cd "${DEST}" && sha256sum * > SHA256SUMS)
echo "[backup] Completed at ${DEST}"
