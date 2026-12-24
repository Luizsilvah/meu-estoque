-- Preço por lote e histórico de preços.
--
-- O que muda:
-- 1. validades.preco_unitario: quanto custou cada unidade daquele lote. Duas
--    compras com a MESMA validade viram um lote só e o preço vira a média
--    ponderada. Validades diferentes = lotes separados, cada um com seu preço
--    (a saída tira pela validade, FEFO, e o custo vai junto com o lote).
-- 2. estoque.custo_medio: média ponderada das entradas com preço (é o custo
--    dos produtos sem validade e o "custo médio" de todos).
-- 3. precos_historico: toda mudança de produtos.preco_custo vira uma linha
--    (antes → depois, data da compra, origem). A tela Preços lê daqui.
-- 4. movimentacao_registrar e nota_lancar_item ganham p_preco_unitario
--    (opcional, default null — sem preço tudo funciona como antes). A
--    assinatura antiga é removida para o PostgREST não ficar em dúvida.
-- 5. O gatilho do histórico grava detalhes.preco_unitario nas entradas com
--    preço; a Correção reaproveita o preço da original.
--
-- O estoque que já existe fica com o preço de custo atual do produto.

begin;

alter table public.validades add column if not exists preco_unitario numeric(12,4);
alter table public.estoque   add column if not exists custo_medio    numeric(12,4);

-- ---------------------------------------------------------------- histórico de preços
create table if not exists public.precos_historico (
  id             bigint generated always as identity primary key,
  produto_id     uuid not null references public.produtos(id) on delete cascade,
  preco_anterior numeric(12,4),
  preco_novo     numeric(12,4),
  data_ref       date not null default current_date,  -- data da compra (nota) ou da mudança
  origem         text,
  fornecedor     text,
  usuario_id     uuid,
  usuario_nome   text,
  criado_em      timestamptz not null default now()
);
create index if not exists precos_historico_produto_idx on public.precos_historico (produto_id, data_ref desc);
create index if not exists precos_historico_data_idx on public.precos_historico (data_ref desc);
alter table public.precos_historico enable row level security;
revoke all on table public.precos_historico from anon, authenticated;

create or replace function public.tg_precos_historico()
  returns trigger
  language plpgsql
  set search_path = public
as $$
declare
  ctx record;
begin
  if new.preco_custo is not distinct from old.preco_custo then
    return new;
  end if;
  select * into ctx from public.fluxio_contexto();
  insert into public.precos_historico (produto_id, preco_anterior, preco_novo, data_ref, origem, usuario_id, usuario_nome)
  values (new.id, old.preco_custo, new.preco_custo, coalesce(new.preco_custo_data, current_date), ctx.origem, ctx.usuario_id, ctx.usuario_nome);
  return new;
end;
$$;
revoke all on function public.tg_precos_historico() from public, anon, authenticated;

drop trigger if exists trg_precos_historico on public.produtos;
create trigger trg_precos_historico
  after update of preco_custo on public.produtos
  for each row execute function public.tg_precos_historico();

-- ---------------------------------------------------------------- ajudantes
-- Média ponderada de dois montes; sem preço de um lado, fica o do outro.
create or replace function public.fluxio_preco_mesclado(q1 integer, p1 numeric, q2 integer, p2 numeric)
  returns numeric
  language sql immutable
  set search_path = public
as $$
  select case
    when p1 is null then p2
    when p2 is null then p1
    when coalesce(q1, 0) + coalesce(q2, 0) <= 0 then p2
    else round((q1 * p1 + q2 * p2) / (q1 + q2), 4)
  end
$$;
revoke all on function public.fluxio_preco_mesclado(integer, numeric, integer, numeric) from public, anon, authenticated;

-- Custo médio depois de uma entrada com preço. O que já tinha e não tem custo
-- médio entra pelo preço de custo do produto (ou some, se nem isso tiver).
create or replace function public.fluxio_custo_entrada(p_produto_id uuid, p_qtd_antes integer, p_qtd integer, p_preco numeric)
  returns void
  language plpgsql
  set search_path = public
as $$
declare
  v_medio numeric;
begin
  if p_preco is null or p_qtd is null or p_qtd <= 0 then
    return;
  end if;
  select coalesce(e.custo_medio, p.preco_custo) into v_medio
    from public.estoque e join public.produtos p on p.id = e.produto_id
   where e.produto_id = p_produto_id;
  update public.estoque
     set custo_medio = case when coalesce(p_qtd_antes, 0) <= 0 then p_preco
                            else public.fluxio_preco_mesclado(p_qtd_antes, v_medio, p_qtd, p_preco) end
   where produto_id = p_produto_id;
