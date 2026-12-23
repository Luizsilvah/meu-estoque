-- Corrigir uma movimentação pelo Histórico ("lancei 10 Avelã, era Aveia";
-- "pus a validade errada").
--
-- É o Cancelar (historico_estornar) + um lançamento novo, certo, na MESMA
-- transação: ou dá tudo certo, ou nada muda. A original fica marcada como
-- cancelada e a nova aparece com origem 'correcao' e detalhes.corrige = id.
--
-- O lugar (Principal/Cozinha) é o mesmo da original:
--   entrada/saída na cozinha continua na cozinha; transferência continua no
--   mesmo sentido. Saída tira das validades mais antigas primeiro (FEFO).
-- Quem pode: as mesmas regras do Cancelar (admin qualquer uma; os outros só
-- as próprias das últimas 24 h).

begin;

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
      coalesce(p_lotes_add, '[]'::jsonb), '[]'::jsonb, p_usuario_id, p_usuario_nome);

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

commit;

notify pgrst, 'reload schema';
