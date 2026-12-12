-- Evitar lançamento duplicado.
--
-- Cada envio das telas de movimentação (saída, entrada, transferência,
-- lançamento rápido e nota) leva uma chave única no header x-idempotency-key
-- (app/lib/envioSeguro.ts). A rota grava a chave aqui ANTES de mexer no
-- estoque (app/lib/idempotencia.ts):
--   * chave nova            → executa e guarda a resposta;
--   * chave já concluída    → devolve a mesma resposta, sem gravar de novo
--                             (internet caiu depois de gravar e a tela reenviou);
--   * chave ainda rodando   → 409 "ainda registrando" (toque duplo).
-- Só respostas de sucesso ficam guardadas; erro apaga a chave para a pessoa
-- poder corrigir e tentar de novo.
--
-- Linhas com mais de 2 dias são apagadas pela própria rota de vez em quando.

begin;

create table if not exists public.requisicoes_idempotentes (
  chave      uuid primary key,
  rota       text not null,
  usuario_id uuid,
  status     integer,          -- null = ainda processando
  resposta   jsonb,
  criado_em  timestamptz not null default now()
);

comment on table public.requisicoes_idempotentes is
  'Chaves de envio já processadas, para não gravar o mesmo lançamento duas vezes. Ver migração 20261212140000.';

create index if not exists idx_requisicoes_idempotentes_criado
  on public.requisicoes_idempotentes (criado_em);

alter table public.requisicoes_idempotentes enable row level security;
revoke all on public.requisicoes_idempotentes from public, anon, authenticated;
grant select, insert, update, delete on public.requisicoes_idempotentes to service_role;

-- Busca rápida do aviso de repetição (mesma pessoa + mesmo produto, últimos minutos)
create index if not exists idx_historico_usuario_produto
  on public.historico_estoque (usuario_id, produto_id, criado_em desc);

commit;

notify pgrst, 'reload schema';
