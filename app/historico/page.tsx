'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { D } from '@/app/lib/theme'
import Page from '@/app/components/ui/Page'
import PageHeader from '@/app/components/ui/PageHeader'
import Card from '@/app/components/ui/Card'
import Icon from '@/app/components/ui/Icon'
import Chips from '@/app/components/ui/Chips'
import SearchBar from '@/app/components/ui/SearchBar'
import { postLancamento } from '@/app/lib/envioSeguro'
import { invalidarEstoqueCache } from '@/app/lib/estoqueCache'
import CorrigirMovimentacao from './CorrigirMovimentacao'

type Operacao = 'entrada' | 'saida' | 'transferencia' | 'ajuste' | 'cadastro' | 'edicao' | 'exclusao' | 'validade'

type Item = {
  id: number
  criado_em: string
  produto_id: string | null
  produto_nome: string | null
  operacao: Operacao
  origem: string | null
  total_antes: number | null
  total_depois: number | null
  cozinha_antes: number | null
  cozinha_depois: number | null
  detalhes: Record<string, unknown> | null
  usuario_nome: string | null
  lotes: Record<string, unknown>[]
  estornado_em?: string | null
  estornado_por_nome?: string | null
  estorno_de?: number | null
  pode_cancelar?: boolean
}

type Resposta = { itens?: Item[]; temMais?: boolean; pessoas?: { id: string; nome: string }[]; erro?: string }

const VISUAL: Record<Operacao, { rotulo: string; cor: string; icone: 'arrowDown' | 'arrowUp' | 'leftRight' | 'check' | 'edit' | 'plus' | 'trash' | 'calendar' }> = {
  entrada:       { rotulo: 'Entrada',       cor: '#10B981', icone: 'arrowDown' },
  saida:         { rotulo: 'Saída',         cor: '#EF4444', icone: 'arrowUp' },
  transferencia: { rotulo: 'Transferência', cor: '#06B6D4', icone: 'leftRight' },
  ajuste:        { rotulo: 'Ajuste',        cor: '#F59E0B', icone: 'check' },
  cadastro:      { rotulo: 'Cadastro',      cor: '#8B5CF6', icone: 'plus' },
  edicao:        { rotulo: 'Edição',        cor: '#6366F1', icone: 'edit' },
  exclusao:      { rotulo: 'Exclusão',      cor: '#64748B', icone: 'trash' },
  validade:      { rotulo: 'Validade',      cor: '#F97316', icone: 'calendar' },
}

const FILTROS_TIPO: { chave: string; label: string; ops: Operacao[] }[] = [
  { chave: 'todos', label: 'Todos', ops: [] },
  { chave: 'saida', label: 'Saídas', ops: ['saida'] },
  { chave: 'entrada', label: 'Entradas', ops: ['entrada'] },
  { chave: 'transferencia', label: 'Transferências', ops: ['transferencia'] },
  { chave: 'ajuste', label: 'Ajustes', ops: ['ajuste'] },
  { chave: 'edicao', label: 'Edições', ops: ['edicao', 'cadastro', 'exclusao'] },
  { chave: 'validade', label: 'Validades', ops: ['validade'] },
]

const PERIODOS: { chave: string; label: string; dias: number | null }[] = [
  { chave: 'hoje', label: 'Hoje', dias: 0 },
  { chave: '7', label: '7 dias', dias: 6 },
  { chave: '30', label: '30 dias', dias: 29 },
  { chave: 'tudo', label: 'Tudo', dias: null },
]

const NOMES_TELA: Record<string, string> = {
  saida: 'Dar saída', movimentacao: 'Movimentar', transferencia: 'Transferência', conferencia: 'Conferência',
  nota: 'Nota fiscal', 'lancamento-rapido': 'Lanç. rápido', balcao: 'Balcão', produto: 'Estoque', estoque: 'Estoque', cadastro: 'Cadastro',
  validades: 'Validades', scanner: 'Scanner', 'zerar-estoque': 'Zerar estoque', importado: 'Registro antigo',
  estorno: 'Cancelamento', correcao: 'Correção', 'otimizar-fotos': 'Otimizar fotos',
}

