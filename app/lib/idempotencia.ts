// Evita gravar o mesmo lançamento duas vezes (ver migração
// 20261212140000_evitar_duplicado.sql e app/lib/envioSeguro.ts).
//
// Uso numa rota que grava estoque, depois de conferir o login:
//   return comIdempotencia(request, 'movimentacao', user.id, () => gravar())
//
// Sem o header x-idempotency-key (app antigo em cache no celular) a rota
// funciona como antes. Se a tabela não existir ou o banco falhar aqui, também
// segue normal: a proteção nunca impede de lançar.
import { createSupabaseAdmin } from './supabase-admin'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TABELA = 'requisicoes_idempotentes'
// Chave "processando" mais velha que isso: a rota caiu no meio e não deu
// para saber se gravou. A pessoa confere no histórico antes de lançar de novo.
const PROCESSANDO_MAX_MS = 2 * 60_000

type Linha = { rota: string; usuario_id: string | null; status: number | null; resposta: unknown; criado_em: string }

export async function comIdempotencia(
  request: Request,
  rota: string,
  usuarioId: string,
  executar: () => Promise<Response>,
): Promise<Response> {
  const chave = request.headers.get('x-idempotency-key')
  if (!chave || !UUID.test(chave)) return executar()

  const db = createSupabaseAdmin()
  const { error: erroInsert } = await db.from(TABELA).insert({ chave, rota, usuario_id: usuarioId })

  if (erroInsert) {
    if (erroInsert.code !== '23505') {
      // Tabela ausente/banco fora: não bloqueia o lançamento
      console.error('[idempotencia] sem proteção:', erroInsert.message)
      return executar()
    }
    // Chave já usada
    const { data } = await db.from(TABELA)
      .select('rota, usuario_id, status, resposta, criado_em')
      .eq('chave', chave).maybeSingle<Linha>()
    if (!data || data.rota !== rota || data.usuario_id !== usuarioId) {
      return Response.json({ erro: 'Envio inválido. Recarregue a página e tente de novo.' }, { status: 409 })
    }
    if (data.status != null) {
      // Já gravou antes: devolve a mesma resposta, sem mexer no estoque de novo
      return Response.json(data.resposta, { status: data.status, headers: { 'x-envio-repetido': '1' } })
    }
    const idade = Date.now() - new Date(data.criado_em).getTime()
    return Response.json({
      erro: idade > PROCESSANDO_MAX_MS
        ? 'Não deu para confirmar se esse lançamento foi gravado. Confira no Histórico antes de lançar de novo.'
        : 'Esse lançamento ainda está sendo registrado. Aguarde um instante.',
      processando: true,
    }, { status: 409 })
  }

  let resposta: Response
  try {
    resposta = await executar()
  } catch (err) {
    await db.from(TABELA).delete().eq('chave', chave)
    throw err
  }

  const texto = await resposta.text()
  if (resposta.ok) {
    let json: unknown = null
    try { json = JSON.parse(texto) } catch { /* resposta sem JSON: guarda null */ }
    const { error } = await db.from(TABELA).update({ status: resposta.status, resposta: json }).eq('chave', chave)
    if (error) console.error('[idempotencia] não guardou a resposta:', error.message)
  } else {
    // Erro (validação, sem estoque...): libera a chave para tentar de novo
    await db.from(TABELA).delete().eq('chave', chave)
  }

  // Limpeza ocasional (~1 em 50 envios) das chaves com mais de 2 dias
  if (Math.random() < 0.02) {
    void db.from(TABELA).delete().lt('criado_em', new Date(Date.now() - 2 * 86_400_000).toISOString())
      .then(({ error }) => { if (error) console.error('[idempotencia] limpeza:', error.message) })
  }

  return new Response(texto, { status: resposta.status, headers: resposta.headers })
}

/**
 * Aviso de repetição: a mesma pessoa lançou o mesmo produto, mesma operação e
 * mesma quantidade há pouco? Devolve a hora do lançamento anterior (ou null).
 * Lê do histórico completo (historico_estoque). Falha na leitura = sem aviso.
 */
export async function lancamentoRepetido(params: {
  usuarioId: string
  produtoId: string
  operacao: 'entrada' | 'saida' | 'transferencia'
  quantidade: number
  /** só transferência: para onde foi */
  direcao?: 'cozinha' | 'principal'
  janelaMin?: number
}): Promise<Date | null> {
  const { usuarioId, produtoId, operacao, quantidade, direcao, janelaMin = 3 } = params
  const desde = new Date(Date.now() - janelaMin * 60_000).toISOString()
  const { data, error } = await createSupabaseAdmin()
    .from('historico_estoque')
    .select('criado_em, total_antes, total_depois, cozinha_antes, cozinha_depois')
    .eq('usuario_id', usuarioId)
    .eq('produto_id', produtoId)
    .eq('operacao', operacao)
    .gte('criado_em', desde)
    .order('criado_em', { ascending: false })
    .limit(10)
  if (error || !data) return null

  const igual = data.find((h) => {
    const total = (h.total_depois ?? 0) - (h.total_antes ?? 0)
    const cozinha = (h.cozinha_depois ?? 0) - (h.cozinha_antes ?? 0)
    if (operacao === 'entrada') return total === quantidade
    if (operacao === 'saida') return -total === quantidade
    return direcao === 'principal' ? -cozinha === quantidade : cozinha === quantidade
  })
  return igual ? new Date(igual.criado_em) : null
}

/** Resposta 409 pedindo confirmação de um lançamento parecido com um recente. */
export function respostaRepetido(anterior: Date, descricao: string): Response {
  const hora = anterior.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
  const min = Math.max(0, Math.round((Date.now() - anterior.getTime()) / 60_000))
  const ha = min < 1 ? 'agora há pouco' : min === 1 ? 'há 1 minuto' : `há ${min} minutos`
  return Response.json({
    erro: `Você já registrou ${descricao} às ${hora} (${ha}). Registrar de novo?`,
    precisa_confirmar: true,
  }, { status: 409 })
}
