-- Validade por lugar (Principal / Cozinha).
--
-- Antes o Fluxio sabia QUANTO tinha na cozinha, mas não DE QUAL validade.
-- Agora cada lote tem o lugar dele (validades.local):
--   'principal' | 'cozinha' | null = lugar não definido (todos os lotes que já
--   existiam: o estoque de hoje fica "sem controle" e vai se ajeitando).
--
-- Regras:
--   * Entrada no principal → lote do principal; na cozinha → lote da cozinha.
--   * Saída do principal escolhe entre os lotes do principal (e os sem lugar);
--     saída da cozinha, entre os da cozinha (e os sem lugar).
--   * Transferência: a pessoa escolhe de quais lotes do lugar de origem leva
--     (p_lotes); os lotes mudam de lugar junto, com o preço de cada um.
--     Sem p_lotes (Correção, app antigo) mexe só na quantidade, como antes.
--   * Nada é escolhido sozinho: a tela sugere o que vence primeiro e avisa se a
--     pessoa pegar outro (ver app/components/ModalLotes.tsx).
--   * Mesmo vencimento + mesmo lugar = um lote só (preço = média ponderada).
--   * Cancelar no Histórico devolve o lote para o mesmo lugar (e com o preço).

begin;

alter table public.validades add column if not exists local text;
alter table public.validades drop constraint if exists validades_local_check;
alter table public.validades add constraint validades_local_check check (local is null or local in ('principal', 'cozinha'));
create index if not exists idx_validades_produto_local on public.validades (produto_id, local, data_validade);

-- ---------------------------------------------------------------- ajudantes de lote
-- Soma num lote (mesmo produto, vencimento e lugar) ou cria um novo.
create or replace function public.fluxio_lote_somar(p_produto_id uuid, p_data date, p_local text, p_qtd integer, p_preco numeric)
  returns void
  language plpgsql
  set search_path = public
as $$
declare
  v_id uuid;
  v_qtd integer;
  v_preco numeric;
begin
  if p_qtd is null or p_qtd <= 0 then
    return;
  end if;
  select v.id, v.quantidade, v.preco_unitario into v_id, v_qtd, v_preco
    from public.validades v
   where v.produto_id = p_produto_id and v.data_validade = p_data and v.local is not distinct from p_local
   order by v.id
   limit 1
   for update;
  if v_id is not null then
    update public.validades
       set quantidade = v_qtd + p_qtd,
           preco_unitario = public.fluxio_preco_mesclado(v_qtd, v_preco, p_qtd, p_preco)
     where id = v_id;
  else
    insert into public.validades (produto_id, data_validade, quantidade, local, preco_unitario)
    values (p_produto_id, p_data, p_qtd, p_local, p_preco);
  end if;
end;
$$;
revoke all on function public.fluxio_lote_somar(uuid, date, text, integer, numeric) from public, anon, authenticated;

-- Tira de um lote. p_local = lugar de onde está saindo: o lote tem que ser
-- desse lugar (ou sem lugar definido). Devolve o lote como era antes.
create or replace function public.fluxio_lote_tirar(p_produto_id uuid, p_validade_id uuid, p_qtd integer, p_local text,
                                                    out data_validade date, out preco numeric)
  language plpgsql
  set search_path = public
as $$
declare
  v_qtd integer;
  v_local text;
begin
  if p_validade_id is null or p_qtd is null or p_qtd <= 0 then
    raise exception 'Lote a remover inválido (validade_id e quantidade > 0 são obrigatórios)' using errcode = 'CNF04';
  end if;
  select v.quantidade, v.local, v.data_validade, v.preco_unitario into v_qtd, v_local, data_validade, preco
    from public.validades v
   where v.id = p_validade_id and v.produto_id = p_produto_id
   for update;
  if not found then
    raise exception 'Lote % não encontrado para este produto', p_validade_id using errcode = 'CNF05';
  end if;
  if p_local is not null and v_local is not null and v_local <> p_local then
    raise exception 'O lote que vence em % está no %, não no %',
      to_char(data_validade, 'DD/MM/YYYY'),
      case v_local when 'cozinha' then 'estoque da cozinha' else 'estoque principal' end,
      case p_local when 'cozinha' then 'estoque da cozinha' else 'estoque principal' end
      using errcode = 'CNF07';
  end if;
  if v_qtd - p_qtd < 0 then
    raise exception 'Quantidade a remover (%) maior que o lote (%)', p_qtd, v_qtd using errcode = 'CNF06';
  elsif v_qtd - p_qtd = 0 then
    delete from public.validades where id = p_validade_id;
  else
    update public.validades set quantidade = v_qtd - p_qtd where id = p_validade_id;
  end if;