const NOMES_CAMPO: Record<string, string> = {
  nome: 'Nome', codigo_barras: 'Código de barras', unidade: 'Unidade', preco_custo: 'Preço de custo',
  controla_validade: 'Controla validade', fornecedor: 'Fornecedor', qtd_base: 'Estoque mínimo', qtd_max: 'Estoque máximo', foto: 'Foto',
}

function diaLocal(d: Date) {
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) // AAAA-MM-DD
}

function rotuloDoDia(iso: string) {
  const dia = diaLocal(new Date(iso))
  const hoje = new Date()
  const ontem = new Date(hoje.getTime() - 86_400_000)
  if (dia === diaLocal(hoje)) return 'Hoje'
  if (dia === diaLocal(ontem)) return 'Ontem'
  return new Date(iso).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' })
}

function hora(iso: string) {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
}

function diaHora(iso: string) {
  return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
}

const ehCancelamento = (i: Item) => i.origem === 'estorno' || i.estorno_de != null

/** "saída de 4 de Barca", "transferência de 2 de Água p/ Cozinha" — para a pergunta de cancelar. */
function descricaoCurta(i: Item) {
  const d = variacao(i)
  const qtd = d ? d.valor.replace(/^[+−]/, '') : ''
  const nome = i.produto_nome ?? 'produto'
  const tipo = i.operacao === 'saida' ? 'saída' : i.operacao === 'entrada' ? 'entrada' : 'transferência'
  return `${tipo} de ${qtd} de ${nome}${i.operacao === 'transferencia' && d?.rotulo ? ` ${d.rotulo}` : ''}`
}

function texto(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'sim' : 'não'
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split('-').reverse().join('/')
  return String(v)
}

function reais(v: unknown) {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : texto(v)
}

/** Quantidade que mexeu (o número grande à direita do card). */
function variacao(i: Item): { valor: string; cor: string; rotulo?: string } | null {
  const v = VISUAL[i.operacao]
  if (i.operacao === 'transferencia' && i.cozinha_antes != null && i.cozinha_depois != null) {
    const d = i.cozinha_depois - i.cozinha_antes
    return { valor: `${Math.abs(d)}`, cor: v.cor, rotulo: d >= 0 ? 'p/ Cozinha' : 'p/ Principal' }
  }
  if (i.total_antes != null && i.total_depois != null && i.total_antes !== i.total_depois) {
    const d = i.total_depois - i.total_antes
    return { valor: `${d > 0 ? '+' : '−'}${Math.abs(d)}`, cor: v.cor }
  }
  const q = i.detalhes?.quantidade
  if (typeof q === 'number' && (i.operacao === 'entrada' || i.operacao === 'saida')) {
    return { valor: `${i.operacao === 'entrada' ? '+' : '−'}${q}`, cor: v.cor }
  }
  return null
}

function linhaSaldo(i: Item) {
  if (i.total_antes == null || i.total_depois == null || i.cozinha_antes == null || i.cozinha_depois == null) return null
  const pa = i.total_antes - i.cozinha_antes
  const pd = i.total_depois - i.cozinha_depois
  const partes: string[] = []
  partes.push(pa === pd ? `Principal ${pd}` : `Principal ${pa} → ${pd}`)
  partes.push(i.cozinha_antes === i.cozinha_depois ? `Cozinha ${i.cozinha_depois}` : `Cozinha ${i.cozinha_antes} → ${i.cozinha_depois}`)
  return partes.join(' · ')
}

function descreverLote(l: Record<string, unknown>) {
  const acao = l.acao
  const onde = l.local === 'cozinha' ? ' · cozinha' : l.local === 'principal' ? ' · principal' : ''
  if (acao === 'lote_adicionado') return `Lote ${texto(l.data_validade)}${onde} adicionado (${texto(l.quantidade)} un)`
  if (acao === 'lote_removido') return `Lote ${texto(l.data_validade)}${onde} removido (${texto(l.quantidade)} un)`
  const q = Array.isArray(l.quantidade) ? l.quantidade : []
  const d = Array.isArray(l.data_validade) ? l.data_validade : []
  if (d.length === 2 && d[0] !== d[1]) return `Lote ${texto(d[0])} → ${texto(d[1])}`
  return `Lote ${texto(d[1] ?? d[0])}${onde}: ${texto(q[0])} → ${texto(q[1])} un`
}

