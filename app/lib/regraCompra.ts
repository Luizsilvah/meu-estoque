// Regra da lista de compras — a MESMA conta na tela Compras e no card do Início.
//   previsto_quinta = atual − consumo diário × dias até a quinta (mín. 0)
//   Crítico (hoje ≤ mínimo) › Acaba antes (previsto = 0) › Comprar na quinta
//   (previsto − consumo de 7 dias ≤ mínimo). Fora disso, não entra.
// A quantidade parte do estoque de HOJE:
//   Com máximo: comprar = máximo − atual, nunca negativo
//   Sem máximo: comprar = mínimo − atual, no mínimo 1
// Comprar 0 não entra na lista.

export type SituacaoCompra = 'CRITICO' | 'ACABA_ANTES' | 'QUINTA'

type Entrada = { qtd_atual: number; estoque_minimo: number; consumo_medio_diario: number; qtd_max: number }

// Dias até a próxima quinta no fuso da loja (America/Bahia). Na quinta = 0.
export function diasAteQuinta(agora = new Date()): number {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bahia' }).format(agora)
  const dow = new Date(`${hoje}T12:00:00Z`).getUTCDay() // 0 = domingo … 4 = quinta
  return (4 - dow + 7) % 7
}

export function calcularCompra<T extends Entrada>(i: T, dias: number): (T & { situacao: SituacaoCompra; comprar: number }) | null {
  const atual = Number(i.qtd_atual)
  const minimo = Number(i.estoque_minimo)
  const consumo = Number(i.consumo_medio_diario)
  const maximo = Number(i.qtd_max)
  const previstoQuinta = Math.max(0, atual - consumo * dias)

  let situacao: SituacaoCompra
  if (atual <= minimo) situacao = 'CRITICO'
  else if (previstoQuinta <= 0) situacao = 'ACABA_ANTES'
  else if (previstoQuinta - consumo * 7 <= minimo) situacao = 'QUINTA'
  else return null

  const comprar = maximo > 0
    ? Math.max(0, Math.ceil(maximo - atual))
    : Math.max(1, Math.ceil(minimo - atual))
  if (comprar <= 0) return null
  return { ...i, situacao, comprar }
}
