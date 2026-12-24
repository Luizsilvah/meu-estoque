// GET /api/precos — histórico de preços de custo (tela Preços). Só admin.
//   ?dias=90            só as mudanças com data da compra nos últimos N dias (0 = tudo)
//   ?produto_id=uuid    um produto: lotes com o preço de cada um, custo médio e as mudanças
// Fonte: precos_historico (gatilho em produtos.preco_custo) — ver
// supabase/migrations/20261224120000_preco_por_lote.sql.
import { createSupabaseAdmin } from '@/app/lib/supabase-admin'
import { exigirPermissao, usuarioLogado } from '@/app/lib/exigirPermissao'

export type MudancaPreco = {
  id: number
  produto_id: string
  produto: string
  unidade: string | null
  fornecedor: string | null
  preco_anterior: number | null
  preco_novo: number | null
  data_ref: string
  origem: string | null
}

export type CustoProduto = {
  produto_id: string
  preco_custo: number | null
  custo_medio: number | null
  qtd_atual: number
  controla_validade: boolean
  lotes: { data_validade: string; quantidade: number; preco: number | null }[]
  /** unidades sem lote (produto sem validade, ou lotes que não fecham com o total) */
  sem_lote: number
  /** soma de quantidade × preço (lote; sem preço = preço de custo atual) */
  valor: number | null
  mudancas: MudancaPreco[]
}

const num = (v: unknown) => (v == null ? null : Number(v))

export async function GET(request: Request) {
  const user = await usuarioLogado()
  if (!user) return Response.json({ erro: 'Não autenticado' }, { status: 401 })
  const negado = await exigirPermissao(user, 'admin')
  if (negado) return negado

  const url = new URL(request.url)
  const produtoId = url.searchParams.get('produto_id')
  const admin = createSupabaseAdmin()

  const selecionar = 'id, produto_id, preco_anterior, preco_novo, data_ref, origem, fornecedor, produtos(nome, unidade, fornecedores(nome))'
  type Linha = {
    id: number; produto_id: string; preco_anterior: unknown; preco_novo: unknown; data_ref: string; origem: string | null; fornecedor: string | null
    produtos: { nome: string; unidade: string | null; fornecedores: { nome: string } | null } | null
  }
  const mapear = (l: Linha): MudancaPreco => ({
    id: l.id, produto_id: l.produto_id, produto: l.produtos?.nome ?? '?', unidade: l.produtos?.unidade ?? null,
    fornecedor: l.fornecedor ?? l.produtos?.fornecedores?.nome ?? null,
    preco_anterior: num(l.preco_anterior), preco_novo: num(l.preco_novo), data_ref: l.data_ref, origem: l.origem,
  })

  if (produtoId) {
    const [{ data: est }, { data: lotes }, { data: hist }] = await Promise.all([
      admin.from('estoque').select('qtd_atual, custo_medio, produtos(preco_custo, controla_validade)').eq('produto_id', produtoId).maybeSingle(),
      admin.from('validades').select('data_validade, quantidade, preco_unitario').eq('produto_id', produtoId).gt('quantidade', 0).order('data_validade'),
      admin.from('precos_historico').select(selecionar).eq('produto_id', produtoId).order('data_ref', { ascending: false }).order('id', { ascending: false }).limit(20),
    ])
    if (!est) return Response.json({ erro: 'Produto não encontrado' }, { status: 404 })
    const p = est.produtos as unknown as { preco_custo: unknown; controla_validade: boolean | null } | null
    const precoCusto = num(p?.preco_custo)
    const custoMedio = num(est.custo_medio)
    const controla = p?.controla_validade ?? true
    const listaLotes = controla ? (lotes ?? []).map((l) => ({ data_validade: l.data_validade as string, quantidade: Number(l.quantidade), preco: num(l.preco_unitario) })) : []
    const somaLotes = listaLotes.reduce((s, l) => s + l.quantidade, 0)
    const semLote = Math.max(0, Number(est.qtd_atual) - somaLotes)
    const precoSemLote = controla ? precoCusto : (custoMedio ?? precoCusto)
    let valor: number | null = 0
    for (const l of listaLotes) { const pr = l.preco ?? precoCusto; if (pr == null) { valor = null; break } valor += l.quantidade * pr }
    if (valor != null && semLote > 0) valor = precoSemLote == null ? null : valor + semLote * precoSemLote
    const resp: CustoProduto = {
      produto_id: produtoId, preco_custo: precoCusto, custo_medio: custoMedio, qtd_atual: Number(est.qtd_atual), controla_validade: controla,
      lotes: listaLotes, sem_lote: semLote, valor: valor == null ? null : Math.round(valor * 100) / 100,
      mudancas: ((hist ?? []) as unknown as Linha[]).map(mapear),
    }
    return Response.json(resp, { headers: { 'Cache-Control': 'no-store' } })
  }

  const dias = Math.max(0, Math.min(3650, Number(url.searchParams.get('dias') ?? 90) || 0))
  let q = admin.from('precos_historico').select(selecionar).order('data_ref', { ascending: false }).order('id', { ascending: false }).limit(2000)
  if (dias > 0) {
    const desde = new Date(Date.now() - 3 * 3600_000 - dias * 86400_000).toISOString().slice(0, 10)
    q = q.gte('data_ref', desde)
  }
  const { data, error } = await q
  if (error) return Response.json({ erro: 'Erro ao ler os preços' }, { status: 500 })
  return Response.json(((data ?? []) as unknown as Linha[]).map(mapear), { headers: { 'Cache-Control': 'no-store' } })
}