end;
$$;
revoke all on function public.fluxio_custo_entrada(uuid, integer, integer, numeric) from public, anon, authenticated;

-- ---------------------------------------------------------------- gatilho do histórico (estoque)
-- Igual a 20261221120000_motivo_no_historico, mais as linhas marcadas "preço".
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
  v_motivo text := public.fluxio_motivo(); -- motivo
  v_preco text := nullif(current_setting('fluxio.preco_unitario', true), ''); -- preço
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

  if v_preco is not null and v_op = 'entrada' then -- preço
    v_det := v_det || jsonb_build_object('preco_unitario', v_preco::numeric); -- preço
  end if;

  if v_motivo is not null then -- motivo
    v_det := v_det || jsonb_build_object('motivo', v_motivo); -- motivo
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

revoke all on function public.tg_historico_estoque() from public, anon, authenticated;

-- ---------------------------------------------------------------- movimentacao_registrar (+ p_preco_unitario)
drop function if exists public.movimentacao_registrar(uuid, text, integer, integer, jsonb, jsonb, uuid, text);

create or replace function public.movimentacao_registrar(
  p_produto_id uuid,
  p_tipo text,
  p_quantidade integer,
  p_delta_cozinha integer,
  p_lotes_add jsonb,
  p_lotes_remover jsonb,
  p_usuario_id uuid,
  p_usuario_nome text,
  p_preco_unitario numeric default null
)
returns table (
  qtd_atual estoque.qtd_atual%type,
  qtd_cozinha estoque.qtd_cozinha%type,
  qtd_base estoque.qtd_base%type
)
language plpgsql
as $$
#variable_conflict use_column
declare
  v_delta_cozinha integer := coalesce(p_delta_cozinha, 0);
  v_controla      boolean;
  v_lotes_add     jsonb;
  v_lotes_remover jsonb;
  v_atual         estoque.qtd_atual%type;
  v_cozinha       estoque.qtd_cozinha%type;
  v_novo_atual    estoque.qtd_atual%type;
  v_novo_cozinha  estoque.qtd_cozinha%type;
  v_base          estoque.qtd_base%type;
  v_soma_lotes    integer;
  v_soma_add      integer;
  v_soma_rem      integer;
  v_esperado      integer;
  v_add           record;
  v_rem           record;
  v_existente_id  uuid;
  v_existente_qtd integer;
  v_qtd_lote      integer;
  v_preco         numeric := case when p_tipo = 'entrada' then p_preco_unitario end;
  v_existente_preco numeric;
