#!/usr/bin/env bash
# Backup do banco do Fluxio (schema public: estoque, produtos, histórico...).
#
# Gera backup-AAAA-MM-DD.sql.gz.gpg: dump SQL compactado e CRIPTOGRAFADO com
# senha (AES256). O repositório é público, então o arquivo nunca sai daqui sem
# criptografia.
#
# Variáveis:
#   SUPABASE_DB_URL  string de conexão do Supabase (Connect → Session pooler)
#   BACKUP_SENHA     senha do arquivo — guarde fora do GitHub também!
#   PG_DUMP          (opcional) comando do pg_dump; padrão: pg_dump
#
# Para restaurar (num banco vazio ou num projeto novo do Supabase):
#   gpg -d backup-AAAA-MM-DD.sql.gz.gpg | gunzip | psql "STRING_DE_CONEXAO"
set -euo pipefail

: "${SUPABASE_DB_URL:?Falta o secret SUPABASE_DB_URL}"
: "${BACKUP_SENHA:?Falta o secret BACKUP_SENHA}"
PG_DUMP="${PG_DUMP:-pg_dump}"

arquivo="backup-$(date -u +%F).sql.gz.gpg"

# pipefail: se o pg_dump falhar no meio, o script falha (não salva backup pela metade)
$PG_DUMP "$SUPABASE_DB_URL" --schema=public --no-owner --no-privileges --quote-all-identifiers \
  | gzip -9 \
  | gpg --batch --yes --symmetric --cipher-algo AES256 --pinentry-mode loopback \
        --passphrase-fd 3 -o "$arquivo" 3<<<"$BACKUP_SENHA"

# Confere: o arquivo abre com a senha e tem tabela de estoque dentro.
# grep -c lê até o fim (grep -q pararia no 1º achado e quebraria o pipe,
# o que com pipefail parece erro em banco grande).
tabelas=$(gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -d "$arquivo" 3<<<"$BACKUP_SENHA" \
  | gunzip | grep -c 'CREATE TABLE "public"."estoque"' || true)
if [ "${tabelas:-0}" -lt 1 ]; then
  echo "Backup gerado mas não passou na conferência" >&2
  exit 1
fi

echo "Backup ok: $arquivo ($(du -h "$arquivo" | cut -f1))"
echo "arquivo=$arquivo" >> "${GITHUB_OUTPUT:-/dev/null}"
