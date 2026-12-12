-- Cancelar (estornar) uma movimentação pelo Histórico.
--
-- Não apaga nada do histórico: o estorno é uma movimentação nova, contrária,
-- que fica ligada à original (estorno_de) e marca a original como cancelada
-- (estornado_em / estornado_por_nome).
--
-- O que volta:
--   * quantidade: total e cozinha voltam exatamente o que a original mexeu
--     (saída da cozinha volta para a cozinha; transferência volta de lado);
--   * lotes de validade: o que a original tirou volta para o mesmo vencimento;
--     o que a original pôs é tirado de novo;
--   * movimentacoes (relatórios, previsão de compra, "suas saídas de hoje"):
--     a linha da original é apagada, para não contar consumo que não existiu.
--
-- Só entrada, saída e transferência feitas depois do histórico completo
-- (têm saldo antes/depois). Não deixa estoque/lote ficar negativo: se o
-- produto já foi usado depois, avisa em vez de cancelar.
--
-- Quem pode: admin cancela qualquer uma; os outros só as próprias, das
-- últimas 24 horas (a rota passa p_admin; ver app/api/historico/estornar).

begin;

alter table public.historico_estoque
  add column if not exists estornado_em       timestamptz,
  add column if not exists estornado_por      uuid,
  add column if not exists estornado_por_nome text,
  add column if not exists estorno_de         bigint references public.historico_estoque(id) on delete set null;

grant update (estornado_em, estornado_por, estornado_por_nome, estorno_de, origem)
  on public.historico_estoque to service_role;

-- A view usa h.*: recria para trazer as colunas novas
drop view if exists public.vw_historico;
create view public.vw_historico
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

-- ---------------------------------------------------------------- função
create or replace function public.historico_estornar(p_id bigint, p_usuario_id uuid, p_admin boolean)
  returns table(novo_id bigint, produto_nome text, operacao text, qtd_atual integer, qtd_cozinha integer)
  language plpgsql
  set search_path = public
as $$
#variable_conflict use_column
declare
  h            public.historico_estoque%rowtype;
  v_atual      integer;
  v_cozinha    integer;
  v_dt         integer;
  v_dc         integer;
  v_novo_atual integer;
  v_novo_coz   integer;
  v_ajustes    jsonb := '[]'::jsonb;
  l            record;
  a            record;
  v_lote_id    uuid;
  v_lote_qtd   integer;
  v_novo_id    bigint;
  v_nome_quem  text;
