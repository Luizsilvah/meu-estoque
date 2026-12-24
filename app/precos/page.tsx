'use client'
// Tela Preços (só admin): o que subiu e o que baixou no preço de custo.
// Fonte: /api/precos (precos_historico). Cada card é um produto: preço de antes
// do período → preço de agora, diferença em R$ e %, e as mudanças no meio.
import { useEffect, useMemo, useState } from 'react'
import Page from '@/app/components/ui/Page'
import PageHeader from '@/app/components/ui/PageHeader'
import Card from '@/app/components/ui/Card'
import Chips from '@/app/components/ui/Chips'
import SearchBar from '@/app/components/ui/SearchBar'
import { D } from '@/app/lib/theme'
import { contemBusca } from '@/app/lib/busca'
import type { MudancaPreco } from '@/app/api/precos/route'

type Periodo = 30 | 90 | 0
type Filtro = 'todos' | 'subiram' | 'baixaram'
type Resumo = {
  produto_id: string; produto: string; unidade: string | null; fornecedor: string | null
  antes: number | null; agora: number | null; dif: number | null; pct: number | null
  ultima: string; mudancas: MudancaPreco[]
}

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const PCT = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 })
const dataCurta = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })
const ORIGEM: Record<string, string> = { nota: 'Nota', movimentacao: 'Entrada', produto: 'Cadastro', estoque: 'Cadastro', 'nota-antiga': 'Nota (contabilidade)' }

function resumir(lista: MudancaPreco[]): Resumo[] {
  const por = new Map<string, MudancaPreco[]>()
  for (const m of lista) por.set(m.produto_id, [...(por.get(m.produto_id) ?? []), m])
  const out: Resumo[] = []
  for (const [, ms] of por) {
    // ms vem da mais nova para a mais antiga
    const nova = ms[0], velha = ms[ms.length - 1]
    // Sem preço anterior (primeira compra registrada) e com outras depois: compara com essa primeira
    const antes = velha.preco_anterior ?? (ms.length > 1 ? velha.preco_novo : null), agora = nova.preco_novo
    const dif = antes != null && agora != null ? agora - antes : null
    out.push({
      produto_id: nova.produto_id, produto: nova.produto, unidade: nova.unidade, fornecedor: nova.fornecedor,
      antes, agora, dif, pct: dif != null && antes ? (dif / antes) * 100 : null, ultima: nova.data_ref, mudancas: ms,
    })
  }
  return out
}