begin
  if p_produto_id is null or p_quantidade is null then
    raise exception 'p_produto_id e p_quantidade são obrigatórios' using errcode = 'MOV01';
  end if;
  if p_tipo is null or p_tipo not in ('entrada', 'saida') then
    raise exception 'tipo inválido: %', p_tipo using errcode = 'MOV01';
  end if;
  if p_preco_unitario is not null and p_preco_unitario <= 0 then
    raise exception 'Preço tem que ser maior que zero (ou deixe em branco)' using errcode = 'MOV01';
  end if;
  if p_quantidade <= 0 then
    raise exception 'Quantidade tem que ser maior que zero' using errcode = 'MOV01';
  end if;
  if (p_tipo = 'entrada' and (v_delta_cozinha < 0 or v_delta_cozinha > p_quantidade))
     or (p_tipo = 'saida' and (v_delta_cozinha > 0 or -v_delta_cozinha > p_quantidade)) then
    raise exception 'Quantidade da cozinha inválida (%) para % de %', v_delta_cozinha, p_tipo, p_quantidade using errcode = 'MOV01';
  end if;

  -- Produto sem controle de validade: os lotes recebidos são ignorados.
  select p.controla_validade into v_controla
    from public.produtos p
   where p.id = p_produto_id;
  v_controla := coalesce(v_controla, true);

  if v_controla then
    v_lotes_add     := coalesce(p_lotes_add, '[]'::jsonb);
    v_lotes_remover := coalesce(p_lotes_remover, '[]'::jsonb);
  else
    v_lotes_add     := '[]'::jsonb;
    v_lotes_remover := '[]'::jsonb;
  end if;

  if p_tipo = 'entrada' and jsonb_array_length(v_lotes_remover) > 0 then
    raise exception 'Entrada não remove lotes' using errcode = 'MOV03';
  end if;
  if p_tipo = 'saida' and jsonb_array_length(v_lotes_add) > 0 then
    raise exception 'Saída não adiciona lotes' using errcode = 'MOV03';
  end if;

  -- Trava a linha de estoque pela transação inteira (estoque_aplicar_movimentacao,
  -- abaixo, trava de novo a mesma linha — na mesma transação isso é no-op).
  select e.qtd_atual, e.qtd_cozinha into v_atual, v_cozinha
    from public.estoque e
   where e.produto_id = p_produto_id
   for update;

  if not found then
    raise exception 'Produto não encontrado no estoque' using errcode = 'ESTK1';
  end if;

  -- Saída nunca deixa negativo: a parte do principal não passa do principal,
  -- a parte da cozinha não passa da cozinha.
  if p_tipo = 'saida' then
    if -v_delta_cozinha > v_cozinha then
      raise exception 'Estoque na cozinha insuficiente. Disponível: %', v_cozinha using errcode = 'MOV02';
    end if;
    if p_quantidade + v_delta_cozinha > v_atual - v_cozinha then
      raise exception 'Estoque principal insuficiente. Disponível: %', greatest(0, v_atual - v_cozinha) using errcode = 'MOV02';
    end if;
  end if;

  -- Conferência da soma dos lotes contra a quantidade movimentada
  -- (só para produto que controla validade).
  if v_controla then
    select coalesce(sum(v.quantidade), 0) into v_soma_lotes
      from public.validades v
     where v.produto_id = p_produto_id;

    select coalesce(sum(x.quantidade), 0) into v_soma_add
      from jsonb_to_recordset(v_lotes_add) as x(data_validade date, quantidade integer);
    select coalesce(sum(x.quantidade), 0) into v_soma_rem
      from jsonb_to_recordset(v_lotes_remover) as x(validade_id uuid, quantidade integer);

    if p_tipo = 'entrada' then
      -- Toda entrada informa a validade de todas as unidades, mesmo que o
      -- produto ainda não tenha nenhum lote cadastrado.
      if v_soma_add = 0 then
        raise exception 'Informe a validade das % unidades', p_quantidade using errcode = 'MOV03';
      end if;
      if v_soma_add <> p_quantidade then
        raise exception 'Os lotes somam % mas a entrada é de %', v_soma_add, p_quantidade using errcode = 'MOV03';
      end if;
    else
      v_esperado := least(p_quantidade, v_soma_lotes);
      if v_soma_rem <> v_esperado then
        raise exception 'Os lotes escolhidos somam % mas a saída tem que tirar % dos lotes', v_soma_rem, v_esperado using errcode = 'MOV03';
      end if;
    end if;
  end if;

  -- Preço desta entrada: custo médio + vai junto para o histórico (gatilho lê fluxio.preco_unitario)
  if v_preco is not null then
    perform public.fluxio_custo_entrada(p_produto_id, v_atual, p_quantidade, v_preco);
    perform set_config('fluxio.preco_unitario', v_preco::text, true);
  end if;

  -- Quantidade: reaproveita a função atômica já existente.
  select r.qtd_atual, r.qtd_cozinha, r.qtd_base into v_novo_atual, v_novo_cozinha, v_base
    from public.estoque_aplicar_movimentacao(
      p_produto_id,
      case when p_tipo = 'entrada' then p_quantidade else -p_quantidade end,
      v_delta_cozinha
    ) r;

  perform set_config('fluxio.preco_unitario', '', true);

  insert into public.movimentacoes (produto_id, tipo, quantidade, data_hora, usuario_id, usuario_nome, motivo)
  values (p_produto_id, p_tipo, p_quantidade, now(), p_usuario_id, p_usuario_nome, null);

  -- Lotes: mesmas regras e erros de conferencia_ajustar ('[]' sem controle de validade).
  for v_add in select * from jsonb_to_recordset(v_lotes_add) as x(data_validade date, quantidade integer)
  loop
    if v_add.data_validade is null or v_add.quantidade is null or v_add.quantidade <= 0 then
      raise exception 'Lote a adicionar inválido (data e quantidade > 0 são obrigatórios)' using errcode = 'CNF04';
    end if;

    v_existente_id := null;
    select id, quantidade, preco_unitario into v_existente_id, v_existente_qtd, v_existente_preco
      from public.validades
     where produto_id = p_produto_id and data_validade = v_add.data_validade
     for update;

    if v_existente_id is not null then
      update public.validades
         set quantidade = v_existente_qtd + v_add.quantidade,
             preco_unitario = public.fluxio_preco_mesclado(v_existente_qtd, v_existente_preco, v_add.quantidade, v_preco)
       where id = v_existente_id;
    else
      insert into public.validades (produto_id, data_validade, quantidade, preco_unitario)
      values (p_produto_id, v_add.data_validade, v_add.quantidade, v_preco);
    end if;
  end loop;

  for v_rem in select * from jsonb_to_recordset(v_lotes_remover) as x(validade_id uuid, quantidade integer)
  loop
    if v_rem.validade_id is null or v_rem.quantidade is null or v_rem.quantidade <= 0 then
      raise exception 'Lote a remover inválido (validade_id e quantidade > 0 são obrigatórios)' using errcode = 'CNF04';
    end if;

    select quantidade into v_qtd_lote
      from public.validades
     where id = v_rem.validade_id and produto_id = p_produto_id
     for update;

    if not found then
      raise exception 'Lote % não encontrado para este produto', v_rem.validade_id using errcode = 'CNF05';
    end if;

    if v_qtd_lote - v_rem.quantidade < 0 then
      raise exception 'Quantidade a remover (%) maior que o lote (%)', v_rem.quantidade, v_qtd_lote using errcode = 'CNF06';
    elsif v_qtd_lote - v_rem.quantidade = 0 then
      delete from public.validades where id = v_rem.validade_id;
    else
      update public.validades set quantidade = v_qtd_lote - v_rem.quantidade where id = v_rem.validade_id;
    end if;
  end loop;

  return query select v_novo_atual, v_novo_cozinha, v_base;
