# Backups & Recuperação de Desastres

- **Scripts:** [backup.sh](file:///d:/zapflow/zapflow/infrastructure/backups/backup.sh) e [restore.sh](file:///d:/zapflow/zapflow/infrastructure/backups/restore.sh).
- **Escopo:** PostgreSQL (`pg_dump --format=custom`), sessões isoladas Baileys (`baileys-sessions.tar.gz`) e validação de integridade SHA-256 (`SHA256SUMS`).
- **Objetivos sugeridos:** RPO ≤ 15 minutos (WAL archiving + dumps diários), RTO ≤ 30 minutos.
- **Regra Crítica de Restauração de Sessões WhatsApp:** Sempre interrompa `saas-baileys-worker` antes de restaurar `baileys-sessions.tar.gz` para impedir conexões concorrentes com a mesma chave Signal.