begin
  select * into h from public.historico_estoque x where x.id = p_id for update;
  if not found then
    raise exception 'Movimentação não encontrada' using errcode = 'EST01';
  end if;
  if h.operacao not in ('entrada', 'saida', 'transferencia') then
    raise exception 'Só dá para cancelar entrada, saída ou transferência' using errcode = 'EST02';
  end if;
  if h.estorno_de is not null or h.origem = 'estorno' then
    raise exception 'Isso já é um cancelamento' using errcode = 'EST02';
  end if;
  if h.estornado_em is not null then
    raise exception 'Essa movimentação já foi cancelada' using errcode = 'EST03';
  end if;
  if h.total_antes is null or h.total_depois is null or h.txid is null then
    raise exception 'Registro antigo (de antes do histórico completo) não pode ser cancelado' using errcode = 'EST02';
  end if;
  if h.produto_id is null then
    raise exception 'O produto foi excluído' using errcode = 'EST02';
  end if;
  if not coalesce(p_admin, false)
     and (h.usuario_id is distinct from p_usuario_id or h.criado_em < now() - interval '24 hours') then
    raise exception 'Você só pode cancelar as suas movimentações das últimas 24 horas' using errcode = 'EST04';
  end if;

  -- O que volta (o contrário do que a original fez)
  v_dt := h.total_antes - h.total_depois;
  v_dc := coalesce(h.cozinha_antes, 0) - coalesce(h.cozinha_depois, 0);

  select e.qtd_atual, e.qtd_cozinha into v_atual, v_cozinha
    from public.estoque e where e.produto_id = h.produto_id for update;
  if not found then
    raise exception 'Produto não está mais no estoque' using errcode = 'EST01';
  end if;
  v_atual   := coalesce(v_atual, 0);
  v_cozinha := coalesce(v_cozinha, 0);
  v_novo_atual := v_atual + v_dt;
  v_novo_coz   := v_cozinha + v_dc;

  if v_novo_atual < 0 or v_novo_coz < 0 or v_novo_coz > v_novo_atual then
    raise exception 'Não dá para cancelar: o estoque já mudou depois (agora: Principal %, Cozinha %). Faça um ajuste na Conferência.',
      v_atual - v_cozinha, v_cozinha using errcode = 'EST05';
  end if;

  -- Lotes que a original mexeu (mesma transação) → ajustes contrários por vencimento
  for l in
    select x.detalhes as d from public.historico_estoque x
     where x.txid = h.txid and x.operacao = 'validade' and x.produto_id = h.produto_id
  loop
    if l.d ->> 'acao' = 'lote_adicionado' then
      v_ajustes := v_ajustes || jsonb_build_object('data', l.d ->> 'data_validade', 'delta', -(l.d ->> 'quantidade')::int);
    elsif l.d ->> 'acao' = 'lote_removido' then
      v_ajustes := v_ajustes || jsonb_build_object('data', l.d ->> 'data_validade', 'delta', (l.d ->> 'quantidade')::int);
    elsif l.d ->> 'acao' = 'lote_alterado' then
      if (l.d -> 'data_validade' ->> 0) is not distinct from (l.d -> 'data_validade' ->> 1) then
        v_ajustes := v_ajustes || jsonb_build_object('data', l.d -> 'data_validade' ->> 1,
          'delta', (l.d -> 'quantidade' ->> 0)::int - (l.d -> 'quantidade' ->> 1)::int);
      else
        -- mudou o vencimento: devolve ao antigo, tira do novo
        v_ajustes := v_ajustes
          || jsonb_build_object('data', l.d -> 'data_validade' ->> 0, 'delta', (l.d -> 'quantidade' ->> 0)::int)
          || jsonb_build_object('data', l.d -> 'data_validade' ->> 1, 'delta', -(l.d -> 'quantidade' ->> 1)::int);
      end if;
    end if;
  end loop;

  -- Primeiro tira (para checar se ainda tem), depois devolve
  for a in
    select (x ->> 'data')::date as data, sum((x ->> 'delta')::int)::int as delta
      from jsonb_array_elements(v_ajustes) x
     group by 1
     order by sum((x ->> 'delta')::int)
  loop
    continue when a.delta = 0;
    v_lote_id := null;
    select v.id, v.quantidade into v_lote_id, v_lote_qtd
      from public.validades v
     where v.produto_id = h.produto_id and v.data_validade = a.data
     order by v.quantidade desc
     limit 1
     for update;

    if a.delta < 0 then
      if v_lote_id is null or v_lote_qtd < -a.delta then
        raise exception 'Não dá para cancelar: o lote que vence em % já foi usado. Faça um ajuste na Conferência.',
          to_char(a.data, 'DD/MM/YYYY') using errcode = 'EST05';
      elsif v_lote_qtd = -a.delta then
        delete from public.validades where id = v_lote_id;
      else
        update public.validades set quantidade = v_lote_qtd + a.delta where id = v_lote_id;
      end if;
    else
      if v_lote_id is null then
        insert into public.validades (produto_id, data_validade, quantidade) values (h.produto_id, a.data, a.delta);
      else
        update public.validades set quantidade = v_lote_qtd + a.delta where id = v_lote_id;
      end if;
    end if;
  end loop;

  -- Quantidade (o gatilho grava a linha nova no histórico)
  update public.estoque e
     set qtd_atual = v_novo_atual, qtd_cozinha = v_novo_coz, atualizado_em = now()
   where e.produto_id = h.produto_id;

  -- Liga a linha nova (e os lotes desta transação) ao cancelamento
  update public.historico_estoque x
     set origem = 'estorno',
         estorno_de = case when x.operacao <> 'validade' then h.id end
   where x.txid = txid_current() and x.produto_id = h.produto_id and x.id <> h.id;

  select x.id into v_novo_id from public.historico_estoque x
   where x.txid = txid_current() and x.estorno_de = h.id
   order by x.id desc limit 1;

  select p.nome into v_nome_quem from public.perfis p where p.id = p_usuario_id;
  update public.historico_estoque x
     set estornado_em = now(), estornado_por = p_usuario_id, estornado_por_nome = v_nome_quem
   where x.id = h.id;

  -- Relatórios / previsão de compra: a movimentação original deixa de contar
  if h.operacao in ('entrada', 'saida') then
    delete from public.movimentacoes m
     where m.ctid = (select m2.ctid from public.movimentacoes m2
                      where m2.produto_id = h.produto_id
                        and m2.tipo = h.operacao
                        and m2.quantidade = abs(v_dt)
                        and m2.data_hora = h.criado_em
                      limit 1);
  end if;

  return query select v_novo_id, h.produto_nome, h.operacao, v_novo_atual, v_novo_coz;
end;
$$;

revoke all on function public.historico_estornar(bigint, uuid, boolean) from public, anon, authenticated;
grant execute on function public.historico_estornar(bigint, uuid, boolean) to service_role;

commit;

notify pgrst, 'reload schema';
