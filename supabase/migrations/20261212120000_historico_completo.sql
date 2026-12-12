-- Histórico completo do estoque.
--
-- Ideia: em vez de cada função/rota gravar o próprio histórico (e algum caminho
-- escapar, como a transferência e a edição de produto escapavam), gatilhos nas
-- tabelas estoque, produtos e validades gravam TODA mudança em
-- historico_estoque, com o antes e o depois.
--
-- Quem fez e de qual tela: as rotas da API mandam os headers
--   x-fluxio-usuario: <uuid do usuário>
--   x-fluxio-origem:  <tela/rota, ex. 'saida', 'transferencia'>
-- (ver createSupabaseAdmin em app/lib/supabase-admin.ts). O PostgREST expõe os
-- headers da requisição em current_setting('request.headers'), e os gatilhos
-- rodam na mesma transação, então leem dali. Sem header (ex.: SQL Editor), o
-- registro fica sem usuário — mas continua registrado.
--
-- Mudanças que acontecem juntas (ex.: uma saída que mexe no estoque e baixa um
-- lote de validade) ficam com o mesmo txid, para a tela agrupar.

begin;

-- ---------------------------------------------------------------- tabela
create table if not exists public.historico_estoque (
  id             bigint generated always as identity primary key,
  criado_em      timestamptz not null default now(),
  txid           bigint default txid_current(),
  produto_id     uuid references public.produtos(id) on delete set null,
  produto_nome   text,
  operacao       text not null,   -- entrada | saida | transferencia | ajuste | cadastro | edicao | exclusao | validade
  origem         text,            -- tela/rota que fez (saida, movimentacao, transferencia, conferencia, nota, lancamento-rapido, produto, validades, importado...)
  total_antes    integer,
  total_depois   integer,
  cozinha_antes  integer,
  cozinha_depois integer,
  detalhes       jsonb,
  usuario_id     uuid,
  usuario_nome   text
);

comment on table public.historico_estoque is
  'Toda mudança de estoque/produto/validade, com antes e depois. Gravada por gatilhos; ver migração 20261212120000.';

create index if not exists idx_historico_criado      on public.historico_estoque (criado_em desc, id desc);
create index if not exists idx_historico_produto     on public.historico_estoque (produto_id, criado_em desc);
create index if not exists idx_historico_usuario     on public.historico_estoque (usuario_id, criado_em desc);
create index if not exists idx_historico_txid        on public.historico_estoque (txid);

alter table public.historico_estoque enable row level security;
revoke all on public.historico_estoque from public, anon, authenticated;
grant select, insert on public.historico_estoque to service_role;

-- ---------------------------------------------------------------- contexto (quem/onde)
create or replace function public.fluxio_contexto(out usuario_id uuid, out usuario_nome text, out origem text)
  language plpgsql stable
  set search_path = public
as $$
declare
  h json;
begin
  begin
    h := nullif(current_setting('request.headers', true), '')::json;
  exception when others then
    h := null;
  end;
  begin
    usuario_id := (h ->> 'x-fluxio-usuario')::uuid;
  exception when others then
    usuario_id := null;
  end;
  origem := left(h ->> 'x-fluxio-origem', 40);
  if usuario_id is not null then
    select p.nome into usuario_nome from public.perfis p where p.id = usuario_id;
  end if;
end;
$$;

revoke all on function public.fluxio_contexto() from public, anon, authenticated;

-- ---------------------------------------------------------------- gatilho: estoque
create or replace function public.tg_historico_estoque()
  returns trigger
  language plpgsql
  set search_path = public
as $$
declare
  ctx record;
  v_produto uuid := coalesce(new.produto_id, old.produto_id);
  v_nome text;
  v_op text;
  v_det jsonb := '{}'::jsonb;
