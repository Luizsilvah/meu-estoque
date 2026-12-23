// POST /api/balcao/desfazer { produto_ids: string[], linhas: number }
// "Desfazer" que aparece logo depois de um lançamento no Balcão. Cancela as
// últimas `linhas` movimentações DESTA pessoa nesses produtos, feitas pelo
// Balcão nos últimos 3 minutos. Quem cancela é a mesma função do Histórico
// (historico_estornar, sem admin: só as próprias), então estoque e validades
// voltam do mesmo jeito. Funciona para quem não tem acesso ao Histórico.
import { createSupabaseAdmin } from '@/app/lib/supabase-admin'
import { exigirPermissao, usuarioLogado } from '@/app/lib/exigirPermissao'
import { comIdempotencia } from '@/app/lib/idempotencia'

const JANELA_MS = 3 * 60_000

export async function POST(request: Request) {
  const user = await usuarioLogado()
  const negado = await exigirPermissao(user, ['balcao', 'lancamento-rapido'])
  if (negado || !user) return negado ?? Response.json({ erro: 'Não autenticado' }, { status: 401 })

  let body: { produto_ids?: unknown; linhas?: unknown }
  try { body = await request.json() } catch {
    return Response.json({ erro: 'Body inválido' }, { status: 400 })
  }
  const ids = Array.isArray(body.produto_ids) ? [...new Set(body.produto_ids.filter((x): x is string => typeof x === 'string'))].slice(0, 50) : []
  const linhas = Math.min(50, Math.max(1, Math.floor(Number(body.linhas) || ids.length)))
  if (ids.length === 0) return Response.json({ erro: 'Nada para desfazer' }, { status: 400 })

  return comIdempotencia(request, 'desfazer-balcao', user.id, async () => {
    const supabase = createSupabaseAdmin({ usuarioId: user.id, origem: 'estorno' })
    const { data: recentes, error } = await supabase
      .from('historico_estoque')
      .select('id, produto_nome')
      .eq('usuario_id', user.id)
      .in('produto_id', ids)
      .in('operacao', ['entrada', 'saida', 'transferencia'])
      .in('origem', ['balcao', 'lancamento-rapido'])
      .is('estornado_em', null)
      .is('estorno_de', null)
      .gte('criado_em', new Date(Date.now() - JANELA_MS).toISOString())
      .order('id', { ascending: false })
      .limit(linhas)
    if (error) return Response.json({ erro: error.message }, { status: 500 })
    if (!recentes?.length) return Response.json({ erro: 'Passou o tempo para desfazer. Peça para um admin corrigir no Histórico.' }, { status: 400 })

    const falhas: string[] = []
    let desfeitos = 0
    for (const h of recentes) {
      const { error: e } = await supabase.rpc('historico_estornar', { p_id: h.id, p_usuario_id: user.id, p_admin: false })
      if (e) falhas.push(`${h.produto_nome ?? 'Produto'}: ${e.message}`)
      else desfeitos++
    }
    if (desfeitos === 0) return Response.json({ erro: falhas[0] ?? 'Não foi possível desfazer' }, { status: 400 })
    return Response.json({ ok: true, desfeitos, falhas })
  })
}