end;
$$;

alter function public.movimentacao_registrar(uuid, text, integer, integer, jsonb, jsonb, uuid, text, numeric)
  set search_path = public;

revoke execute on function public.movimentacao_registrar(uuid, text, integer, integer, jsonb, jsonb, uuid, text, numeric)
  from public, anon, authenticated;
grant execute on function public.movimentacao_registrar(uuid, text, integer, integer, jsonb, jsonb, uuid, text, numeric)
  to service_role;


-- ---------------------------------------------------------------- nota_lancar_item (+ p_preco_unitario)
drop function if exists public.nota_lancar_item(uuid, text, uuid, text, text, numeric, integer, integer, integer, uuid, text, jsonb);

create or replace function public.nota_lancar_item(
  p_produto_id uuid,              -- null quando o item cria um produto novo
  p_novo_nome text,
  p_novo_fornecedor_id uuid,
  p_novo_unidade text,
  p_novo_codigo_barras text,
  p_novo_preco_custo numeric,
  p_novo_qtd_base integer,
  p_novo_qtd_max integer,
  p_quantidade integer,
  p_usuario_id uuid,
  p_usuario_nome text,
  p_lotes jsonb,                  -- [{ "data_validade": "YYYY-MM-DD", "quantidade": n }, ...] já mesclado por data (mesma lógica de hoje, calculada no Node)
  p_preco_unitario numeric default null  -- preço desta compra (por unidade do Fluxio); null = sem preço
)
returns table (produto_id uuid)
language plpgsql
as $$
#variable_conflict use_column
declare
  v_produto_id uuid := p_produto_id;
  v_controla boolean;
  v_lotes jsonb := coalesce(p_lotes, '[]'::jsonb);
  v_soma_lotes integer;
  v_lote record;
  v_existente_id uuid;
  v_existente_qtd integer;
  v_existente_preco numeric;
  v_preco numeric := case when p_preco_unitario > 0 then p_preco_unitario end;
  v_qtd_antes integer;