begin
  select * into ctx from public.fluxio_contexto();
  select p.nome into v_nome from public.produtos p where p.id = v_produto;

  if tg_op = 'INSERT' then
    insert into public.historico_estoque
      (produto_id, produto_nome, operacao, origem, total_antes, total_depois, cozinha_antes, cozinha_depois, detalhes, usuario_id, usuario_nome)
    values
      (v_produto, v_nome, 'cadastro', ctx.origem, null, coalesce(new.qtd_atual, 0), null, coalesce(new.qtd_cozinha, 0),
       jsonb_build_object('qtd_base', new.qtd_base, 'qtd_max', new.qtd_max), ctx.usuario_id, ctx.usuario_nome);
    return new;
  end if;

  if tg_op = 'DELETE' then
    insert into public.historico_estoque
      (produto_id, produto_nome, operacao, origem, total_antes, total_depois, cozinha_antes, cozinha_depois, usuario_id, usuario_nome)
    values
      (v_produto, v_nome, 'exclusao', ctx.origem, coalesce(old.qtd_atual, 0), null, coalesce(old.qtd_cozinha, 0), null,
       ctx.usuario_id, ctx.usuario_nome);
    return old;
  end if;

  -- UPDATE
  if new.qtd_base is distinct from old.qtd_base then
    v_det := v_det || jsonb_build_object('qtd_base', jsonb_build_array(old.qtd_base, new.qtd_base));
  end if;
  if new.qtd_max is distinct from old.qtd_max then
    v_det := v_det || jsonb_build_object('qtd_max', jsonb_build_array(old.qtd_max, new.qtd_max));
  end if;

  if new.qtd_atual is distinct from old.qtd_atual or new.qtd_cozinha is distinct from old.qtd_cozinha then
    if coalesce(new.qtd_atual, 0) = coalesce(old.qtd_atual, 0) then
      v_op := 'transferencia';
    elsif ctx.origem = 'conferencia' then
      v_op := 'ajuste';
    elsif coalesce(new.qtd_atual, 0) > coalesce(old.qtd_atual, 0) then
      v_op := 'entrada';
    else
      v_op := 'saida';
    end if;
  elsif v_det <> '{}'::jsonb then
    v_op := 'edicao';
  else
    return new; -- só atualizado_em ou outra coluna sem interesse
  end if;

  insert into public.historico_estoque
    (produto_id, produto_nome, operacao, origem, total_antes, total_depois, cozinha_antes, cozinha_depois, detalhes, usuario_id, usuario_nome)
  values
    (v_produto, v_nome, v_op, ctx.origem,
     coalesce(old.qtd_atual, 0), coalesce(new.qtd_atual, 0), coalesce(old.qtd_cozinha, 0), coalesce(new.qtd_cozinha, 0),
     nullif(v_det, '{}'::jsonb), ctx.usuario_id, ctx.usuario_nome);
  return new;
end;
$$;

drop trigger if exists trg_historico_estoque on public.estoque;
create trigger trg_historico_estoque
  after insert or update or delete on public.estoque
  for each row execute function public.tg_historico_estoque();

-- ---------------------------------------------------------------- gatilho: produtos (edição)
create or replace function public.tg_historico_produto()
  returns trigger
  language plpgsql
  set search_path = public
as $$
declare
  ctx record;
  v_det jsonb := '{}'::jsonb;
  v_fornecedor_antes text;
  v_fornecedor_depois text;
begin
  if new.nome is distinct from old.nome then
    v_det := v_det || jsonb_build_object('nome', jsonb_build_array(old.nome, new.nome));
  end if;
  if new.codigo_barras is distinct from old.codigo_barras then
    v_det := v_det || jsonb_build_object('codigo_barras', jsonb_build_array(old.codigo_barras, new.codigo_barras));
  end if;
  if new.unidade is distinct from old.unidade then
    v_det := v_det || jsonb_build_object('unidade', jsonb_build_array(old.unidade, new.unidade));
  end if;
  if new.preco_custo is distinct from old.preco_custo then
    v_det := v_det || jsonb_build_object('preco_custo', jsonb_build_array(old.preco_custo, new.preco_custo));
  end if;
  if new.controla_validade is distinct from old.controla_validade then
    v_det := v_det || jsonb_build_object('controla_validade', jsonb_build_array(old.controla_validade, new.controla_validade));
  end if;
  if new.foto_url is distinct from old.foto_url then
    v_det := v_det || jsonb_build_object('foto', 'alterada');
  end if;
  if new.fornecedor_id is distinct from old.fornecedor_id then
    select f.nome into v_fornecedor_antes  from public.fornecedores f where f.id = old.fornecedor_id;
    select f.nome into v_fornecedor_depois from public.fornecedores f where f.id = new.fornecedor_id;
    v_det := v_det || jsonb_build_object('fornecedor', jsonb_build_array(v_fornecedor_antes, v_fornecedor_depois));
  end if;

  if v_det = '{}'::jsonb then
    return new;
  end if;

  select * into ctx from public.fluxio_contexto();
  insert into public.historico_estoque (produto_id, produto_nome, operacao, origem, detalhes, usuario_id, usuario_nome)
  values (new.id, new.nome, 'edicao', ctx.origem, v_det, ctx.usuario_id, ctx.usuario_nome);
  return new;