end;
$$;
revoke all on function public.fluxio_lote_tirar(uuid, uuid, integer, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- gatilho do histórico (lotes): grava o lugar e o preço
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
     and new.data_validade is not distinct from old.data_validade
     and new.local is not distinct from old.local then
    return new;
  end if;

  v_det := case tg_op
    when 'INSERT' then jsonb_build_object('acao', 'lote_adicionado', 'data_validade', new.data_validade, 'quantidade', new.quantidade,
                                          'local', new.local, 'preco', new.preco_unitario)
    when 'DELETE' then jsonb_build_object('acao', 'lote_removido',   'data_validade', old.data_validade, 'quantidade', old.quantidade,
                                          'local', old.local, 'preco', old.preco_unitario)
    else jsonb_build_object('acao', 'lote_alterado',
                            'data_validade', jsonb_build_array(old.data_validade, new.data_validade),
                            'quantidade',    jsonb_build_array(old.quantidade, new.quantidade),
                            'local',         new.local)
  end;

  select * into ctx from public.fluxio_contexto();
  select p.nome into v_nome from public.produtos p where p.id = v_produto;
  insert into public.historico_estoque (produto_id, produto_nome, operacao, origem, detalhes, usuario_id, usuario_nome)
  values (v_produto, v_nome, 'validade', ctx.origem, v_det, ctx.usuario_id, ctx.usuario_nome);
  return coalesce(new, old);
end;
$$;
revoke all on function public.tg_historico_validade() from public, anon, authenticated;

-- ---------------------------------------------------------------- transferência leva os lotes escolhidos
drop function if exists public.estoque_transferir(uuid, integer, text);

create or replace function public.estoque_transferir(
  p_produto_id uuid,
  p_quantidade integer,
  p_direction text default 'cozinha',
  p_lotes jsonb default null   -- [{validade_id, quantidade}] do lugar de ORIGEM; null = só a quantidade
)
returns table (
  qtd_atual integer,
  qtd_cozinha integer
)
language plpgsql
set search_path = public
as $$
#variable_conflict use_column
declare
  v_atual integer;
  v_cozinha integer;
  v_principal integer;
  v_nova_cozinha integer;
  v_de text := case when p_direction = 'cozinha' then 'principal' else 'cozinha' end;
  v_para text := case when p_direction = 'cozinha' then 'cozinha' else 'principal' end;
  v_controla boolean;
  v_disponivel integer;
  v_soma integer;
  l record;
  t record;
begin
  if p_quantidade is null or p_quantidade <= 0 then
    raise exception 'Quantidade tem que ser maior que zero' using errcode = 'ESTK2';
  end if;

  select e.qtd_atual, e.qtd_cozinha into v_atual, v_cozinha
    from public.estoque e
   where e.produto_id = p_produto_id
   for update;
  if not found then
    raise exception 'Produto não encontrado' using errcode = 'ESTK1';
  end if;

  v_principal := v_atual - v_cozinha;
  if p_direction = 'cozinha' then
    if p_quantidade > v_principal then
      raise exception 'Estoque principal insuficiente. Disponível: %', v_principal using errcode = 'ESTK2';
    end if;
    v_nova_cozinha := v_cozinha + p_quantidade;
  else
    if p_quantidade > v_cozinha then
      raise exception 'Estoque na cozinha insuficiente. Disponível: %', v_cozinha using errcode = 'ESTK2';
    end if;
    v_nova_cozinha := v_cozinha - p_quantidade;
  end if;

  select coalesce(p.controla_validade, true) into v_controla from public.produtos p where p.id = p_produto_id;

  if p_lotes is not null and v_controla then
    select coalesce(sum(v.quantidade), 0) into v_disponivel
      from public.validades v
     where v.produto_id = p_produto_id and (v.local is null or v.local = v_de);
    select coalesce(sum(x.quantidade), 0) into v_soma
      from jsonb_to_recordset(p_lotes) as x(validade_id uuid, quantidade integer);
    if v_soma <> least(p_quantidade, v_disponivel) then
      raise exception 'Os lotes escolhidos somam % mas a transferência tem que levar % dos lotes',
        v_soma, least(p_quantidade, v_disponivel) using errcode = 'MOV03';
    end if;

    for l in select * from jsonb_to_recordset(p_lotes) as x(validade_id uuid, quantidade integer)
    loop
      select * into t from public.fluxio_lote_tirar(p_produto_id, l.validade_id, l.quantidade, v_de);
      perform public.fluxio_lote_somar(p_produto_id, t.data_validade, v_para, l.quantidade, t.preco);
    end loop;
  end if;

  update public.estoque e
     set qtd_cozinha = v_nova_cozinha,
         atualizado_em = now()
   where e.produto_id = p_produto_id;

  return query select v_atual, v_nova_cozinha;
end;
$$;

revoke execute on function public.estoque_transferir(uuid, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.estoque_transferir(uuid, integer, text, jsonb) to service_role;

-- ---------------------------------------------------------------- movimentacao_registrar: lotes no lugar da movimentação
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
  v_local         text;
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

  -- Lugar dos lotes: entrada/saída inteira na cozinha = lotes da cozinha;
  -- inteira no principal = lotes do principal; dividida = lugar não definido.
  v_local := case
    when abs(v_delta_cozinha) = p_quantidade then 'cozinha'
    when v_delta_cozinha = 0 then 'principal'
    else null end;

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
    -- Saída: só contam os lotes deste lugar (e os antigos, sem lugar definido)
    select coalesce(sum(v.quantidade), 0) into v_soma_lotes
      from public.validades v
     where v.produto_id = p_produto_id
       and (v_local is null or v.local is null or v.local = v_local);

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

    perform public.fluxio_lote_somar(p_produto_id, v_add.data_validade, v_local, v_add.quantidade, v_preco);
  end loop;

  for v_rem in select * from jsonb_to_recordset(v_lotes_remover) as x(validade_id uuid, quantidade integer)
  loop
    if v_rem.validade_id is null or v_rem.quantidade is null or v_rem.quantidade <= 0 then
      raise exception 'Lote a remover inválido (validade_id e quantidade > 0 são obrigatórios)' using errcode = 'CNF04';
    end if;

    perform public.fluxio_lote_tirar(p_produto_id, v_rem.validade_id, v_rem.quantidade, v_local);
  end loop;

  return query select v_novo_atual, v_novo_cozinha, v_base;
end;
$$;

revoke execute on function public.movimentacao_registrar(uuid, text, integer, integer, jsonb, jsonb, uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.movimentacao_registrar(uuid, text, integer, integer, jsonb, jsonb, uuid, text, numeric) to service_role;

-- ---------------------------------------------------------------- nota: entra no principal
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
      perform public.fluxio_lote_somar(v_produto_id, v_lote.data_validade, 'principal', v_lote.quantidade, v_preco);
    end loop;
  end if;

  return query select v_produto_id;
end;
$$;

revoke execute on function public.nota_lancar_item(uuid, text, uuid, text, text, numeric, integer, integer, integer, uuid, text, jsonb, numeric) from public, anon, authenticated;
grant execute on function public.nota_lancar_item(uuid, text, uuid, text, text, numeric, integer, integer, integer, uuid, text, jsonb, numeric) to service_role;

-- ---------------------------------------------------------------- conferência: lote novo pode dizer o lugar ({..., "local": "cozinha"})
create or replace function public.conferencia_ajustar(
  p_produto_id uuid,
  p_nova_qtd_atual integer,
  p_nova_qtd_cozinha integer,   -- null = mantém o valor atual
  p_tipo text,                   -- null | 'entrada' | 'saida_uso' | 'descarte_vencido' | 'correcao'
  p_lotes_add jsonb,              -- [{data_validade, quantidade}, ...] — pode ser '[]'
  p_lotes_remover jsonb,          -- [{validade_id, quantidade}, ...] — pode ser '[]'
  p_usuario_id uuid,
  p_usuario_nome text
)
returns table (
  qtd_atual integer,
  qtd_cozinha integer
)
language plpgsql
as $$
#variable_conflict use_column
declare
  v_qtd_atual_antiga   estoque.qtd_atual%type;
  v_qtd_cozinha_antiga estoque.qtd_cozinha%type;
  v_qtd_cozinha_final  estoque.qtd_cozinha%type;
  v_delta              integer;
  v_tipo_mov           text;
  v_controla           boolean;
  v_lotes_add          jsonb;
  v_lotes_remover      jsonb;
  v_add                record;
  v_rem                record;
  v_existente_id        uuid;
  v_existente_qtd        integer;
  v_qtd_lote             integer;
begin
  if p_produto_id is null or p_nova_qtd_atual is null then
    raise exception 'p_produto_id e p_nova_qtd_atual são obrigatórios' using errcode = 'CNF01';
  end if;
  if p_nova_qtd_atual < 0 then
    raise exception 'Quantidade não pode ser negativa' using errcode = 'CNF01';
  end if;
  if p_tipo is not null and p_tipo not in ('entrada', 'saida_uso', 'descarte_vencido', 'correcao') then
    raise exception 'tipo inválido: %', p_tipo using errcode = 'CNF01';
  end if;

  -- Trava a linha de estoque pela duração da transação — evita corrida com
  -- outra conferência/movimentação no mesmo produto ao mesmo tempo.
  select qtd_atual, qtd_cozinha into v_qtd_atual_antiga, v_qtd_cozinha_antiga
    from public.estoque
   where produto_id = p_produto_id
   for update;

  if not found then
    raise exception 'Produto não encontrado no estoque' using errcode = 'CNF02';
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

  v_delta := p_nova_qtd_atual - v_qtd_atual_antiga;
  v_qtd_cozinha_final := coalesce(p_nova_qtd_cozinha, v_qtd_cozinha_antiga);

  if v_qtd_cozinha_final < 0 or v_qtd_cozinha_final > p_nova_qtd_atual then
    raise exception 'Quantidade na cozinha inválida (% de %)', v_qtd_cozinha_final, p_nova_qtd_atual using errcode = 'CNF01';
  end if;

  update public.estoque
     set qtd_atual = p_nova_qtd_atual,
         qtd_cozinha = v_qtd_cozinha_final,
         atualizado_em = now()
   where produto_id = p_produto_id;

  if p_tipo is not null and v_delta <> 0 then
    v_tipo_mov := case when v_delta > 0 then 'entrada' else 'saida' end;
    insert into public.movimentacoes (produto_id, tipo, quantidade, data_hora, usuario_id, usuario_nome, motivo)
    values (p_produto_id, v_tipo_mov, abs(v_delta), now(), p_usuario_id, p_usuario_nome, p_tipo);
  end if;

  for v_add in select * from jsonb_to_recordset(v_lotes_add) as x(data_validade date, quantidade integer, local text)
  loop
    if v_add.data_validade is null or v_add.quantidade is null or v_add.quantidade <= 0 then
      raise exception 'Lote a adicionar inválido (data e quantidade > 0 são obrigatórios)' using errcode = 'CNF04';
    end if;

    if v_add.local is not null and v_add.local not in ('principal', 'cozinha') then
      raise exception 'Lugar do lote inválido: %', v_add.local using errcode = 'CNF04';
    end if;
    perform public.fluxio_lote_somar(p_produto_id, v_add.data_validade, v_add.local, v_add.quantidade, null);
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

  return query select p_nova_qtd_atual::integer, v_qtd_cozinha_final::integer;
end;
$$;

alter function public.conferencia_ajustar(uuid, integer, integer, text, jsonb, jsonb, uuid, text) set search_path = public;
revoke execute on function public.conferencia_ajustar(uuid, integer, integer, text, jsonb, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function public.conferencia_ajustar(uuid, integer, integer, text, jsonb, jsonb, uuid, text) to service_role;

-- ---------------------------------------------------------------- cancelar: devolve o lote para o mesmo lugar e preço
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
      v_ajustes := v_ajustes || jsonb_build_object('data', l.d ->> 'data_validade', 'local', l.d ->> 'local', 'delta', -(l.d ->> 'quantidade')::int);
    elsif l.d ->> 'acao' = 'lote_removido' then
      v_ajustes := v_ajustes || jsonb_build_object('data', l.d ->> 'data_validade', 'local', l.d ->> 'local', 'delta', (l.d ->> 'quantidade')::int, 'preco', l.d -> 'preco');
    elsif l.d ->> 'acao' = 'lote_alterado' then
      if (l.d -> 'data_validade' ->> 0) is not distinct from (l.d -> 'data_validade' ->> 1) then
        v_ajustes := v_ajustes || jsonb_build_object('data', l.d -> 'data_validade' ->> 1, 'local', l.d ->> 'local',
          'delta', (l.d -> 'quantidade' ->> 0)::int - (l.d -> 'quantidade' ->> 1)::int);
      else
        -- mudou o vencimento: devolve ao antigo, tira do novo
        v_ajustes := v_ajustes
          || jsonb_build_object('data', l.d -> 'data_validade' ->> 0, 'local', l.d ->> 'local', 'delta', (l.d -> 'quantidade' ->> 0)::int)
          || jsonb_build_object('data', l.d -> 'data_validade' ->> 1, 'local', l.d ->> 'local', 'delta', -(l.d -> 'quantidade' ->> 1)::int);
      end if;
    end if;
  end loop;

  -- Primeiro tira (para checar se ainda tem), depois devolve
  for a in
    select (x ->> 'data')::date as data, x ->> 'local' as local, sum((x ->> 'delta')::int)::int as delta,
           max((x ->> 'preco')::numeric) as preco
      from jsonb_array_elements(v_ajustes) x
     group by 1, 2
     order by sum((x ->> 'delta')::int)
  loop
    continue when a.delta = 0;
    v_lote_id := null;
    select v.id, v.quantidade into v_lote_id, v_lote_qtd
      from public.validades v
     where v.produto_id = h.produto_id and v.data_validade = a.data
       and v.local is not distinct from a.local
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
        insert into public.validades (produto_id, data_validade, quantidade, local, preco_unitario) values (h.produto_id, a.data, a.delta, a.local, a.preco);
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