begin
  -- 0. Validade obrigatória: produto existente lê controla_validade; produto
  --    novo nasce com o default da coluna (true).
  if v_produto_id is not null then
    select p.controla_validade into v_controla
      from public.produtos p
     where p.id = v_produto_id;
  end if;
  v_controla := coalesce(v_controla, true);

  if v_controla then
    for v_lote in select * from jsonb_to_recordset(v_lotes) as x(data_validade date, quantidade integer)
    loop
      if v_lote.data_validade is null or v_lote.quantidade is null or v_lote.quantidade <= 0 then
        raise exception 'Lote inválido (data e quantidade > 0 são obrigatórios)' using errcode = 'NOT01';
      end if;
    end loop;

    select coalesce(sum(x.quantidade), 0) into v_soma_lotes
      from jsonb_to_recordset(v_lotes) as x(data_validade date, quantidade integer);

    if v_soma_lotes = 0 then
      raise exception 'Informe a validade das % unidades', p_quantidade using errcode = 'NOT01';
    end if;
    if v_soma_lotes <> p_quantidade then
      raise exception 'As validades somam % mas a entrada é de % unidades', v_soma_lotes, p_quantidade using errcode = 'NOT01';
    end if;
  end if;

  -- 1. Resolve o produto_id — cria o produto (e a linha de estoque zerada) se for novo
  if v_produto_id is null then
    insert into public.produtos (nome, fornecedor_id, unidade, codigo_barras, preco_custo)
    values (p_novo_nome, p_novo_fornecedor_id, p_novo_unidade, p_novo_codigo_barras, p_novo_preco_custo)
    returning id into v_produto_id;

    insert into public.estoque (produto_id, qtd_atual, qtd_base, qtd_max)
    values (v_produto_id, 0, coalesce(p_novo_qtd_base, 0), coalesce(p_novo_qtd_max, 0));
  end if;

  -- Preço desta compra: custo médio + vai junto para o histórico
  if v_preco is not null then
    select e.qtd_atual into v_qtd_antes from public.estoque e where e.produto_id = v_produto_id for update;
    perform public.fluxio_custo_entrada(v_produto_id, coalesce(v_qtd_antes, 0), p_quantidade, v_preco);
    perform set_config('fluxio.preco_unitario', v_preco::text, true);
  end if;

  -- 2. Registra a movimentação de entrada no histórico
  insert into public.movimentacoes (produto_id, tipo, quantidade, data_hora, usuario_id, usuario_nome)
  values (v_produto_id, 'entrada', p_quantidade, now(), p_usuario_id, p_usuario_nome);

  -- 3. Aplica o delta no estoque de forma atômica — reaproveita a função que já
  --    existe (mesma trava de linha via FOR UPDATE) em vez de duplicar a lógica
  perform public.estoque_aplicar_movimentacao(v_produto_id, p_quantidade, 0);
  perform set_config('fluxio.preco_unitario', '', true);

  -- 4. Grava os lotes de validade: soma na data já existente, senão insere
  --    (mesma regra de app/api/nota/lancar/route.ts). FOR UPDATE trava a linha
  --    enquanto dura a transação, então dois itens da mesma nota citando o
  --    mesmo produto não causam corrida (o segundo espera o primeiro terminar).
  --    Produto sem controle de validade: os lotes recebidos são ignorados.
  if v_controla then
    for v_lote in select * from jsonb_to_recordset(v_lotes) as x(data_validade date, quantidade integer)
    loop
      v_existente_id := null;
      select id, quantidade, preco_unitario into v_existente_id, v_existente_qtd, v_existente_preco
        from public.validades
       where produto_id = v_produto_id and data_validade = v_lote.data_validade
       for update;

      if v_existente_id is not null then
        update public.validades
           set quantidade = v_existente_qtd + v_lote.quantidade,
               preco_unitario = public.fluxio_preco_mesclado(v_existente_qtd, v_existente_preco, v_lote.quantidade, v_preco)
         where id = v_existente_id;
      else
        insert into public.validades (produto_id, data_validade, quantidade, preco_unitario)
        values (v_produto_id, v_lote.data_validade, v_lote.quantidade, v_preco);
      end if;
    end loop;
  end if;

  return query select v_produto_id;
end;
$$;

alter function public.nota_lancar_item(uuid, text, uuid, text, text, numeric, integer, integer, integer, uuid, text, jsonb, numeric)
  set search_path = public;

grant execute on function public.nota_lancar_item(uuid, text, uuid, text, text, numeric, integer, integer, integer, uuid, text, jsonb, numeric) to service_role;
revoke execute on function public.nota_lancar_item(uuid, text, uuid, text, text, numeric, integer, integer, integer, uuid, text, jsonb, numeric) from public, anon, authenticated;

-- ---------------------------------------------------------------- historico_corrigir: entrada corrigida mantém o preço
create or replace function public.historico_corrigir(
  p_id          bigint,
  p_usuario_id  uuid,
  p_admin       boolean,
  p_produto_id  uuid,
  p_quantidade  integer,
  p_lotes_add   jsonb,
  p_usuario_nome text,
  p_motivo      text
)
  returns table(novo_id bigint, produto_nome text, operacao text)
  language plpgsql
  set search_path = public
