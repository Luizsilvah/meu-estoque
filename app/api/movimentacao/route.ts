// Endpoint POST /api/movimentacao — registra entradas e saídas de produtos no estoque.
// Quantidade, histórico e lotes de validade vão numa única chamada à função
// movimentacao_registrar (1 transação no banco) — ver
// supabase/migrations/20261006120000_movimentacao_registrar.sql. Antes, o
// histórico, o estoque e cada lote eram gravados em chamadas separadas, e uma
// falha no meio deixava qtd_atual diferente da soma dos lotes.
import { createSupabaseAdmin, telaDeOrigem } from '@/app/lib/supabase-admin'
import { exigirPermissao, usuarioLogado, perfilDe } from '@/app/lib/exigirPermissao'
import { motivoForaDaOrdem } from '@/app/lib/foraDaOrdem'
import { comIdempotencia, lancamentoRepetido, respostaRepetido } from '@/app/lib/idempotencia'

type ResultadoMovimentacao = { qtd_atual: number; qtd_cozinha: number; qtd_base: number | null }
type LoteAdd = { data_validade: string; quantidade: number }
type LoteRemover = { validade_id: string; quantidade: number }

export async function POST(request: Request) {
  let body: {
    produto_id: string
    tipo: 'entrada' | 'saida'
    quantidade: number
    local?: 'principal' | 'cozinha'
    lotes_add?: LoteAdd[]
    lotes_remover?: LoteRemover[]
    /** a pessoa já viu o aviso de lançamento repetido e confirmou */
    confirmar_repeticao?: boolean
    /** saída: a pessoa pegou um lote que vence depois de outro do mesmo lugar e confirmou (data do que vence antes) */
    fora_da_ordem?: string | null
    /** preço por unidade desta entrada — opcional, só admin */
    preco_unitario?: number | string | null
  }
  try {
    body = await request.json()
  } catch {
    return Response.json({ erro: 'Body inválido' }, { status: 400 })
  }

  const { produto_id, tipo, quantidade, local, lotes_add, lotes_remover, confirmar_repeticao } = body
  // Preço é opcional: vazio, zero ou inválido = sem preço (nunca bloqueia a entrada)
  const precoBruto = body.preco_unitario != null && body.preco_unitario !== '' ? Number(String(body.preco_unitario).replace(',', '.')) : null
  const precoInformado = tipo === 'entrada' && precoBruto != null && Number.isFinite(precoBruto) && precoBruto > 0
    ? Math.round(precoBruto * 100) / 100 : null

  // Validação dos campos obrigatórios
  if (!produto_id || !tipo || !quantidade || quantidade <= 0) {
    return Response.json({ erro: 'Campos obrigatórios: produto_id, tipo, quantidade > 0' }, { status: 400 })
  }
  if (tipo !== 'entrada' && tipo !== 'saida') {
    return Response.json({ erro: 'tipo deve ser "entrada" ou "saida"' }, { status: 400 })
  }

  // Identifica o usuário logado — obrigatório para registrar movimentação
  const user = await usuarioLogado()
  if (!user) return Response.json({ erro: 'Não autenticado' }, { status: 401 })
  const negado = await exigirPermissao(user, tipo === 'entrada' ? 'movimentacao' : ['movimentacao', 'saida'])
  if (negado) return negado

  // Mesmo envio não grava duas vezes (ver app/lib/idempotencia.ts)
  return comIdempotencia(request, 'movimentacao', user.id, async () => {

  const supabase = createSupabaseAdmin({ usuarioId: user.id, origem: telaDeOrigem(request, 'movimentacao'), motivo: motivoForaDaOrdem(body.fora_da_ordem) })

  // Mesma pessoa, mesmo produto e mesma quantidade há menos de 3 min: pergunta antes
  if (!confirmar_repeticao) {
    const qtdInt = Math.floor(Number(quantidade))
    const anterior = await lancamentoRepetido({ usuarioId: user.id, produtoId: produto_id, operacao: tipo, quantidade: qtdInt })
    if (anterior) {
      const { data: p } = await supabase.from('produtos').select('nome, unidade').eq('id', produto_id).maybeSingle()
      const nome = p?.nome ?? 'este produto'
      return respostaRepetido(anterior, `${tipo === 'entrada' ? 'entrada' : 'saída'} de ${qtdInt}${p?.unidade ? ` ${p.unidade}` : ''} de ${nome}`)
    }
  }

  // Busca o nome amigável do perfil; usa email como fallback
  const perfil = await perfilDe(user)
  const usuario_nome = perfil?.nome ?? user.email?.split('@')[0] ?? null
  // Preço de custo é coisa do admin (os outros nem veem o preço)
  const preco = perfil?.perfil === 'admin' ? precoInformado : null

  // Validade obrigatória: entrada de produto que controla validade tem que
  // trazer lotes somando a quantidade (mesma regra/mensagens do MOV03 em
  // 20261014120000_validade_obrigatoria_entrada.sql — aqui vale mesmo antes
  // da migration). Lido do banco, não do cliente.
  if (tipo === 'entrada') {
    const { data: prod, error: erroProd } = await supabase
      .from('produtos').select('controla_validade').eq('id', produto_id).maybeSingle()
    if (erroProd) return Response.json({ erro: 'Erro ao ler o produto' }, { status: 500 })
    if (prod?.controla_validade ?? true) {
      const qtd = Math.floor(Number(quantidade))
      const somaLotes = (Array.isArray(lotes_add) ? lotes_add : []).reduce((s, l) => s + (Number(l?.quantidade) || 0), 0)
      if (somaLotes === 0) return Response.json({ erro: `Informe a validade das ${qtd} unidades` }, { status: 400 })
      if (somaLotes !== qtd) return Response.json({ erro: `Os lotes somam ${somaLotes} mas a entrada é de ${qtd}` }, { status: 400 })
    }
  }

  // Cozinha é parte do total: saída da cozinha baixa qtd_cozinha, entrada na
  // cozinha soma nela. Sem local (app antigo em cache) = principal.
  const qtdInteira = Math.floor(Number(quantidade))
  const deltaCozinha = local === 'cozinha' ? (tipo === 'saida' ? -qtdInteira : qtdInteira) : 0
  const { data: resultado, error } = await supabase
    .rpc('movimentacao_registrar', {
      p_produto_id: produto_id,
      p_tipo: tipo,
      p_quantidade: Math.floor(Number(quantidade)),
      p_delta_cozinha: deltaCozinha,
      p_lotes_add: Array.isArray(lotes_add) ? lotes_add : [],
      p_lotes_remover: Array.isArray(lotes_remover) ? lotes_remover : [],
      p_usuario_id: user.id,
      p_usuario_nome: usuario_nome,
      ...(preco != null ? { p_preco_unitario: preco } : {}),
    })
    .single<ResultadoMovimentacao>()

  if (error || !resultado) {
    console.error('[movimentacao] erro ao registrar:', error?.message)
    // Erros de validação da própria função (MOVxx, CNFxx de lote) são erro do
    // usuário — 400; produto inexistente (ESTK1) — 404; o resto — 500.
    const code = error?.code ?? ''
    const status = code === 'ESTK1' ? 404 : code.startsWith('MOV') || code.startsWith('CNF') ? 400 : 500
    return Response.json({ erro: error?.message ?? 'Erro ao registrar movimentação' }, { status })
  }

  const { qtd_atual: novaQtd, qtd_cozinha: novaQtdCozinha, qtd_base: qtdBase } = resultado

  // Entrada com preço: vira o preço de custo do produto (o gatilho grava antes → depois
  // em precos_historico). Não passa por cima de um preço de nota com data mais nova.
  if (preco != null) {
    try {
      const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10)
      const { data: atual } = await supabase.from('produtos').select('preco_custo_data').eq('id', produto_id).single()
      const dataAtual = (atual?.preco_custo_data as string | null) ?? null
      if (!dataAtual || dataAtual <= hoje) {
        await supabase.from('produtos').update({ preco_custo: preco, preco_custo_data: hoje }).eq('id', produto_id)
      }
    } catch { /* preço é extra: a entrada já foi registrada */ }
  }

  // Dispara push se saída levou o estoque ao mínimo ou abaixo
  if (tipo === 'saida' && novaQtd <= (qtdBase ?? 0)) {
    void (async () => {
      try {
        const webpush = (await import('web-push')).default
        webpush.setVapidDetails(
          process.env.VAPID_CONTACT!,
          process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!,
          process.env.VAPID_PRIVATE_KEY!
        )
        // Schema real: subscription (jsonb) tem o objeto inteiro — não há
        // colunas endpoint/keys no topo (ver app/api/notificacoes/subscribe)
        const { data: subs } = await supabase.from('push_subscriptions').select('subscription')
        if (!subs?.length) return
        const { data: prod } = await supabase.from('produtos').select('nome').eq('id', produto_id).single()
        const payload = JSON.stringify({
          title: 'Estoque baixo',
          body: `${prod?.nome ?? 'Produto'} atingiu ${novaQtd} unidades (mínimo: ${qtdBase ?? 0})`,
          icon: '/icon-192.png',
          url: '/estoque',
        })
        await Promise.allSettled(
          subs.map((s) => webpush.sendNotification(s.subscription, payload))
        )
      } catch { /* notificação é best-effort */ }
    })()
  }

  return Response.json({
    ok: true,
    qtd_atual: novaQtd,
    qtd_cozinha: novaQtdCozinha,
  })
  })
}
