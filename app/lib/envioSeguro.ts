// Envio de lançamentos sem duplicar (lado do aparelho). Par de
// app/lib/idempotencia.ts no servidor.
//
// - Toque duplo: enquanto o mesmo envio está em andamento, o segundo pega a
//   mesma resposta em vez de mandar de novo.
// - Internet caiu depois de gravar: o reenvio do MESMO lançamento usa a mesma
//   chave, e o servidor devolve "já gravado" em vez de gravar de novo.
// - Lançamento igual a um recente (mesma pessoa, produto e quantidade em
//   poucos minutos): o servidor pergunta; a tela mostra a pergunta e só
//   reenvia se a pessoa confirmar.

// json fica solto (any) como era com res.json() nas telas
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Resultado = { res: Response; json: any }

// Chave por conteúdo do envio. Some quando o servidor responde de vez
// (sucesso ou erro de validação); fica enquanto não houve resposta.
// Vale só por CHAVE_VALIDADE_MS: um envio igual feito bem depois é um
// lançamento novo, não o reenvio do que falhou (senão o servidor devolve
// "já gravado" e a tela mostra sucesso sem gravar nada).
const CHAVE_VALIDADE_MS = 2 * 60_000
const chaves = new Map<string, { chave: string; criada: number }>()
const emAndamento = new Map<string, Promise<Resultado>>()

function novaChave(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Fora de https (ex.: http://192.168...) randomUUID não existe
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

async function enviar(url: string, corpo: string): Promise<Resultado> {
  const id = `${url}|${corpo}`
  const andando = emAndamento.get(id)
  if (andando) return andando

  const guardada = chaves.get(id)
  const chave = guardada && Date.now() - guardada.criada < CHAVE_VALIDADE_MS ? guardada.chave : novaChave()
  if (chave !== guardada?.chave) chaves.set(id, { chave, criada: Date.now() })

  const promessa = (async (): Promise<Resultado> => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-idempotency-key': chave },
      body: corpo,
    })
    let json: Resultado['json'] = {}
    try { json = await res.json() } catch { /* sem corpo */ }
    // Resposta definitiva → próxima vez é um lançamento novo.
    // 409 "processando" ou erro 5xx/rede → mantém a chave para o reenvio.
    if (res.ok || (res.status >= 400 && res.status < 500 && !json.processando)) chaves.delete(id)
    return { res, json }
  })()

  emAndamento.set(id, promessa)
  try { return await promessa } finally { emAndamento.delete(id) }
}

/**
 * POST de lançamento. Mesmo formato de antes nas telas:
 *   const { res, json } = await postLancamento('/api/movimentacao', { ... })
 *   if (!res.ok || json.erro) { mostrar json.erro; return }
 * Se o servidor avisar de repetição, pergunta antes; se a pessoa cancelar,
 * volta com json.cancelado = true (a tela só não mostra nada).
 */
export async function postLancamento(url: string, body: Record<string, unknown>): Promise<Resultado> {
  const primeiro = await enviar(url, JSON.stringify(body))
  if (primeiro.res.status !== 409 || !primeiro.json.precisa_confirmar) return primeiro

  const ok = typeof window !== 'undefined' && window.confirm(String(primeiro.json.erro ?? 'Lançamento parecido feito há pouco. Registrar de novo?'))
  if (!ok) return { res: primeiro.res, json: { erro: 'Cancelado — nada foi registrado.', cancelado: true } }
  return enviar(url, JSON.stringify({ ...body, confirmar_repeticao: true }))
}
