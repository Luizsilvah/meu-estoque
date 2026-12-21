-- Motivo da alteração no Histórico.
--
-- A conferência agora pergunta "por que mudou?" (texto livre) sempre que a
-- quantidade ou o lugar (principal/cozinha) muda. A rota manda o texto no
-- header x-fluxio-motivo, em base64 (header HTTP só aceita ASCII e o texto tem
-- acento) — ver createSupabaseAdmin em app/lib/supabase-admin.ts.
--
-- O gatilho do estoque lê esse header e grava em historico_estoque.detalhes
-- como {"motivo": "..."}; a tela do Histórico já mostra detalhes.motivo.
--
-- Única mudança em tg_historico_estoque em relação à migração
-- 20261212120000_historico_completo: as 3 linhas marcadas com "motivo".
-- Sem o header (outras telas, SQL Editor), tudo fica como antes.

begin;

create or replace function public.fluxio_motivo()
  returns text
  language plpgsql stable
  set search_path = public
as $$
declare
  h json;
  bruto text;
begin
  begin
    h := nullif(current_setting('request.headers', true), '')::json;
    bruto := h ->> 'x-fluxio-motivo';
    if bruto is null or bruto = '' then
      return null;
    end if;
    return nullif(left(btrim(convert_from(decode(bruto, 'base64'), 'UTF8')), 300), '');
  exception when others then
    return null; -- header inválido nunca impede de gravar
  end;
end;
$$;

revoke all on function public.fluxio_motivo() from public, anon, authenticated;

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

commit;
