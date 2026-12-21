import { createClient } from '@supabase/supabase-js'

// Quem está mexendo e de qual tela. Vai em headers para o banco: os gatilhos do
// histórico (migração 20261212120000_historico_completo) leem
// x-fluxio-usuario / x-fluxio-origem e gravam em historico_estoque.
// Sem contexto (rotas só de leitura), nada muda.
export type ContextoHistorico = {
  usuarioId?: string | null
  origem?: string
  /** Por que mudou (ex.: conferência). Vai em base64 — header só aceita ASCII. */
  motivo?: string | null
}

// Cliente com service role — bypassa RLS e pode criar usuários via auth.admin.*
// NUNCA expor em variáveis NEXT_PUBLIC_ ou código client-side
export function createSupabaseAdmin(contexto?: ContextoHistorico) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !serviceKey) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY não definidas')
  }

  const headers: Record<string, string> = {}
  if (contexto?.usuarioId) headers['x-fluxio-usuario'] = contexto.usuarioId
  if (contexto?.origem) headers['x-fluxio-origem'] = contexto.origem.replace(/[^a-z0-9-]/gi, '').slice(0, 40)
  const motivo = contexto?.motivo?.trim().slice(0, 300)
  if (motivo) headers['x-fluxio-motivo'] = Buffer.from(motivo, 'utf8').toString('base64')

  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers },
  })
}

/**
 * Tela de onde veio a requisição (pelo Referer), para o histórico mostrar
 * "Dar saída" x "Movimentar" mesmo quando as duas usam a mesma rota.
 * Ex.: https://.../saida?x=1 → 'saida'. Sem Referer, usa o padrão.
 */
export function telaDeOrigem(request: Request, padrao: string): string {
  try {
    const ref = request.headers.get('referer')
    if (!ref) return padrao
    const tela = new URL(ref).pathname.split('/').filter(Boolean)[0]
    return tela || padrao
  } catch {
    return padrao
  }
}
