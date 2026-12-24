// GET /api/historico — histórico completo (tabela historico_estoque, gravada por
// gatilhos no banco; ver supabase/migrations/20261212120000_historico_completo.sql).
//
// Filtros (todos opcionais):
//   produto=<uuid>  usuario=<uuid>  operacao=saida,entrada,...  busca=<texto no nome>
//   de=AAAA-MM-DD   ate=AAAA-MM-DD (inclusive)   pagina=0,1,2...  (50 por página)
//   exportar=1 → sem paginação, até 2000 linhas (botão "Baixar Excel")
//
// Mudanças de lote que aconteceram junto de uma mudança de estoque (mesmo txid)
// não viram linha própria: vêm dentro do item, em "lotes".
import { createSupabaseAdmin } from '../../lib/supabase-admin'
import { exigirPermissao, temPermissao, usuarioLogado } from '../../lib/exigirPermissao'

const POR_PAGINA = 50
const MAX_EXPORTAR = 2000 // exportar=1 (exportação): tudo que bate com os filtros, até esse limite, numa resposta só
const OPERACOES = ['entrada', 'saida', 'transferencia', 'ajuste', 'cadastro', 'edicao', 'exclusao', 'validade'] as const
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATA = /^\d{4}-\d{2}-\d{2}$/

type Linha = {
  id: number
  criado_em: string
  txid: number | null
  produto_id: string | null
  produto_nome: string | null
  operacao: string
  origem: string | null
  total_antes: number | null
  total_depois: number | null
  cozinha_antes: number | null
  cozinha_depois: number | null
  detalhes: Record<string, unknown> | null
  usuario_id: string | null
  usuario_nome: string | null
  estornado_em: string | null
  estornado_por_nome: string | null
  estorno_de: number | null
}

const CANCELA_NAO_ADMIN_MS = 24 * 3600_000

// Dia no fuso da loja (UTC-3, sem horário de verão desde 2019).
const inicioDoDia = (d: string) => `${d}T00:00:00-03:00`
function diaSeguinte(d: string) {
  const dt = new Date(`${d}T12:00:00Z`)
  dt.setUTCDate(dt.getUTCDate() + 1)
  return inicioDoDia(dt.toISOString().slice(0, 10))
}

export async function GET(request: Request) {
  const user = await usuarioLogado()
  const negado = await exigirPermissao(user, 'historico')
  if (negado) return negado

  const p = new URL(request.url).searchParams
  const exportar = p.get('exportar') === '1'
  const pagina = exportar ? 0 : Math.max(0, Math.min(1000, Number(p.get('pagina')) || 0))
  const tamanho = exportar ? MAX_EXPORTAR : POR_PAGINA
  const produto = p.get('produto')
  const usuario = p.get('usuario')
  const busca = (p.get('busca') ?? '').trim().slice(0, 60)
  const de = p.get('de')
  const ate = p.get('ate')
  const operacoes = (p.get('operacao') ?? '').split(',').filter((o): o is (typeof OPERACOES)[number] =>
    (OPERACOES as readonly string[]).includes(o))

  const supabase = createSupabaseAdmin()
  let q = supabase
    .from('vw_historico')
    .select('id, criado_em, txid, produto_id, produto_nome, operacao, origem, total_antes, total_depois, cozinha_antes, cozinha_depois, detalhes, usuario_id, usuario_nome, estornado_em, estornado_por_nome, estorno_de')
    .eq('principal', true)
    .order('criado_em', { ascending: false })
    .order('id', { ascending: false })
    .range(pagina * tamanho, pagina * tamanho + tamanho) // 1 a mais para saber se tem próxima

  if (produto && UUID.test(produto)) q = q.eq('produto_id', produto)
  if (usuario && UUID.test(usuario)) q = q.eq('usuario_id', usuario)
  if (operacoes.length) q = q.in('operacao', operacoes)
  if (busca) q = q.ilike('produto_nome', `%${busca.replace(/[%_\\]/g, (c) => `\\${c}`)}%`)
  if (de && DATA.test(de)) q = q.gte('criado_em', inicioDoDia(de))
  if (ate && DATA.test(ate)) q = q.lt('criado_em', diaSeguinte(ate))

  const { data, error } = await q
  if (error) return Response.json({ erro: error.message }, { status: 500 })

  const linhas = (data ?? []) as Linha[]
  const temMais = linhas.length > tamanho
  const itens = linhas.slice(0, tamanho)

  // Lotes que mudaram junto (mesma transação)
  const txids = [...new Set(itens.map((i) => i.txid).filter((t): t is number => t != null))]
  const lotesPorTx = new Map<number, Record<string, unknown>[]>()
  if (txids.length) {
    for (let n = 0; n < txids.length; n += 200) {
      const { data: lotes } = await supabase
        .from('historico_estoque')
        .select('txid, detalhes')
        .eq('operacao', 'validade')
        .in('txid', txids.slice(n, n + 200))
      for (const l of (lotes ?? []) as { txid: number; detalhes: Record<string, unknown> }[]) {
        lotesPorTx.set(l.txid, [...(lotesPorTx.get(l.txid) ?? []), l.detalhes])
      }
    }
  }

  // Preço de custo só para admin
  const admin = user ? await temPermissao(user, 'admin') : false

  const resposta = itens.map((i) => {
    let detalhes = i.detalhes && !admin && 'preco_custo' in i.detalhes
      ? { ...i.detalhes, preco_custo: 'alterado' }
      : i.detalhes
    // Preço pago na entrada também é só para admin
    if (detalhes && !admin && 'preco_unitario' in detalhes) {
      const { preco_unitario: _omitido, ...resto } = detalhes
      void _omitido
      detalhes = Object.keys(resto).length ? resto : null
    }
    // Mesma regra da função historico_estornar (o banco confere de novo)
    const pode_cancelar = !!user
      && ['entrada', 'saida', 'transferencia'].includes(i.operacao)
      && i.total_antes != null && i.total_depois != null && i.txid != null && i.produto_id != null
      && !i.estornado_em && i.estorno_de == null && i.origem !== 'estorno'
      && (admin || (i.usuario_id === user.id && Date.now() - new Date(i.criado_em).getTime() < CANCELA_NAO_ADMIN_MS))
    return {
      ...i,
      detalhes,
      lotes: i.txid != null && i.operacao !== 'validade' ? lotesPorTx.get(i.txid) ?? [] : [],
      pode_cancelar,
    }
  })

  // Lista de pessoas para o filtro (só na 1ª página)
  let pessoas: { id: string; nome: string }[] | undefined
  if (pagina === 0 && !exportar) {
    const { data: perfis } = await supabase.from('perfis').select('id, nome').order('nome')
    pessoas = perfis ?? []
  }

  return Response.json({ itens: resposta, temMais, pessoas }, { headers: { 'Cache-Control': 'no-store' } })
}