/** Texto do "Detalhes" (edições, lotes, motivo) — usado no Excel. */
function detalhesEmTexto(i: Item): string {
  const partes: string[] = []
  if (i.operacao === 'edicao' && i.detalhes) {
    for (const [k, val] of Object.entries(i.detalhes)) {
      if (!(k in NOMES_CAMPO)) continue
      partes.push(Array.isArray(val)
        ? `${NOMES_CAMPO[k]}: ${k === 'preco_custo' ? reais(val[0]) : texto(val[0])} → ${k === 'preco_custo' ? reais(val[1]) : texto(val[1])}`
        : `${NOMES_CAMPO[k]}: ${texto(val)}`)
    }
  }
  const lotes = [...(i.operacao === 'validade' && i.detalhes ? [i.detalhes] : []), ...i.lotes]
  for (const l of lotes) partes.push(descreverLote(l))
  if (i.detalhes?.preco_unitario != null) partes.push(`Preço: ${reais(Number(i.detalhes.preco_unitario))} cada`)
  if (typeof i.detalhes?.motivo === 'string') partes.push(`Motivo: ${i.detalhes.motivo}`)
  if (i.origem === 'importado') partes.push('Registro antigo (sem saldo anterior)')
  if (i.estornado_em) partes.push(`CANCELADA por ${i.estornado_por_nome ?? '—'} em ${diaHora(i.estornado_em)}`)
  if (ehCancelamento(i)) partes.push('Cancelamento de uma movimentação anterior')
  return partes.join(' · ')
}

/** Quantidade com sinal, como número (saída = negativo), para dar para somar no Excel. */
function quantidadeNumero(i: Item): number | null {
  if (i.operacao === 'transferencia' && i.cozinha_antes != null && i.cozinha_depois != null) {
    return Math.abs(i.cozinha_depois - i.cozinha_antes)
  }
  if (i.total_antes != null && i.total_depois != null && i.total_antes !== i.total_depois) return i.total_depois - i.total_antes
  const q = i.detalhes?.quantidade
  if (typeof q === 'number' && (i.operacao === 'entrada' || i.operacao === 'saida')) return i.operacao === 'entrada' ? q : -q
  return null
}

async function gerarExcel(itens: Item[], filtrosTexto: string, cortado: boolean) {
  const XLSX = await import('xlsx')
  const linhas = itens.map((i) => {
    const v = VISUAL[i.operacao] ?? VISUAL.edicao
    const temSaldo = i.total_antes != null && i.total_depois != null && i.cozinha_antes != null && i.cozinha_depois != null
    return {
      'Data e hora': new Date(i.criado_em),
      Produto: i.produto_nome ?? 'Produto removido',
      Tipo: (ehCancelamento(i) ? 'Cancelamento · ' : '')
        + (i.operacao === 'transferencia' ? `Transferência ${variacao(i)?.rotulo ?? ''}`.trim() : v.rotulo)
        + (i.estornado_em ? ' (cancelada)' : ''),
      Quantidade: quantidadeNumero(i),
      'Principal antes': temSaldo ? i.total_antes! - i.cozinha_antes! : null,
      'Principal depois': temSaldo ? i.total_depois! - i.cozinha_depois! : null,
      'Cozinha antes': i.cozinha_antes,
      'Cozinha depois': i.cozinha_depois,
      Quem: i.usuario_nome ?? '',
      Tela: i.origem ? NOMES_TELA[i.origem] ?? i.origem : '',
      Detalhes: detalhesEmTexto(i),
    }
  })

  // O SheetJS grava a data no fuso do aparelho (o celular/PC da loja), que é o que a pessoa espera ver.
  const ws = XLSX.utils.json_to_sheet(linhas, { cellDates: true, dateNF: 'dd/mm/yyyy hh:mm' })
  ws['!cols'] = [{ wch: 17 }, { wch: 32 }, { wch: 24 }, { wch: 11 }, { wch: 15 }, { wch: 16 }, { wch: 14 }, { wch: 15 }, { wch: 14 }, { wch: 16 }, { wch: 60 }]
  if (linhas.length) ws['!autofilter'] = { ref: ws['!ref'] as string }

  const info = XLSX.utils.aoa_to_sheet([
    ['Histórico do estoque — Fluxio'],
    ['Filtros', filtrosTexto],
    ['Registros', linhas.length],
    ['Gerado em', new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })],
    ...(cortado ? [['Atenção', 'Mostrando os 2000 registros mais recentes. Use os filtros para ver o restante.']] : []),
  ])
  info['!cols'] = [{ wch: 12 }, { wch: 70 }]

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Histórico')
  XLSX.utils.book_append_sheet(wb, info, 'Filtros')
  const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
  XLSX.writeFile(wb, `historico-estoque-${hoje}.xlsx`)
}

