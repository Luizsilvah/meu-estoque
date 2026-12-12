// POST /api/historico/estornar { id } — cancela uma movimentação do histórico.
// Tudo acontece na função historico_estornar (1 transação; ver
// supabase/migrations/20261212160000_estornar_movimentacao.sql): volta a
// quantidade e os lotes, marca a original como cancelada e grava o
// cancelamento no histórico. Admin cancela qualquer uma; os outros só as
// próprias das últimas 24 h.
import { createSupabaseAdmin } from '@/app/lib/supabase-admin'
import { exigirPermissao, temPermissao, usuarioLogado } from '@/app/lib/exigirPermissao'
import { comIdempotencia } from '@/app/lib/idempotencia'

type Resultado = { novo_id: number | null; produto_nome: string | null; operacao: string; qtd_atual: number; qtd_cozinha: number }

export async function POST(request: Request) {
  const user = await usuarioLogado()
  const negado = await exigirPermissao(user, 'historico')
  if (negado || !user) return negado ?? Response.json({ erro: 'Não autenticado' }, { status: 401 })

  let body: { id?: unknown }
  try { body = await request.json() } catch {
    return Response.json({ erro: 'Body inválido' }, { status: 400 })
  }
  const id = Number(body.id)
  if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ erro: 'id inválido' }, { status: 400 })

  return comIdempotencia(request, 'estornar', user.id, async () => {
    const admin = await temPermissao(user, 'admin')
    const supabase = createSupabaseAdmin({ usuarioId: user.id, origem: 'estorno' })
    const { data, error } = await supabase
      .rpc('historico_estornar', { p_id: id, p_usuario_id: user.id, p_admin: admin })
      .single<Resultado>()

    if (error || !data) {
      const code = error?.code ?? ''
      const status = code === 'EST01' ? 404 : code === 'EST04' ? 403 : code.startsWith('EST') ? 400 : 500
      if (status === 500) console.error('[estornar]', error?.message)
      return Response.json({ erro: error?.message ?? 'Não foi possível cancelar' }, { status })
    }
    return Response.json({ ok: true, ...data })
  })
}
