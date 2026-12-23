'use client'
// Janela "Corrigir" do Histórico: troca o produto, a quantidade e (na entrada)
// as validades de uma movimentação. No servidor é Cancelar + lançar o certo
// numa transação só (/api/historico/corrigir).
import { useEffect, useMemo, useState } from 'react'

import { D } from '@/app/lib/theme'
import Icon from '@/app/components/ui/Icon'
import CampoData from '@/app/components/ui/CampoData'
import CampoQuantidade from '@/app/components/ui/CampoQuantidade'
import { buscarEstoque, invalidarEstoqueCache } from '@/app/lib/estoqueCache'
import { contemBusca } from '@/app/lib/busca'
import { postLancamento } from '@/app/lib/envioSeguro'

export type ItemParaCorrigir = {
  id: number
  produto_id: string | null
  produto_nome: string | null
  operacao: string
  total_antes: number | null
  total_depois: number | null
  cozinha_antes: number | null
  cozinha_depois: number | null
  lotes: Record<string, unknown>[]
}

type Produto = { id: string; nome: string; unidade: string; controla_validade: boolean; qtd_atual: number }
type Lote = { chave: string; data: string; qtd: string }

const novaChave = () => Math.random().toString(36).slice(2)

// Validades que a movimentação original pôs (para já vir preenchido)
function lotesDaOriginal(item: ItemParaCorrigir): Lote[] {
  const porData = new Map<string, number>()
  for (const l of item.lotes) {
    const acao = l.acao
    if (acao === 'lote_adicionado' && typeof l.data_validade === 'string') {
      porData.set(l.data_validade, (porData.get(l.data_validade) ?? 0) + Number(l.quantidade))
    } else if (acao === 'lote_alterado' && Array.isArray(l.data_validade) && Array.isArray(l.quantidade)) {
      const data = String(l.data_validade[1])
      const diff = Number(l.quantidade[1]) - (l.data_validade[0] === l.data_validade[1] ? Number(l.quantidade[0]) : 0)
      if (diff > 0) porData.set(data, (porData.get(data) ?? 0) + diff)
    }
  }
  return [...porData].filter(([, q]) => q > 0).map(([data, q]) => ({ chave: novaChave(), data, qtd: String(q) }))
}