as $$
#variable_conflict use_column
declare
  h          public.historico_estoque%rowtype;
  v_dt       integer;
  v_dc       integer;
  v_cozinha  boolean;
  v_dir      text;
  v_marca    bigint;
  v_restante integer;
  v_remover  jsonb := '[]'::jsonb;
  l          record;
  v_novo_id  bigint;
  v_nome     text;
begin
  if p_produto_id is null or p_quantidade is null or p_quantidade <= 0 then
    raise exception 'Escolha o produto e uma quantidade maior que zero' using errcode = 'COR01';
  end if;

  select * into h from public.historico_estoque x where x.id = p_id;
  if not found then
    raise exception 'Movimentação não encontrada' using errcode = 'EST01';
  end if;

  v_dt := coalesce(h.total_depois, 0) - coalesce(h.total_antes, 0);
  v_dc := coalesce(h.cozinha_depois, 0) - coalesce(h.cozinha_antes, 0);
  -- Entrada/saída feita na cozinha: a cozinha mudou o mesmo tanto que o total
  v_cozinha := v_dt <> 0 and v_dc = v_dt;
  v_dir := case when v_dc > 0 then 'cozinha' else 'principal' end;

  -- 1) Desfaz a original (valida tudo: permissão, já cancelada, estoque usado depois...)
  perform 1 from public.historico_estornar(p_id, p_usuario_id, p_admin);

  select coalesce(max(x.id), 0) into v_marca from public.historico_estoque x;

  -- 2) Lança o certo
  if h.operacao = 'entrada' then
    perform 1 from public.movimentacao_registrar(
      p_produto_id, 'entrada', p_quantidade,
      case when v_cozinha then p_quantidade else 0 end,
      coalesce(p_lotes_add, '[]'::jsonb), '[]'::jsonb, p_usuario_id, p_usuario_nome,
      nullif(h.detalhes ->> 'preco_unitario', '')::numeric); -- mesmo preço da original

  elsif h.operacao = 'saida' then
    -- Validades mais antigas primeiro (só até o que existe em lote)
    v_restante := p_quantidade;
    for l in
      select v.id, v.quantidade from public.validades v
       where v.produto_id = p_produto_id and v.quantidade > 0
       order by v.data_validade, v.id
    loop
      exit when v_restante <= 0;
      v_remover := v_remover || jsonb_build_object('validade_id', l.id, 'quantidade', least(l.quantidade, v_restante));
      v_restante := v_restante - least(l.quantidade, v_restante);
    end loop;

    perform 1 from public.movimentacao_registrar(
      p_produto_id, 'saida', p_quantidade,
      case when v_cozinha then -p_quantidade else 0 end,
      '[]'::jsonb, v_remover, p_usuario_id, p_usuario_nome);

  elsif h.operacao = 'transferencia' then
    perform 1 from public.estoque_transferir(p_produto_id, p_quantidade, v_dir);
  end if;

  -- 3) Marca as linhas novas como correção da original
  update public.historico_estoque x
     set origem = 'correcao',
         detalhes = coalesce(x.detalhes, '{}'::jsonb)
                    || jsonb_build_object('corrige', p_id)
                    || case when nullif(trim(coalesce(p_motivo, '')), '') is not null
                            then jsonb_build_object('motivo', left(trim(p_motivo), 300)) else '{}'::jsonb end
   where x.txid = txid_current() and x.id > v_marca;

  select x.id, x.produto_nome into v_novo_id, v_nome from public.historico_estoque x
   where x.txid = txid_current() and x.id > v_marca and x.operacao <> 'validade'
   order by x.id desc limit 1;

  return query select v_novo_id, v_nome, h.operacao;
end;
$$;

revoke all on function public.historico_corrigir(bigint, uuid, boolean, uuid, integer, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.historico_corrigir(bigint, uuid, boolean, uuid, integer, jsonb, text, text) to service_role;

-- ---------------------------------------------------------------- estoque que já existe = preço atual
update public.validades v set preco_unitario = p.preco_custo
  from public.produtos p where p.id = v.produto_id and v.preco_unitario is null and p.preco_custo is not null;
update public.estoque e set custo_medio = p.preco_custo
  from public.produtos p where p.id = e.produto_id and e.custo_medio is null and p.preco_custo is not null;

commit;

notify pgrst, 'reload schema';
