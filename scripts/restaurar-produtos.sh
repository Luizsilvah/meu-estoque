#!/usr/bin/env bash
# Devolve produtos apagados a partir de um backup (scripts/backup.sh).
# 1) abre o backup num Postgres de rascunho  2) gera os INSERTs só desses
# produtos (produtos, estoque, validades, movimentacoes)  3) aplica no banco
# de verdade numa transação, sem sobrescrever nada que já exista, e religa as
# linhas do Histórico que ficaram sem produto.
set -euo pipefail
arquivo="$1"
RASCUNHO="${RASCUNHO:-postgresql://postgres:rascunho@localhost:5433/postgres}"

echo "== Abrindo o backup no rascunho"
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 -d "$arquivo" 3<<<"$BACKUP_SENHA" | gunzip \
  | $PSQL "$RASCUNHO" -q -v ON_ERROR_STOP=0 >/dev/null 2>rascunho-erros.txt || true
echo "(avisos do rascunho: $(wc -l < rascunho-erros.txt) — normais: auth/RLS do Supabase não existem aqui)"

cat > gerar.sql <<'SQL'
\set ON_ERROR_STOP on
create temp table alvo as
select id, nome from public.produtos
where nome in ('Polpa de Abacaxi (DEL)', 'Polpa de Ameixa (DEL)', 'Polpa de Abacaxi(DEL)', 'Polpa de Ameixa(DEL)',
               'Cumbuca 300ml(delete', 'Cumbuca 500ml(del)', 'Melaço de cana(DEL')
   or (nome in ('Guardanapo', 'Cumbuca 300ml') and not exists (select 1 from public.estoque e where e.produto_id = produtos.id));
\echo == Produtos encontrados no backup:
select nome, id from alvo order by nome;
\o restaurar.sql
\pset tuples_only on
\pset format unaligned
select 'insert into public.produtos select * from json_populate_recordset(null::public.produtos, ' || quote_literal(json_agg(p)::text) || ') on conflict (id) do nothing;' from public.produtos p where p.id in (select id from alvo);
select 'insert into public.estoque select * from json_populate_recordset(null::public.estoque, ' || quote_literal(json_agg(e)::text) || ') on conflict (id) do nothing;' from public.estoque e where e.produto_id in (select id from alvo) having count(*) > 0;
select 'insert into public.validades select * from json_populate_recordset(null::public.validades, ' || quote_literal(json_agg(v)::text) || ') on conflict (id) do nothing;' from public.validades v where v.produto_id in (select id from alvo) having count(*) > 0;
select 'insert into public.movimentacoes select * from json_populate_recordset(null::public.movimentacoes, ' || quote_literal(json_agg(m)::text) || ') on conflict (id) do nothing;' from public.movimentacoes m where m.produto_id in (select id from alvo) having count(*) > 0;
select 'update public.historico_estoque set produto_id = ' || quote_literal(id) || ' where produto_id is null and produto_nome = ' || quote_literal(nome) || ';' from alvo;
\o
SQL
$PSQL "$RASCUNHO" -f - < gerar.sql
n=$(grep -c '^insert into public.produtos' restaurar.sql || true)
[ "$n" = 1 ] || { echo "Não achei os produtos no backup — nada foi feito"; exit 1; }

echo "== Aplicando no banco (uma transação só)"
{
  echo '\set ON_ERROR_STOP on'
  echo 'begin;'
  echo "select set_config('request.headers', json_build_object('x-fluxio-usuario', (select id from public.perfis where perfil = 'admin' limit 1), 'x-fluxio-origem', 'restauracao')::text, true);"
  cat restaurar.sql
  echo "select nome, coalesce((select qtd_atual::text from public.estoque e where e.produto_id = p.id), 'sem estoque') as estoque from public.produtos p where p.nome ~* '(\(del|delete|polpa de (abacaxi|ameixa) )' or p.nome in ('Guardanapo','Cumbuca 300ml') order by nome;"
  echo "select count(*) as produtos_total from public.produtos;"
  echo 'commit;'
} | $PSQL "$SUPABASE_DB_URL" -f -
echo "== Pronto"
