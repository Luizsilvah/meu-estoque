// POST /api/historico/corrigir { id, produto_id, quantidade, lotes?, motivo? }
// Corrige uma movimentação do histórico: produto errado, quantidade errada ou
// validade errada. É o Cancelar + o lançamento certo, numa transação só
// (função historico_corrigir; ver
// supabase/migrations/20261223120000_corrigir_movimentacao.sql).
// Mesmas regras do Cancelar: admin corrige qualquer uma; os outros só as
// próprias das últimas 24 h. Entrada exige permissão de Movimentação.
import { createSupabaseAdmin } from '@/app/lib/supabase-admin'
import { exigirPermissao, temPermissao, usuarioLogado } from '@/app/lib/exigirPermissao'
import { comIdempotencia } from '@/app/lib/idempotencia'

type Lote = { data_validade: string; quantidade: number }
type Resultado = { novo_id: number | null; produto_nome: string | null; operacao: string }

export async function POST(request: Request) {
  const user = await usuarioLogado()
  const negado = await exigirPermissao(user, 'historico')
  if (negado || !user) return negado ?? Response.json({ erro: 'Não autenticado' }, { status: 401 })

  let body: { id?: unknown; produto_id?: unknown; quantidade?: unknown; lotes?: unknown; motivo?: unknown }
  try { body = await request.json() } catch {
    return Response.json({ erro: 'Body inválido' }, { status: 400 })
  }
  const id = Number(body.id)
  const quantidade = Number(body.quantidade)
  const produtoId = typeof body.produto_id === 'string' ? body.produto_id : ''
  if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ erro: 'id inválido' }, { status: 400 })
  if (!produtoId) return Response.json({ erro: 'Escolha o produto' }, { status: 400 })
  if (!Number.isInteger(quantidade) || quantidade <= 0) return Response.json({ erro: 'Quantidade inválida' }, { status: 400 })

  const lotes: Lote[] = []
  if (Array.isArray(body.lotes)) {
    for (const l of body.lotes as Record<string, unknown>[]) {
      const data = typeof l?.data_validade === 'string' ? l.data_validade : ''
      const q = Number(l?.quantidade)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !Number.isInteger(q) || q <= 0) {
        return Response.json({ erro: 'Validade inválida: confira as datas e as quantidades' }, { status: 400 })
      }
      lotes.push({ data_validade: data, quantidade: q })
    }
  }
  const motivo = typeof body.motivo === 'string' ? body.motivo.trim().slice(0, 300) : ''

  return comIdempotencia(request, 'corrigir', user.id, async () => {
    const admin = await temPermissao(user, 'admin')
    const supabase = createSupabaseAdmin({ usuarioId: user.id, origem: 'correcao' })

    const { data: original } = await supabase.from('historico_estoque').select('operacao').eq('id', id).single()
    if (!original) return Response.json({ erro: 'Movimentação não encontrada' }, { status: 404 })
    if (original.operacao === 'entrada' && !admin && !(await temPermissao(user, 'movimentacao'))) {
      return Response.json({ erro: 'Você não tem permissão para dar entrada' }, { status: 403 })
    }

    const { data: perfil } = await supabase.from('perfis').select('nome').eq('id', user.id).single()

    const { data, error } = await supabase
      .rpc('historico_corrigir', {
        p_id: id,
        p_usuario_id: user.id,
        p_admin: admin,
        p_produto_id: produtoId,
        p_quantidade: quantidade,
        p_lotes_add: original.operacao === 'entrada' ? lotes : [],
        p_usuario_nome: (perfil?.nome as string | undefined) ?? null,
        p_motivo: motivo || null,
      })
      .single<Resultado>()

    if (error || !data) {
      const code = error?.code ?? ''
      const status = code === 'EST01' ? 404 : code === 'EST04' ? 403
        : code.startsWith('EST') || code.startsWith('MOV') || code.startsWith('COR') || code.startsWith('CNF') || code === 'ESTK1' || code === 'P0001' ? 400 : 500
      if (status === 500) console.error('[corrigir]', error?.message)
      return Response.json({ erro: error?.message ?? 'Não foi possível corrigir' }, { status })
    }
    return Response.json({ ok: true, ...data })
  })
}