export default function PrecosPage() {
  const [dados, setDados] = useState<MudancaPreco[]>([])
  const [loading, setLoading] = useState(true)
  const [erro, setErro] = useState('')
  const [periodo, setPeriodo] = useState<Periodo>(90)
  const [filtro, setFiltro] = useState<Filtro>('todos')
  const [busca, setBusca] = useState('')
  const [aberto, setAberto] = useState<string | null>(null)

  useEffect(() => {
    let vivo = true
    fetch(`/api/precos?dias=${periodo}`, { cache: 'no-store' })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.erro ?? 'Erro'); return j as MudancaPreco[] })
      .then((j) => { if (vivo) { setDados(j); setErro('') } })
      .catch((e) => { if (vivo) setErro(e instanceof Error ? e.message : 'Erro') })
      .finally(() => { if (vivo) setLoading(false) })
    return () => { vivo = false }
  }, [periodo])

  const resumos = useMemo(() => resumir(dados), [dados])
  const subiram = resumos.filter((r) => (r.dif ?? 0) > 0.004).length
  const baixaram = resumos.filter((r) => (r.dif ?? 0) < -0.004).length

  const visiveis = useMemo(() => {
    let l = resumos.filter((r) => contemBusca([r.produto, r.fornecedor ?? ''].join(' '), busca))
    if (filtro === 'subiram') l = l.filter((r) => (r.dif ?? 0) > 0.004).sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0))
    else if (filtro === 'baixaram') l = l.filter((r) => (r.dif ?? 0) < -0.004).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0))
    // Todos: primeiro o que mudou de preço (mais recente em cima), depois o resto
    else l = [...l].sort((a, b) => Number(Math.abs(b.dif ?? 0) >= 0.005) - Number(Math.abs(a.dif ?? 0) >= 0.005) || b.ultima.localeCompare(a.ultima) || a.produto.localeCompare(b.produto))
    return l
  }, [resumos, filtro, busca])

  return (
    <Page>
      <PageHeader titulo="Preços" subtitulo={loading ? 'Carregando...' : `${subiram} subiram · ${baixaram} baixaram`} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <SearchBar value={busca} onChange={setBusca} placeholder="Buscar produto ou fornecedor..." />
        <Chips itens={([[30, '30 dias'], [90, '90 dias'], [0, 'Tudo']] as [Periodo, string][]).map(([v, t]) => ({
          chave: String(v), label: t, ativo: periodo === v, onClick: () => { if (v !== periodo) { setLoading(true); setPeriodo(v) } },
        }))} />
        <Chips itens={([['todos', 'Todos'], ['subiram', `Subiram (${subiram})`], ['baixaram', `Baixaram (${baixaram})`]] as [Filtro, string][]).map(([v, t]) => ({
          chave: v, label: t, ativo: filtro === v, onClick: () => setFiltro(v),
        }))} />

        {erro && <Card style={{ padding: 16 }}><p style={{ color: '#EF4444', fontWeight: 700, margin: 0 }}>{erro}</p></Card>}
        {!loading && !erro && visiveis.length === 0 && (
          <Card style={{ padding: 20, textAlign: 'center' }}>
            <p style={{ color: D.text2, fontSize: 14, margin: 0 }}>Nenhuma mudança de preço {periodo ? `nos últimos ${periodo} dias` : ''}.</p>
          </Card>
        )}

        {visiveis.map((r) => {
          const cor = r.dif == null || Math.abs(r.dif) < 0.005 ? D.text2 : r.dif > 0 ? '#EF4444' : '#10B981'
          const abrir = aberto === r.produto_id
          return (
            <Card key={r.produto_id}>
              <button onClick={() => setAberto(abrir ? null : r.produto_id)}
                style={{ width: '100%', textAlign: 'left', background: 'none', border: 'none', padding: '14px 16px', cursor: 'pointer', color: D.text, fontFamily: 'inherit' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'flex-start' }}>
                  <div style={{ minWidth: 0 }}>
                    <p style={{ fontWeight: 800, fontSize: 15, margin: 0 }}>{r.produto}</p>
                    <p style={{ color: D.text2, fontSize: 12, margin: '2px 0 0' }}>{r.fornecedor ?? 'Sem fornecedor'} · {dataCurta(r.ultima)}</p>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <p style={{ fontWeight: 800, fontSize: 16, margin: 0 }}>{r.agora != null ? BRL.format(r.agora) : '—'}</p>
                    {r.dif != null && Math.abs(r.dif) >= 0.005 ? (
                      <p style={{ color: cor, fontWeight: 800, fontSize: 12, margin: '2px 0 0' }}>
                        {r.dif > 0 ? '▲' : '▼'} {BRL.format(Math.abs(r.dif))}{r.pct != null ? ` (${r.dif > 0 ? '+' : '−'}${PCT.format(Math.abs(r.pct))}%)` : ''}
                      </p>
                    ) : (
                      <p style={{ color: D.text2, fontSize: 12, margin: '2px 0 0' }}>{r.antes == null ? 'Primeiro preço' : 'Igual'}</p>
                    )}
                  </div>
                </div>
                {r.antes != null && r.dif != null && Math.abs(r.dif) >= 0.005 && (
                  <p style={{ color: D.text2, fontSize: 12, margin: '6px 0 0' }}>
                    Antes {BRL.format(r.antes)} → agora {BRL.format(r.agora ?? 0)}{r.unidade ? ` por ${r.unidade}` : ''}
                  </p>
                )}
              </button>
              {abrir && (
                <div style={{ borderTop: `1px solid ${D.border}`, padding: '8px 16px 12px' }}>
                  {r.mudancas.map((m) => {
                    const d = m.preco_anterior != null && m.preco_novo != null ? m.preco_novo - m.preco_anterior : null
                    return (
                      <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, padding: '5px 0' }}>
                        <span style={{ color: D.text2 }}>{dataCurta(m.data_ref)} · {ORIGEM[m.origem ?? ''] ?? m.origem ?? '—'}</span>
                        <span style={{ color: D.text }}>
                          {m.preco_anterior != null ? `${BRL.format(m.preco_anterior)} → ` : ''}<b>{m.preco_novo != null ? BRL.format(m.preco_novo) : '—'}</b>
                          {d != null && Math.abs(d) >= 0.005 && <span style={{ color: d > 0 ? '#EF4444' : '#10B981', fontWeight: 700 }}> {d > 0 ? '+' : '−'}{PCT.format(Math.abs((d / (m.preco_anterior || 1)) * 100))}%</span>}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </Card>
          )
        })}
      </div>
    </Page>
  )
}