export default function CorrigirMovimentacao({ item, onFechar, onFeito }: {
  item: ItemParaCorrigir
  onFechar: () => void
  onFeito: (msg: string) => void
}) {
  const quantidadeOriginal = item.operacao === 'transferencia'
    ? Math.abs((item.cozinha_depois ?? 0) - (item.cozinha_antes ?? 0))
    : Math.abs((item.total_depois ?? 0) - (item.total_antes ?? 0))

  const [produtos, setProdutos] = useState<Produto[]>([])
  const [produtoId, setProdutoId] = useState(item.produto_id ?? '')
  const [trocandoProduto, setTrocandoProduto] = useState(false)
  const [busca, setBusca] = useState('')
  const [quantidade, setQuantidade] = useState(String(quantidadeOriginal || 1))
  const [lotes, setLotes] = useState<Lote[]>(() => {
    const l = lotesDaOriginal(item)
    return l.length > 0 ? l : [{ chave: novaChave(), data: '', qtd: String(quantidadeOriginal || 1) }]
  })
  const [motivo, setMotivo] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState('')

  useEffect(() => {
    let vivo = true
    buscarEstoque().then((lista) => {
      if (!vivo) return
      setProdutos(lista.map((e) => {
        const p = (e.produtos ?? {}) as Record<string, unknown>
        return {
          id: String(e.produto_id),
          nome: String(p.nome ?? ''),
          unidade: String(p.unidade ?? ''),
          controla_validade: p.controla_validade !== false,
          qtd_atual: Number(e.qtd_atual) || 0,
        }
      }).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')))
    }).catch(() => {})
    return () => { vivo = false }
  }, [])

  const produto = produtos.find((p) => p.id === produtoId)
  const nomeProduto = produto?.nome ?? (produtoId === item.produto_id ? item.produto_nome : '') ?? ''
  const pedeValidade = item.operacao === 'entrada' && (produto ? produto.controla_validade : true)
  const qtd = Number(quantidade) || 0

  // Com 1 lote só, a quantidade dele acompanha a quantidade da correção
  useEffect(() => {
    setLotes((ls) => (ls.length === 1 && qtd > 0 ? [{ ...ls[0], qtd: String(qtd) }] : ls))
  }, [qtd])

  const filtrados = useMemo(() => produtos.filter((p) => contemBusca(p.nome, busca)).slice(0, 40), [produtos, busca])
  const somaLotes = lotes.reduce((s, l) => s + (Number(l.qtd) || 0), 0)

  const problema = !produtoId ? 'Escolha o produto'
    : qtd <= 0 ? 'Quantidade inválida'
    : pedeValidade && lotes.some((l) => !l.data) ? 'Preencha a validade'
    : pedeValidade && somaLotes !== qtd ? `As validades somam ${somaLotes}, mas a quantidade é ${qtd}`
    : ''

  const mudouAlgo = produtoId !== item.produto_id || qtd !== quantidadeOriginal
    || (pedeValidade && JSON.stringify(lotes.map((l) => [l.data, Number(l.qtd)])) !== JSON.stringify(lotesDaOriginal(item).map((l) => [l.data, Number(l.qtd)])))

  async function salvar() {
    if (problema || enviando) return
    setEnviando(true)
    setErro('')
    try {
      const { res, json } = await postLancamento('/api/historico/corrigir', {
        id: item.id,
        produto_id: produtoId,
        quantidade: qtd,
        lotes: pedeValidade ? lotes.map((l) => ({ data_validade: l.data, quantidade: Number(l.qtd) })) : [],
        motivo,
      })
      if (!res.ok || json.erro) { setErro(json.erro ?? 'Não foi possível corrigir.'); return }
      invalidarEstoqueCache()
      onFeito(`Corrigido: ${qtd} ${nomeProduto}.`)
    } catch {
      setErro('Sem conexão. Tente de novo.')
    } finally {
      setEnviando(false)
    }
  }

  const rotulo: React.CSSProperties = { color: D.text2, fontSize: 13, fontWeight: 700, margin: '0 0 6px' }
  const campo: React.CSSProperties = {
    width: '100%', height: 48, borderRadius: 12, border: `1px solid ${D.border}`, background: D.input, color: D.text,
    padding: '0 14px', fontSize: 16, fontFamily: 'inherit', boxSizing: 'border-box',
  }
  const nomeOperacao = item.operacao === 'entrada' ? 'entrada' : item.operacao === 'saida' ? 'saída' : 'transferência'

  return (
    <div role="dialog" aria-modal="true" aria-label="Corrigir movimentação" onClick={onFechar}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 60, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        width: '100%', maxWidth: 520, maxHeight: '92vh', overflowY: 'auto', background: D.bg, borderRadius: '22px 22px 0 0',
        padding: '18px 18px calc(18px + env(safe-area-inset-bottom))', display: 'flex', flexDirection: 'column', gap: 16, boxSizing: 'border-box',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: D.text, flex: 1 }}>Corrigir {nomeOperacao}</h2>
          <button onClick={onFechar} aria-label="Fechar" style={{ width: 44, height: 44, borderRadius: 22, border: 'none', background: D.card, color: D.text, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
            <Icon nome="close" size={20} />
          </button>
        </div>
        <p style={{ margin: '-8px 0 0', color: D.text2, fontSize: 13 }}>
          Era: {quantidadeOriginal} {item.produto_nome}. A original fica marcada como corrigida no histórico.
        </p>

        {/* Produto */}
        <div>
          <p style={rotulo}>Produto</p>
          {!trocandoProduto ? (
            <button onClick={() => { setTrocandoProduto(true); setBusca('') }} style={{ ...campo, display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', textAlign: 'left' }}>
              <span style={{ fontWeight: 700 }}>{nomeProduto || 'Escolher produto'}</span>
              <span style={{ color: 'var(--accent-text)', fontSize: 14, fontWeight: 700 }}>Trocar</span>
            </button>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input autoFocus value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar produto..." aria-label="Buscar produto" style={campo} />
              <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {filtrados.map((p) => (
                  <button key={p.id} onClick={() => { setProdutoId(p.id); setTrocandoProduto(false) }} style={{
                    minHeight: 44, borderRadius: 10, border: `1px solid ${p.id === produtoId ? '#6366F1' : D.border}`, background: D.card,
                    color: D.text, textAlign: 'left', padding: '8px 12px', fontSize: 15, fontFamily: 'inherit', cursor: 'pointer',
                    display: 'flex', justifyContent: 'space-between', gap: 8,
                  }}>
                    <span>{p.nome}</span><span style={{ color: D.text2, fontSize: 13 }}>{p.qtd_atual} {p.unidade}</span>
                  </button>
                ))}
                {filtrados.length === 0 && <p style={{ color: D.text2, fontSize: 14, margin: 4 }}>{produtos.length ? 'Nenhum produto com esse nome.' : 'Carregando...'}</p>}
              </div>
            </div>
          )}
        </div>

        {/* Quantidade */}
        <CampoQuantidade valor={quantidade} onMudar={setQuantidade} rotulo="Quantidade certa" />

        {/* Validades (só entrada de produto que controla validade) */}
        {pedeValidade && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <p style={{ ...rotulo, margin: 0 }}>Validade certa</p>
            {lotes.map((l, i) => (
              <div key={l.chave} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <div style={{ flex: 1 }}>
                  <CampoData value={l.data} onChange={(iso) => setLotes((ls) => ls.map((x) => x.chave === l.chave ? { ...x, data: iso } : x))} aria-label={`Validade ${i + 1}`} />
                </div>
                {lotes.length > 1 && (
                  <>
                    <input type="number" inputMode="numeric" min={1} value={l.qtd} aria-label={`Quantidade da validade ${i + 1}`}
                      onChange={(e) => setLotes((ls) => ls.map((x) => x.chave === l.chave ? { ...x, qtd: e.target.value } : x))}
                      style={{ ...campo, width: 76, textAlign: 'center', padding: 0 }} />
                    <button onClick={() => setLotes((ls) => ls.filter((x) => x.chave !== l.chave))} aria-label={`Tirar validade ${i + 1}`}
                      style={{ width: 44, height: 44, borderRadius: 12, border: `1px solid ${D.border}`, background: D.card, color: '#EF4444', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
                      <Icon nome="trash" size={18} />
                    </button>
                  </>
                )}
              </div>
            ))}
            <button onClick={() => setLotes((ls) => [...ls, { chave: novaChave(), data: '', qtd: '1' }])} style={{
              alignSelf: 'flex-start', padding: '8px 12px', borderRadius: 999, border: `1px solid ${D.border}`, background: D.card,
              color: 'var(--accent-text)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
            }}>+ Outra validade</button>
          </div>
        )}

        <div>
          <p style={rotulo}>O que estava errado? (opcional)</p>
          <input value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={300} placeholder="Ex.: era Aveia, não Avelã" style={campo} />
        </div>

        {(erro || (problema && mudouAlgo)) && (
          <p style={{ margin: 0, color: '#EF4444', fontSize: 14, fontWeight: 700 }}>{erro || problema}</p>
        )}

        <button onClick={salvar} disabled={!!problema || !mudouAlgo || enviando} style={{
          height: 54, borderRadius: 16, border: 'none', fontSize: 16, fontWeight: 800, fontFamily: 'inherit',
          background: !problema && mudouAlgo ? '#6366F1' : D.card, color: !problema && mudouAlgo ? '#fff' : D.text2,
          cursor: !problema && mudouAlgo && !enviando ? 'pointer' : 'not-allowed',
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
        }}>
          <Icon nome="tick" size={20} traco={2.6} /> {enviando ? 'Corrigindo...' : mudouAlgo ? 'Salvar correção' : 'Mude algo para corrigir'}
        </button>
      </div>
    </div>
  )
}