export default function Historico() {
  const [itens, setItens] = useState<Item[]>([])
  const [pessoas, setPessoas] = useState<{ id: string; nome: string }[]>([])
  const [pagina, setPagina] = useState(0)
  const [temMais, setTemMais] = useState(false)
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState<string | null>(null)
  const [aberto, setAberto] = useState<number | null>(null)

  const [busca, setBusca] = useState('')
  const [buscaAplicada, setBuscaAplicada] = useState('')
  const [tipo, setTipo] = useState('todos')
  const [periodo, setPeriodo] = useState('30')
  const [pessoa, setPessoa] = useState('')
  const [produto, setProduto] = useState<{ id: string; nome: string } | null>(null)
  const pedido = useRef(0)
  const [gerandoExcel, setGerandoExcel] = useState(false)
  const [cancelando, setCancelando] = useState<number | null>(null)
  const [corrigindo, setCorrigindo] = useState<Item | null>(null)
  const [avisoCancel, setAvisoCancel] = useState<{ id: number; msg: string; ok: boolean } | null>(null)

  // Busca só depois que a pessoa para de digitar
  useEffect(() => {
    const t = setTimeout(() => setBuscaAplicada(busca.trim()), 350)
    return () => clearTimeout(t)
  }, [busca])

  const filtros = useMemo(() => {
    const p = new URLSearchParams()
    const ops = FILTROS_TIPO.find((f) => f.chave === tipo)?.ops ?? []
    if (ops.length) p.set('operacao', ops.join(','))
    if (pessoa) p.set('usuario', pessoa)
    if (produto) p.set('produto', produto.id)
    else if (buscaAplicada) p.set('busca', buscaAplicada)
    const dias = PERIODOS.find((x) => x.chave === periodo)?.dias
    if (dias != null) p.set('de', diaLocal(new Date(Date.now() - dias * 86_400_000)))
    return p.toString()
  }, [tipo, pessoa, produto, buscaAplicada, periodo])

  const carregar = useCallback(async (pag: number) => {
    const meu = ++pedido.current
    setCarregando(true)
    setErro(null)
    try {
      const r = await fetch(`/api/historico?${filtros}${filtros ? '&' : ''}pagina=${pag}`)
      const json = (await r.json()) as Resposta
      if (meu !== pedido.current) return // chegou depois de um filtro mais novo
      if (!r.ok || json.erro) { setErro(json.erro ?? 'Não foi possível carregar o histórico.'); return }
      setItens((atual) => (pag === 0 ? json.itens ?? [] : [...atual, ...(json.itens ?? [])]))
      setTemMais(!!json.temMais)
      setPagina(pag)
      if (json.pessoas) setPessoas(json.pessoas)
    } catch {
      if (meu === pedido.current) setErro('Sem conexão. Tente de novo.')
    } finally {
      if (meu === pedido.current) setCarregando(false)
    }
  }, [filtros])

  useEffect(() => { setAberto(null); carregar(0) }, [carregar])

  async function baixarExcel() {
    if (gerandoExcel) return
    setGerandoExcel(true)
    try {
      const r = await fetch(`/api/historico?${filtros}${filtros ? '&' : ''}exportar=1`)
      const json = (await r.json()) as Resposta
      if (!r.ok || json.erro) throw new Error(json.erro ?? 'erro')
      const partes = [
        FILTROS_TIPO.find((f) => f.chave === tipo)?.label ?? 'Todos',
        PERIODOS.find((x) => x.chave === periodo)?.label ?? '',
        pessoa ? pessoas.find((x) => x.id === pessoa)?.nome ?? '' : 'Todas as pessoas',
        produto ? `Produto: ${produto.nome}` : buscaAplicada ? `Busca: "${buscaAplicada}"` : '',
      ].filter(Boolean)
      await gerarExcel(json.itens ?? [], partes.join(' · '), !!json.temMais)
    } catch {
      setErro('Não foi possível gerar o Excel. Tente de novo.')
    } finally {
      setGerandoExcel(false)
    }
  }

  async function cancelarMovimentacao(i: Item) {
    if (cancelando) return
    const pergunta = `Cancelar a ${descricaoCurta(i)} (${diaHora(i.criado_em)})?\n\n`
      + 'O estoque e as validades voltam ao que eram antes dela. Fica registrado no histórico que você cancelou.'
    if (!window.confirm(pergunta)) return
    setCancelando(i.id)
    setAvisoCancel(null)
    try {
      const { res, json } = await postLancamento('/api/historico/estornar', { id: i.id })
      if (!res.ok || json.erro) { setAvisoCancel({ id: i.id, msg: json.erro ?? 'Não foi possível cancelar.', ok: false }); return }
      invalidarEstoqueCache()
      setAvisoCancel({ id: i.id, msg: 'Movimentação cancelada. O estoque voltou.', ok: true })
      await carregar(0)
    } catch {
      setAvisoCancel({ id: i.id, msg: 'Sem conexão. Tente de novo.', ok: false })
    } finally {
      setCancelando(null)
    }
  }

  // Agrupa por dia, mantendo a ordem
  const grupos = useMemo(() => {
    const g: { dia: string; itens: Item[] }[] = []
    for (const i of itens) {
      const dia = rotuloDoDia(i.criado_em)
      const ultimo = g[g.length - 1]
      if (ultimo && ultimo.dia === dia) ultimo.itens.push(i)
      else g.push({ dia, itens: [i] })
    }
    return g
  }, [itens])

  const estiloSelect: React.CSSProperties = {
    flex: 1, minWidth: 0, height: 40, borderRadius: 12, padding: '0 10px', fontSize: 14, fontWeight: 600,
    background: D.card, color: D.text, border: `1px solid ${D.border}`, fontFamily: 'inherit',
  }

  return (
    <Page>
      <PageHeader titulo="Histórico" subtitulo="Tudo que mudou no estoque" />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
        {produto ? (
          <button onClick={() => setProduto(null)} style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, height: 50, padding: '0 14px',
            borderRadius: 14, border: '1px solid #6366F1', background: 'var(--accent-bg)', color: 'var(--accent-text)',
            fontSize: 15, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer',
          }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Só: {produto.nome}</span>
            <Icon nome="close" size={18} />
          </button>
        ) : (
          <SearchBar value={busca} onChange={setBusca} placeholder="Buscar produto..." />
        )}

        <Chips itens={FILTROS_TIPO.map((f) => ({ chave: f.chave, label: f.label, ativo: tipo === f.chave, onClick: () => setTipo(f.chave) }))} />

        <div style={{ display: 'flex', gap: 8 }}>
          <select aria-label="Período" value={periodo} onChange={(e) => setPeriodo(e.target.value)} style={estiloSelect}>
            {PERIODOS.map((p) => <option key={p.chave} value={p.chave}>{p.label}</option>)}
          </select>
          <select aria-label="Pessoa" value={pessoa} onChange={(e) => setPessoa(e.target.value)} style={estiloSelect}>
            <option value="">Todas as pessoas</option>
            {pessoas.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
          </select>
        </div>

        <button onClick={baixarExcel} disabled={gerandoExcel || (!carregando && itens.length === 0)} style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, height: 44, borderRadius: 12,
          border: `1px solid ${D.border}`, background: D.card, color: 'var(--accent-text)', fontSize: 14, fontWeight: 700,
          fontFamily: 'inherit', cursor: gerandoExcel ? 'wait' : 'pointer', opacity: !carregando && itens.length === 0 ? 0.5 : 1,
        }}>
          <Icon nome="download" size={18} />
          {gerandoExcel ? 'Gerando planilha...' : 'Baixar Excel'}
        </button>
      </div>

      {erro && (
        <Card style={{ padding: 16, textAlign: 'center', marginBottom: 10 }}>
          <p style={{ color: '#EF4444', fontSize: 14, fontWeight: 700, margin: 0 }}>{erro}</p>
          <button onClick={() => carregar(pagina)} style={{ marginTop: 10, background: 'none', border: 'none', color: 'var(--accent-text)', fontWeight: 700, fontSize: 14, cursor: 'pointer', fontFamily: 'inherit' }}>
            Tentar de novo
          </button>
        </Card>
      )}

      {!carregando && !erro && itens.length === 0 && (
        <Card style={{ padding: 16, textAlign: 'center' }}>
          <p style={{ color: D.text2, fontSize: 14, margin: 0 }}>Nada encontrado com esses filtros.</p>
        </Card>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {grupos.map((g) => (
          <div key={g.dia + g.itens[0].id} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <p style={{ color: D.text2, fontSize: 12, fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase', margin: '10px 2px 0' }}>{g.dia}</p>
            {g.itens.map((i) => {
              const cancelamento = ehCancelamento(i)
              const cancelada = !!i.estornado_em
              const v = cancelamento
                ? { rotulo: 'Cancelamento', cor: '#64748B', icone: 'undo' as const }
                : VISUAL[i.operacao] ?? VISUAL.edicao
              const delta = variacao(i)
              const saldo = linhaSaldo(i)
              const estaAberto = aberto === i.id
              const tela = i.origem ? NOMES_TELA[i.origem] ?? i.origem : null
              const campos = i.operacao === 'edicao' && i.detalhes
                ? Object.entries(i.detalhes).filter(([k]) => k in NOMES_CAMPO)
                : []
              const loteProprio = i.operacao === 'validade' && i.detalhes ? [i.detalhes] : []
              const lotes = [...loteProprio, ...i.lotes]
              const motivo = typeof i.detalhes?.motivo === 'string' ? i.detalhes.motivo : null
              const precoUn = i.detalhes?.preco_unitario != null ? Number(i.detalhes.preco_unitario) : null
              return (
                <Card key={i.id} style={cancelada ? { opacity: 0.6 } : undefined}>
                  <button onClick={() => setAberto(estaAberto ? null : i.id)} aria-expanded={estaAberto} style={{
                    display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', width: '100%', textAlign: 'left',
                    background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', color: 'inherit',
                  }}>
                    <span style={{
                      width: 44, height: 44, borderRadius: 14, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                      background: `${v.cor}26`, color: v.cor,
                    }}>
                      <Icon nome={v.icone} size={20} traco={2.4} />
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <p style={{ color: D.text, fontSize: 15, fontWeight: 800, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {cancelada && (
                          <span style={{ fontSize: 10, fontWeight: 800, color: '#fff', background: '#64748B', borderRadius: 6, padding: '2px 6px', marginRight: 6, verticalAlign: 2 }}>CANCELADA</span>
                        )}
                        {i.produto_nome ?? 'Produto removido'}
                      </p>
                      <p style={{ color: D.text2, fontSize: 12, margin: '3px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {hora(i.criado_em)} · {i.usuario_nome ?? 'sem usuário'}{tela ? ` · ${tela}` : ''}
                      </p>
                      {saldo && (
                        <p style={{ color: D.text2, fontSize: 12, margin: '2px 0 0', fontVariantNumeric: 'tabular-nums' }}>{saldo}</p>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', flexShrink: 0 }}>
                      {delta && (
                        <span style={{ color: cancelamento ? v.cor : delta.cor, fontSize: 24, fontWeight: 800, lineHeight: 1, fontVariantNumeric: 'tabular-nums', textDecoration: cancelada ? 'line-through' : undefined }}>{delta.valor}</span>
                      )}
                      <span style={{ color: v.cor, fontSize: 11, fontWeight: 700, marginTop: delta ? 3 : 0 }}>{cancelamento ? 'Cancelamento' : delta?.rotulo ?? v.rotulo}</span>
                    </div>
                  </button>

                  {estaAberto && (
                    <div style={{ borderTop: `1px solid ${D.border}`, padding: '10px 16px 14px', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: D.text }}>
                      {campos.map(([k, val]) => (
                        <p key={k} style={{ margin: 0 }}>
                          <b>{NOMES_CAMPO[k]}:</b>{' '}
                          {Array.isArray(val)
                            ? `${k === 'preco_custo' ? reais(val[0]) : texto(val[0])} → ${k === 'preco_custo' ? reais(val[1]) : texto(val[1])}`
                            : texto(val)}
                        </p>
                      ))}
                      {lotes.map((l, n) => <p key={n} style={{ margin: 0 }}>📅 {descreverLote(l)}</p>)}
                      {precoUn != null && Number.isFinite(precoUn) && <p style={{ margin: 0 }}><b>Preço:</b> {reais(precoUn)} cada</p>}
                      {motivo && <p style={{ margin: 0 }}><b>Motivo:</b> {motivo}</p>}
                      {i.origem === 'importado' && (
                        <p style={{ margin: 0, color: D.text2 }}>Registro de antes do histórico completo: não guardava o saldo anterior.</p>
                      )}
                      {cancelada && (
                        <p style={{ margin: 0, fontWeight: 700 }}>
                          Cancelada por {i.estornado_por_nome ?? '—'} em {diaHora(i.estornado_em!)}. O estoque já voltou.
                        </p>
                      )}
                      {cancelamento && (
                        <p style={{ margin: 0, color: D.text2 }}>Este registro desfaz uma movimentação anterior (que aparece marcada como cancelada).</p>
                      )}
                      {campos.length === 0 && lotes.length === 0 && !motivo && precoUn == null && i.origem !== 'importado' && !cancelada && !cancelamento && (
                        <p style={{ margin: 0, color: D.text2 }}>Sem outros detalhes.</p>
                      )}
                      {i.produto_id && !produto && (
                        <button onClick={() => setProduto({ id: i.produto_id!, nome: i.produto_nome ?? 'Produto' })} style={{
                          alignSelf: 'flex-start', marginTop: 4, padding: '6px 12px', borderRadius: 999, border: `1px solid ${D.border}`,
                          background: D.card, color: 'var(--accent-text)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
                        }}>
                          Ver só este produto
                        </button>
                      )}
                      {i.origem === 'correcao' && i.detalhes?.corrige != null && (
                        <p style={{ margin: 0, color: D.text2 }}>Este registro é a correção de um lançamento errado (que aparece marcado como cancelado).</p>
                      )}
                      {i.pode_cancelar && (
                        <button onClick={() => { setAvisoCancel(null); setCorrigindo(i) }} disabled={cancelando != null} style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 6, height: 42,
                          borderRadius: 12, border: 'none', background: '#6366F1', color: '#fff',
                          fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
                        }}>
                          <Icon nome="edit" size={16} traco={2.4} />
                          Corrigir (produto, quantidade{i.operacao === 'entrada' ? ' ou validade' : ''})
                        </button>
                      )}
                      {i.pode_cancelar && (
                        <button onClick={() => cancelarMovimentacao(i)} disabled={cancelando != null} style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 6, height: 42,
                          borderRadius: 12, border: '1px solid #EF4444', background: 'transparent', color: '#EF4444',
                          fontSize: 14, fontWeight: 700, cursor: cancelando != null ? 'wait' : 'pointer', fontFamily: 'inherit',
                        }}>
                          <Icon nome="undo" size={16} traco={2.4} />
                          {cancelando === i.id ? 'Cancelando...' : 'Cancelar esta movimentação'}
                        </button>
                      )}
                      {avisoCancel?.id === i.id && (
                        <p style={{ margin: 0, fontWeight: 700, color: avisoCancel.ok ? '#10B981' : '#EF4444' }}>{avisoCancel.msg}</p>
                      )}
                    </div>
                  )}
                </Card>
              )
            })}
          </div>
        ))}
      </div>

      {carregando && (
        <p style={{ color: D.text2, fontSize: 14, textAlign: 'center', marginTop: 20 }}>Carregando...</p>
      )}

      {!carregando && temMais && (
        <button onClick={() => carregar(pagina + 1)} style={{
          width: '100%', height: 48, marginTop: 14, borderRadius: 14, border: `1px solid ${D.border}`, background: D.card,
          color: 'var(--accent-text)', fontSize: 15, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
        }}>
          Carregar mais
        </button>
      )}
      {corrigindo && (
        <CorrigirMovimentacao
          item={corrigindo}
          onFechar={() => setCorrigindo(null)}
          onFeito={async (msg) => {
            const id = corrigindo.id
            setCorrigindo(null)
            setAvisoCancel({ id, msg, ok: true })
            await carregar(0)
          }}
        />
      )}
    </Page>
  )
}
