// Endpoint GET /api/dashboard — agrega os dados resumidos exibidos na tela inicial
import { calcularCompra, diasAteQuinta } from '@/app/lib/regraCompra'
import { createSupabaseAdmin } from '../../lib/supabase-admin'
import { temPermissao, usuarioLogado } from '@/app/lib/exigirPermissao'

// Contagens mudam a cada movimentação: nunca cachear
export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function GET() {
  const user = await usuarioLogado()
  if (!user) return Response.json({ erro: 'Não autenticado' }, { status: 401 })
  const admin = createSupabaseAdmin()

  // Janela de 7 dias para alertas de validade
  const hoje = new Date()
  hoje.setHours(0, 0, 0, 0)
  const em7dias = new Date(hoje)
  em7dias.setDate(hoje.getDate() + 7)

  // Busca estoque, validades próximas, a previsão de compra e a contagem de
  // validades divergentes (views no banco) em paralelo para economizar tempo
  const [{ data: estoque, error: erroEstoque }, { data: validades, error: erroVal }, { data: previsaoCompras }, { count: countDivergentes, error: erroDivergentes }, { data: lotesComPreco }] =
    await Promise.all([
      admin.from('estoque').select('produto_id, qtd_atual, qtd_base, qtd_max, custo_medio, produtos(nome, preco_custo, controla_validade)'),
      admin
        .from('validades')
        .select('data_validade, produto_id, produtos(nome)')
        .lte('data_validade', em7dias.toISOString().slice(0, 10)),
      admin.from('vw_previsao_compras').select('produto_id, qtd_atual, estoque_minimo, consumo_medio_diario'),
      // Card "Validades divergentes": só SOBRA + FALTA (SEM_VALIDADE fica de fora)
      admin
        .from('vw_validades_divergentes')
        .select('produto_id', { count: 'exact', head: true })
        .in('tipo', ['SOBRA_VALIDADE', 'FALTA_VALIDADE']),
      // Valor do estoque lote a lote (cada lote com o preço que custou)
      admin.from('validades').select('produto_id, quantidade, preco_unitario').gt('quantidade', 0),
    ])

  // null (card mostra —) se a view ainda não existir no banco, em vez de derrubar o dashboard
  const validadesDivergentes = erroDivergentes ? null : (countDivergentes ?? 0)

  // Card "Compras": mesma regra da tela Compras (app/lib/regraCompra.ts), para
  // o número do Início bater com a lista.
  const porProduto = new Map(
    (estoque ?? []).map((item) => [item.produto_id, {
      preco: (item.produtos as { preco_custo?: number | null } | null)?.preco_custo ?? null,
      qtd_max: Number(item.qtd_max) || 0,
    }]),
  )
  const dias = diasAteQuinta()
  const listaCompra = (previsaoCompras ?? [])
    .map((i) => calcularCompra({ ...i, qtd_max: porProduto.get(i.produto_id)?.qtd_max ?? 0 }, dias))
    .filter((i): i is NonNullable<typeof i> => i !== null)
  const criticos = listaCompra.filter((i) => i.situacao !== 'QUINTA').length
  const comprarQuinta = listaCompra.filter((i) => i.situacao === 'QUINTA').length
  const valorCompraQuinta = listaCompra.reduce((soma, i) => {
    const preco = porProduto.get(i.produto_id)?.preco ?? null
    return preco != null ? soma + i.comprar * Number(preco) : soma
  }, 0)

  if (erroEstoque) return Response.json({ erro: erroEstoque.message }, { status: 500 })

  // Produto precisa de pedido quando qtd_atual <= qtd_base (inclui zerado)
  const total = (estoque ?? []).length
  const precisamPedir = (estoque ?? []).filter((item) => item.qtd_atual <= item.qtd_base)
  const estoqueOk = total - precisamPedir.length

  // Lista ordenada dos produtos que precisam de reposição, com a quantidade a pedir
  const listaPedir = precisamPedir
    .map((item) => ({
      nome: (item.produtos as any)?.nome ?? '—',
      qtd_atual: item.qtd_atual,
      pedir: item.qtd_max - item.qtd_atual,
    }))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))

  // Só alertamos sobre lotes de produtos que ainda têm estoque físico (qtd_atual > 0).
  // Lotes de produtos zerados ou já removidos ("órfãos") não geram alerta de validade,
  // nem os de produtos que não controlam validade.
  const idsComEstoqueAtivo = new Set(
    (estoque ?? [])
      .filter((item) => item.qtd_atual > 0 && (item.produtos as { controla_validade?: boolean } | null)?.controla_validade !== false)
      .map((item) => item.produto_id),
  )
  const validadesAtivas = erroVal
    ? []
    : (validades ?? []).filter((v) => idsComEstoqueAtivo.has(v.produto_id))

  // Contagem de lotes vencidos ou a vencer nos próximos 7 dias
  const vencendo7d = validadesAtivas.length

  const agora = new Date()
  agora.setHours(0, 0, 0, 0)
  const listaVencendo = validadesAtivas
    .map((v) => {
      const valDate = new Date(v.data_validade + 'T00:00:00')
      const dias = Math.floor((valDate.getTime() - agora.getTime()) / 86400000)
      return {
        nome: (v.produtos as any)?.nome ?? '—',
        data_validade: v.data_validade,
        dias,
      }
    })
    .sort((a, b) => a.dias - b.dias)

  // Valor total do estoque: lote com preço = quantidade × preço daquele lote;
  // o resto (lote sem preço, unidades sem lote) = preço de custo atual; produto
  // sem validade = custo médio das entradas. Sem preço nenhum, fica de fora.
  const lotesPorProduto = new Map<string, { quantidade: number; preco: number | null }[]>()
  for (const l of lotesComPreco ?? []) {
    const lista = lotesPorProduto.get(l.produto_id as string) ?? []
    lista.push({ quantidade: Number(l.quantidade) || 0, preco: l.preco_unitario == null ? null : Number(l.preco_unitario) })
    lotesPorProduto.set(l.produto_id as string, lista)
  }
  const valorEstoque = (estoque ?? []).reduce((soma, item) => {
    const prod = item.produtos as { preco_custo?: number | null; controla_validade?: boolean | null } | null
    const precoCusto = prod?.preco_custo != null ? Number(prod.preco_custo) : null
    const qtd = Number(item.qtd_atual) || 0
    if (prod?.controla_validade === false) {
      const medio = (item as { custo_medio?: number | null }).custo_medio
      const preco = medio != null ? Number(medio) : precoCusto
      return preco != null ? soma + qtd * preco : soma
    }
    let parcial = 0, emLote = 0
    for (const l of lotesPorProduto.get(item.produto_id) ?? []) {
      emLote += l.quantidade
      const preco = l.preco ?? precoCusto
      if (preco != null) parcial += l.quantidade * preco
    }
    if (precoCusto != null && qtd > emLote) parcial += (qtd - emLote) * precoCusto
    return soma + parcial
  }, 0)

  // Tela inicial é de todos, mas os valores em R$ não: ≈ compra de quinta só
  // para quem tem Compras; valor do estoque só para admin. Sem permissão → null.
  const [veCompra, ehAdmin] = await Promise.all([temPermissao(user, 'compras-quinta'), temPermissao(user, 'admin')])

  return Response.json({
    total, precisamPedir: precisamPedir.length, estoqueOk, vencendo7d, listaPedir, listaVencendo,
    valorEstoque: ehAdmin ? valorEstoque : null,
    criticos, comprarQuinta,
    valorCompraQuinta: veCompra ? valorCompraQuinta : null,
    validadesDivergentes,
  }, { headers: { 'Cache-Control': 'no-store' } })
}
