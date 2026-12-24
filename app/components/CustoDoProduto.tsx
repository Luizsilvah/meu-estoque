'use client'
// Custo do que está no estoque, lote por lote (só admin). Ex.:
// "9 un · 4 × R$ 1,20 (vence 10/02) + 5 × R$ 1,35 (vence 05/03) · total R$ 11,55".
// Lote sem preço usa o preço de custo atual (marcado com ~).
import { useEffect, useState } from 'react'
import { D } from '@/app/lib/theme'
import type { CustoProduto } from '@/app/api/precos/route'

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const dataCurta = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })

export default function CustoDoProduto({ produtoId, unidade }: { produtoId: string; unidade?: string | null }) {
  const [c, setC] = useState<CustoProduto | null>(null)
  useEffect(() => {
    let vivo = true
    fetch(`/api/precos?produto_id=${produtoId}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null)).then((j) => { if (vivo) setC(j) }).catch(() => {})
    return () => { vivo = false }
  }, [produtoId])
  if (!c || c.qtd_atual <= 0 && c.mudancas.length === 0) return null

  const un = unidade || 'un'
  const ultima = c.mudancas[0]
  const dif = ultima && ultima.preco_anterior != null && ultima.preco_novo != null ? ultima.preco_novo - ultima.preco_anterior : null
  const linhas = [
    ...c.lotes.map((l) => ({ chave: l.data_validade, qtd: l.quantidade, preco: l.preco ?? c.preco_custo, aprox: l.preco == null, rotulo: `vence ${dataCurta(l.data_validade)}` })),
    ...(c.sem_lote > 0 ? [{ chave: 'sem', qtd: c.sem_lote, preco: c.controla_validade ? c.preco_custo : (c.custo_medio ?? c.preco_custo), aprox: c.controla_validade, rotulo: c.controla_validade ? 'sem lote' : 'custo médio' }] : []),
  ]

  return (
    <div style={{ background: D.input, border: `1px solid ${D.border}`, borderRadius: 14, padding: '12px 14px' }}>
      <p style={{ fontSize: 12, fontWeight: 700, color: D.text2, margin: '0 0 6px' }}>Custo do que tem no estoque</p>
      {linhas.map((l) => (
        <div key={l.chave} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, padding: '2px 0', color: D.text }}>
          <span>{l.qtd} {un} × {l.preco != null ? `${l.aprox ? '~' : ''}${BRL.format(l.preco)}` : 'sem preço'}</span>
          <span style={{ color: D.text2 }}>{l.rotulo}</span>
        </div>
      ))}
      {c.valor != null && c.qtd_atual > 0 && (
        <p style={{ fontSize: 13, fontWeight: 800, color: D.text, margin: '6px 0 0' }}>
          Total {BRL.format(c.valor)} · média {BRL.format(c.valor / c.qtd_atual)} por {un}
        </p>
      )}
      {ultima && dif != null && Math.abs(dif) >= 0.005 && (
        <p style={{ fontSize: 12, fontWeight: 700, margin: '6px 0 0', color: dif > 0 ? '#EF4444' : '#10B981' }}>
          Última compra: {dif > 0 ? 'subiu' : 'baixou'} de {BRL.format(ultima.preco_anterior!)} para {BRL.format(ultima.preco_novo!)} em {dataCurta(ultima.data_ref)}
        </p>
      )}
      {linhas.some((l) => l.aprox) && (
        <p style={{ fontSize: 11, color: D.text2, margin: '6px 0 0' }}>~ lote sem preço registrado: usa o preço de custo atual.</p>
      )}
    </div>
  )
}
