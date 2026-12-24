// Endpoint POST /api/lancamento-rapido/lancar — lança a lista do Lançamento
// rápido (app/lancamento-rapido). Cada item é independente e roda na ordem,
// um por um, pelas mesmas funções do banco das outras telas:
//   entrada/saída  → movimentacao_registrar (quantidade + lotes numa transação;
//                    "local" = cozinha vira p_delta_cozinha)
//   transferência  → estoque_transferir (a mesma da tela Transferência)
// Nada vem confiado do cliente: a permissão é conferida por item (entrada/saída
// → 'movimentacao'; transferência → 'transferencia') e produto, quantidade e
// lotes são validados aqui antes de chamar a função.
//
// Depois de processar, grava 1 registro em lancamento_rapido_log (aba
// "Histórico") com o status real de cada item. É best-effort: se a gravação
// falhar, o lançamento já feito fica como está e a resposta sai normal.
//
// Saída e transferência: a pessoa escolhe de qual validade (lotes_remover, só
// lotes do lugar de onde sai). Nada é escolhido sozinho: sem lotes_remover e com
// lote no lugar, o item volta com "Escolha a validade". fora_da_ordem (pegou um
// lote que vence depois e confirmou) vai como motivo para o Histórico.
import { createSupabaseAdmin, telaDeOrigem } from '@/app/lib/supabase-admin'
import { motivoForaDaOrdem } from '@/app/lib/foraDaOrdem'
import { FUNCOES, podeAcessar } from '@/app/lib/permissoes'
import type { ItemLog } from '@/app/lib/lancamentoRapidoLog'
import { usuarioLogado, perfilDe } from '../../../lib/exigirPermissao'
import { comIdempotencia } from '../../../lib/idempotencia'
import type { User } from '@supabase/supabase-js'

type LoteAdd = { data_validade: string; quantidade: number }
type LoteRemover = { validade_id: string; quantidade: number }

type ItemBody = {
  key?: unknown
  tipo?: unknown
  produto_id?: unknown
  quantidade?: unknown
  local?: unknown
  destino?: unknown
  lotes_add?: unknown
  lotes_remover?: unknown
  fora_da_ordem?: unknown
}

type Resultado = { key: string; ok: boolean; erro?: string }

const MAX_ITENS = 100
const MAX_QTD = 100000
const MAX_TEXTO = 5000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function inteiroPositivo(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isInteger(n) && n > 0 && n <= MAX_QTD ? n : null
}