end;
$$;

drop trigger if exists trg_historico_produto on public.produtos;
create trigger trg_historico_produto
  after update on public.produtos
  for each row execute function public.tg_historico_produto();

-- ---------------------------------------------------------------- gatilho: validades (lotes)
create or replace function public.tg_historico_validade()
  returns trigger
  language plpgsql
  set search_path = public
as $$
declare
  ctx record;
  v_produto uuid := coalesce(new.produto_id, old.produto_id);
  v_nome text;
  v_det jsonb;
begin
  if tg_op = 'UPDATE'
     and new.quantidade is not distinct from old.quantidade
     and new.data_validade is not distinct from old.data_validade then
    return new;
  end if;

  v_det := case tg_op
    when 'INSERT' then jsonb_build_object('acao', 'lote_adicionado', 'data_validade', new.data_validade, 'quantidade', new.quantidade)
    when 'DELETE' then jsonb_build_object('acao', 'lote_removido',   'data_validade', old.data_validade, 'quantidade', old.quantidade)
    else jsonb_build_object('acao', 'lote_alterado',
                            'data_validade', jsonb_build_array(old.data_validade, new.data_validade),
                            'quantidade',    jsonb_build_array(old.quantidade, new.quantidade))
  end;

  select * into ctx from public.fluxio_contexto();
  select p.nome into v_nome from public.produtos p where p.id = v_produto;
  insert into public.historico_estoque (produto_id, produto_nome, operacao, origem, detalhes, usuario_id, usuario_nome)
  values (v_produto, v_nome, 'validade', ctx.origem, v_det, ctx.usuario_id, ctx.usuario_nome);
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_historico_validade on public.validades;
create trigger trg_historico_validade
  after insert or update or delete on public.validades
  for each row execute function public.tg_historico_validade();

revoke all on function public.tg_historico_estoque()  from public, anon, authenticated;
revoke all on function public.tg_historico_produto()  from public, anon, authenticated;
revoke all on function public.tg_historico_validade() from public, anon, authenticated;

-- ---------------------------------------------------------------- view para a tela
-- "principal" = linha que aparece na lista. Uma mudança de lote que veio junto de
-- uma mudança de estoque (mesmo txid) fica só no detalhe dela.
create or replace view public.vw_historico
  with (security_invoker = on)
as
select h.*,
       (h.operacao <> 'validade'
        or h.txid is null
        or not exists (select 1 from public.historico_estoque h2
                        where h2.txid = h.txid and h2.operacao <> 'validade')) as principal
  from public.historico_estoque h;

revoke all on public.vw_historico from public, anon, authenticated;
grant select on public.vw_historico to service_role;

-- ---------------------------------------------------------------- importar o que já existe
-- As movimentações antigas entram como estão (sem antes/depois, que não foram guardados).
insert into public.historico_estoque
  (criado_em, txid, produto_id, produto_nome, operacao, origem, detalhes, usuario_id, usuario_nome)
select m.data_hora, null, m.produto_id, p.nome, m.tipo, 'importado',
       jsonb_strip_nulls(jsonb_build_object('quantidade', m.quantidade, 'motivo', m.motivo)),
       m.usuario_id, m.usuario_nome
  from public.movimentacoes m
  left join public.produtos p on p.id = m.produto_id
 where not exists (select 1 from public.historico_estoque h where h.origem = 'importado');

-- ---------------------------------------------------------------- segurança
-- Funções que mexem no estoque não podem ser chamadas pela chave pública do app
-- (anon/authenticated). As rotas da API usam a service role, que continua podendo.
revoke execute on function public.estoque_aplicar_movimentacao(uuid, integer, integer) from public, anon, authenticated;
revoke execute on function public.estoque_transferir(uuid, integer, text)            from public, anon, authenticated;
revoke execute on function public.estoque_zerar_tudo()                               from public, anon, authenticated;
drop function if exists public.estoque_zerar_tudo_teste();
drop function if exists public.estoque_zerar_tudo_teste2();

-- Upload de imagem do chat (existia no projeto antigo e não veio na migração).
do $$
begin
  if not exists (select 1 from pg_policies
                  where schemaname = 'storage' and tablename = 'objects' and policyname = 'allow uploads 1tf88_0') then
    create policy "allow uploads 1tf88_0" on storage.objects
      for insert to authenticated with check (bucket_id = 'chat');
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