function dataValida(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(s + 'T00:00:00')
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

function lerLotesAdd(v: unknown): LoteAdd[] | string {
  if (v == null) return []
  if (!Array.isArray(v)) return 'Lotes inválidos'
  const lotes: LoteAdd[] = []
  for (const l of v) {
    const quantidade = inteiroPositivo(l?.quantidade)
    if (!dataValida(l?.data_validade) || quantidade == null) return 'Lote com data ou quantidade inválida'
    lotes.push({ data_validade: l.data_validade, quantidade })
  }
  return lotes
}

function lerLotesRemover(v: unknown): LoteRemover[] | string {
  if (!Array.isArray(v)) return 'Lotes inválidos'
  const lotes: LoteRemover[] = []
  for (const l of v) {
    const quantidade = inteiroPositivo(l?.quantidade)
    if (typeof l?.validade_id !== 'string' || !UUID.test(l.validade_id) || quantidade == null) return 'Lote inválido'
    lotes.push({ validade_id: l.validade_id, quantidade })
  }
  return lotes
}

export async function POST(request: Request) {
  const user = await usuarioLogado()
  if (!user) return Response.json({ erro: 'Não autenticado' }, { status: 401 })
  // Mesmo envio não grava duas vezes (ver app/lib/idempotencia.ts)
  return comIdempotencia(request, 'lancamento-rapido', user.id, () => lancar(request, user))
}

async function lancar(request: Request, user: User) {

  let body: { itens?: unknown; texto?: unknown }
  try { body = await request.json() } catch {
    return Response.json({ erro: 'Body inválido' }, { status: 400 })
  }
  const itens = body.itens
  if (!Array.isArray(itens) || itens.length === 0) return Response.json({ erro: 'Nenhum item para lançar' }, { status: 400 })
  if (itens.length > MAX_ITENS) return Response.json({ erro: `No máximo ${MAX_ITENS} itens por vez` }, { status: 400 })

  // Origem = tela que chamou (lancamento-rapido ou balcao), para o Histórico
  const origem = telaDeOrigem(request, 'lancamento-rapido')
  const supabase = createSupabaseAdmin({ usuarioId: user.id, origem })

  const perfil = await perfilDe(user)
  const usuarioNome = perfil?.nome ?? user.email?.split('@')[0] ?? null
  const pode = (id: string) => {
    const f = FUNCOES.find((x) => x.id === id)
    return !!f && podeAcessar(f, perfil?.perfil, perfil?.permissoes)
  }
  // Mesma regra de /api/movimentacao: saída também com "Dar saída"
  const podeEntrada = pode('movimentacao')
  const podeSaida = podeEntrada || pode('saida')
  const podeTransf = pode('transferencia')

  const resultados: Resultado[] = []
  const logItens: ItemLog[] = []
  const atingiramMinimo: { produto_id: string; qtd: number; base: number }[] = []

  for (let i = 0; i < itens.length; i++) {
    const item = (itens[i] ?? {}) as ItemBody
    const key = typeof item.key === 'string' ? item.key : String(i)
    const log: ItemLog = { produto_id: null, nome: null, tipo: null, local: null, quantidade: null, lotes: [], status: 'erro', erro: null }
    logItens.push(log)
    const falhar = (erro: string) => { resultados.push({ key, ok: false, erro }); log.erro = erro }
    const acertar = () => { resultados.push({ key, ok: true }); log.status = 'ok' }

    const tipo = item.tipo
    if (tipo !== 'entrada' && tipo !== 'saida' && tipo !== 'transferencia') { falhar('Tipo inválido'); continue }
    log.tipo = tipo
    // Resto do log antes de validar: o histórico mostra o que foi tentado, mesmo com erro.
    if (typeof item.produto_id === 'string' && UUID.test(item.produto_id)) log.produto_id = item.produto_id
    log.quantidade = inteiroPositivo(item.quantidade)
    if (tipo === 'transferencia') {
      const d = item.destino === 'principal' || item.destino === 'cozinha' ? item.destino : null
      log.destino = d
      log.local = d ? (d === 'cozinha' ? 'principal' : 'cozinha') : null
    } else {
      log.local = item.local === 'cozinha' ? 'cozinha' : 'principal'
    }
    if (!(tipo === 'transferencia' ? podeTransf : tipo === 'saida' ? podeSaida : podeEntrada)) {
      falhar(`Sem permissão para ${tipo === 'transferencia' ? 'transferência' : tipo === 'saida' ? 'saída' : 'entrada'}`); continue
    }
    const produtoId = item.produto_id
    if (typeof produtoId !== 'string' || !UUID.test(produtoId)) { falhar('Produto inválido'); continue }
    const quantidade = inteiroPositivo(item.quantidade)
    if (quantidade == null) { falhar('Quantidade inválida'); continue }

    // Pegou validade fora da ordem: este item grava com o motivo no Histórico
    const motivo = motivoForaDaOrdem(item.fora_da_ordem)
    const sb = motivo ? createSupabaseAdmin({ usuarioId: user.id, origem, motivo }) : supabase

    // Lotes do lugar de onde sai (sem lugar definido também valem): se tem e a
    // pessoa não escolheu, não adivinha.
    async function temLoteNoLugar(lugar: 'principal' | 'cozinha'): Promise<boolean | null> {
      const [{ data: prod, error: e1 }, { data: lotes, error: e2 }] = await Promise.all([
        supabase.from('produtos').select('controla_validade').eq('id', produtoId as string).maybeSingle(),
        supabase.from('validades').select('id').eq('produto_id', produtoId as string).gt('quantidade', 0).or(`local.is.null,local.eq.${lugar}`).limit(1),
      ])
      if (e1 || e2) return null
      return (prod?.controla_validade ?? true) && (lotes?.length ?? 0) > 0
    }
    async function datasDosLotes(lotes: LoteRemover[]) {
      if (!lotes.length) return
      const { data: vals } = await supabase.from('validades').select('id, data_validade').in('id', lotes.map((l) => l.validade_id))
      const dataPorId = new Map((vals ?? []).map((v) => [v.id as string, v.data_validade as string]))
      log.lotes = lotes.flatMap((l) => dataPorId.has(l.validade_id) ? [{ data_validade: dataPorId.get(l.validade_id)!, quantidade: l.quantidade }] : [])
    }

    try {
      if (tipo === 'transferencia') {
        const destino = item.destino === 'principal' ? 'principal' : item.destino === 'cozinha' ? 'cozinha' : null
        if (!destino) { falhar('Destino inválido'); continue }
        const origemLugar = destino === 'cozinha' ? 'principal' : 'cozinha'
        let lotesTransf: LoteRemover[] | null = null
        if (item.lotes_remover != null) {
          const lidos = lerLotesRemover(item.lotes_remover)
          if (typeof lidos === 'string') { falhar(lidos); continue }
          lotesTransf = lidos
          await datasDosLotes(lotesTransf)
        } else {
          const tem = await temLoteNoLugar(origemLugar)
          if (tem == null) { falhar('Erro ao ler os lotes'); continue }
          if (tem) { falhar('Escolha a validade que vai'); continue }
        }
        const { error } = await sb
          .rpc('estoque_transferir', { p_produto_id: produtoId, p_quantidade: quantidade, p_direction: destino, p_lotes: lotesTransf })
          .single()
        if (error) { falhar(error.code === 'ESTK1' ? 'Produto não encontrado' : error.message); continue }
        acertar()
        continue
      }

      const local = item.local === 'cozinha' ? 'cozinha' : 'principal'
      let lotesAdd: LoteAdd[] = []
      let lotesRemover: LoteRemover[] = []
      if (tipo === 'entrada') {
        const lidos = lerLotesAdd(item.lotes_add)
        if (typeof lidos === 'string') { falhar(lidos); continue }
        lotesAdd = lidos
        log.lotes = lotesAdd.map((l) => ({ ...l }))
        // Validade obrigatória: os lotes têm que somar a quantidade (o banco também
        // exige — 20261014120000_validade_obrigatoria_entrada.sql).
        const { data: prod, error: erroProd } = await supabase.from('produtos').select('controla_validade').eq('id', produtoId).maybeSingle()
        if (erroProd) { falhar('Erro ao ler o produto'); continue }
        if ((prod?.controla_validade ?? true) && lotesAdd.reduce((s, l) => s + l.quantidade, 0) !== quantidade) {
          falhar('Informe a validade de todas as unidades'); continue
        }
      } else if (item.lotes_remover != null) {
        const lidos = lerLotesRemover(item.lotes_remover)
        if (typeof lidos === 'string') { falhar(lidos); continue }
        lotesRemover = lidos
        // Datas só para o histórico (lido antes: o lote some quando zera).
        await datasDosLotes(lotesRemover)
      } else {
        // Saída sem validade escolhida: só passa se não tem lote no lugar
        const tem = await temLoteNoLugar(local)
        if (tem == null) { falhar('Erro ao ler os lotes'); continue }
        if (tem) { falhar('Escolha a validade que saiu'); continue }
      }

      const { data, error } = await sb
        .rpc('movimentacao_registrar', {
          p_produto_id: produtoId,
          p_tipo: tipo,
          p_quantidade: quantidade,
          // Entrada/saída na cozinha também muda qtd_cozinha (qtd_atual é o total dos dois lugares).
          p_delta_cozinha: local === 'cozinha' ? (tipo === 'entrada' ? quantidade : -quantidade) : 0,
          p_lotes_add: lotesAdd,
          p_lotes_remover: lotesRemover,
          p_usuario_id: user.id,
          p_usuario_nome: usuarioNome,
        })
        .single<{ qtd_atual: number; qtd_cozinha: number; qtd_base: number | null }>()
      if (error || !data) { falhar(error?.code === 'ESTK1' ? 'Produto não encontrado' : error?.message ?? 'Erro ao lançar'); continue }
      if (tipo === 'saida' && data.qtd_atual <= (data.qtd_base ?? 0)) {
        atingiramMinimo.push({ produto_id: produtoId, qtd: data.qtd_atual, base: data.qtd_base ?? 0 })
      }
      acertar()
    } catch {
      falhar('Erro inesperado ao lançar')
    }
  }

  // Mesmo aviso de estoque baixo da Movimentação (best-effort, não segura a resposta).
  if (atingiramMinimo.length) void avisarEstoqueBaixo(supabase, atingiramMinimo)

  const texto = typeof body.texto === 'string' ? body.texto.trim().slice(0, MAX_TEXTO) : ''
  const logGravado = await gravarLog(supabase, { usuario_id: user.id, usuario_nome: usuarioNome, texto: texto || null, itens: logItens })

  return Response.json({ resultados, log_gravado: logGravado })
}

/** Histórico (best-effort): nunca lança erro nem desfaz o que já foi lançado. */
async function gravarLog(
  supabase: ReturnType<typeof createSupabaseAdmin>,
  registro: { usuario_id: string; usuario_nome: string | null; texto: string | null; itens: ItemLog[] },
): Promise<boolean> {
  try {
    const ids = [...new Set(registro.itens.map((i) => i.produto_id).filter((id): id is string => !!id))]
    if (ids.length) {
      const { data: prods } = await supabase.from('produtos').select('id, nome').in('id', ids)
      const nomes = new Map((prods ?? []).map((p) => [p.id as string, p.nome as string]))
      for (const i of registro.itens) if (i.produto_id) i.nome = nomes.get(i.produto_id) ?? null
    }
    const { error } = await supabase.from('lancamento_rapido_log').insert(registro)
    if (error) { console.error('lancamento_rapido_log:', error.message); return false }
    return true
  } catch (e) {
    console.error('lancamento_rapido_log:', e)
    return false
  }
}

async function avisarEstoqueBaixo(supabase: ReturnType<typeof createSupabaseAdmin>, itens: { produto_id: string; qtd: number; base: number }[]) {
  try {
    const webpush = (await import('web-push')).default
    webpush.setVapidDetails(process.env.VAPID_CONTACT!, process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!)
    const { data: subs } = await supabase.from('push_subscriptions').select('subscription')
    if (!subs?.length) return
    const { data: prods } = await supabase.from('produtos').select('id, nome').in('id', itens.map((i) => i.produto_id))
    const nomes = new Map((prods ?? []).map((p) => [p.id, p.nome]))
    // Um aviso por produto (o último estado dele na lista).
    const porProduto = new Map(itens.map((i) => [i.produto_id, i]))
    for (const i of porProduto.values()) {
      const payload = JSON.stringify({
        title: 'Estoque baixo',
        body: `${nomes.get(i.produto_id) ?? 'Produto'} atingiu ${i.qtd} unidades (mínimo: ${i.base})`,
        icon: '/icon-192.png',
        url: '/estoque',
      })
      await Promise.allSettled(subs.map((s) => webpush.sendNotification(s.subscription, payload)))
    }
  } catch { /* notificação é best-effort */ }
}
