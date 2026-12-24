'use client'
// Balcão — tela única para o dia a dia: lista de todos os produtos, busca por
// nome e leitor de código de barras sempre ligado (leitor USB/Bluetooth funciona
// como teclado: bipou → abre o produto, sem tocar em nada; câmera também).
//
// Dois modos:
//   Um por vez    bipou/tocou → Retirar | Transferir | Entrada → quantidade,
//                 lugar e validade → lança na hora.
//   Juntar vários bipa tudo que pegou (cada bip soma 1 no carrinho) → revisa
//                 quantidades, lugares e validades → "Lançar tudo".
// A validade é SEMPRE perguntada (entrada: data; retirada: de qual lote — já
// abre com o que vence primeiro marcado, é só conferir).
//
// Grava pela mesma rota do Lançamento rápido (/api/lancamento-rapido/lancar),
// que confere a permissão de cada item e não grava duas vezes. Os botões que
// aparecem dependem da permissão do usuário; Entrada: admin ou quem tem Movimentação.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { D } from '@/app/lib/theme'
import Pagina from '@/app/components/ui/Page'
import PageHeader from '@/app/components/ui/PageHeader'
import Icon from '@/app/components/ui/Icon'
import FotoThumb from '@/app/components/FotoThumb'
import CampoQuantidade from '@/app/components/ui/CampoQuantidade'
import EscolhaLocal, { type Local } from '@/app/components/ui/EscolhaLocal'
import BarcodeCameraButton from '@/app/components/BarcodeCameraButton'
import ModalLotes, { type LoteAdd, type LoteRemover } from '@/app/components/ModalLotes'
import { buscarEstoque, invalidarEstoqueCache } from '@/app/lib/estoqueCache'
import { type Validade, formatarDataCurta, controlaValidade, lotesDoLugar } from '@/app/lib/validades'
import { postLancamento } from '@/app/lib/envioSeguro'
import { FUNCOES, podeAcessar } from '@/app/lib/permissoes'

type Item = {
  id: string
  produto_id: string
  qtd_atual: number
  qtd_cozinha: number
  produtos: {
    nome: string; unidade: string; foto_url: string | null; codigo_barras: string | null
    controla_validade?: boolean | null; fornecedores: { nome: string } | null
  } | null
}

type Acao = 'saida' | 'transferencia' | 'entrada'
type Linha = {
  key: string
  produto_id: string
  acao: Acao
  qtd: number
  /** saída/entrada: onde; transferência: de onde sai (vai para o outro lugar) */
  local: Local
  lotesAdd?: LoteAdd[]
  lotesRemover?: LoteRemover[]
  /** validade conferida para esta quantidade */
  validadeOk: boolean
  /** pegou validade fora da ordem e confirmou: data da que vencia antes */
  foraDaOrdem?: string | null
  erro?: string
}

const COR: Record<Acao, string> = { saida: '#EF4444', transferencia: '#06B6D4', entrada: '#10B981' }
const NOME: Record<Acao, string> = { saida: 'Retirar', transferencia: 'Transferir', entrada: 'Entrada' }
const ICONE: Record<Acao, string> = { saida: 'boxOut', transferencia: 'leftRight', entrada: 'plus' }

const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const outro = (l: Local): Local => (l === 'principal' ? 'cozinha' : 'principal')
const principalDe = (i: Item) => i.qtd_atual - (i.qtd_cozinha ?? 0)
const disponivel = (i: Item, l: Local) => (l === 'cozinha' ? i.qtd_cozinha ?? 0 : principalDe(i))
/** Entrada pede validade sempre (produto com validade); saída e transferência,
 *  quando tem lote no lugar de onde sai (ninguém escolhe por elas). */
const precisaValidade = (i: Item | undefined, acao: Acao, local: Local, vs: Validade[]) =>
  controlaValidade(i?.produtos) && (acao === 'entrada' || lotesDoLugar(vs, local).length > 0)
let seq = 0
const novaKey = () => `l${Date.now()}-${seq++}`

/** Leitor de código de barras = teclado muito rápido + Enter. */
const GAP_LEITOR_MS = 60
const MIN_CODIGO = 4

export default function Balcao() {
  const [itens, setItens] = useState<Item[]>([])
  const [validades, setValidades] = useState<Record<string, Validade[]>>({})
  const [carregando, setCarregando] = useState(true)
  const [erroCarga, setErroCarga] = useState('')
  const [pode, setPode] = useState<Record<Acao, boolean>>({ saida: false, transferencia: false, entrada: false })
  const [busca, setBusca] = useState('')
  const [modo, setModo] = useState<'um' | 'varios'>('um')
  const [acaoVarios, setAcaoVarios] = useState<Acao>('saida')
  const [carrinho, setCarrinho] = useState<Linha[]>([])
  const [revisando, setRevisando] = useState(false)
  // Modo "um por vez": produto aberto e a linha sendo montada
  const [aberto, setAberto] = useState<{ produto_id: string; acao: Acao | null; qtd: string; local: Local } | null>(null)
  // Validade sendo perguntada: de uma linha do carrinho ou da linha do "um por vez"
  const [lotesDe, setLotesDe] = useState<{ linha: Linha; depois: 'enviar-uma' | 'seguir-carrinho' | 'so-salvar' } | null>(null)
  const [enviando, setEnviando] = useState(false)
  const [aviso, setAviso] = useState<{ msg: string; ok: boolean } | null>(null)
  // "Desfazer" do último lançamento (10 s na tela)
  const [desfazer, setDesfazer] = useState<{ produto_ids: string[]; linhas: number; texto: string; id: number } | null>(null)
  const [desfazendo, setDesfazendo] = useState(false)
  const buscaRef = useRef<HTMLInputElement>(null)
  // Botão roxo do meio da barra de baixo, quando já está no Balcão: abre a câmera
  const abrirCameraRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    const abrir = () => abrirCameraRef.current?.()
    window.addEventListener('fluxio:abrir-camera', abrir)
    return () => window.removeEventListener('fluxio:abrir-camera', abrir)
  }, [])

  const porId = useMemo(() => new Map(itens.map((i) => [i.produto_id, i])), [itens])
  const acoesPermitidas = (['saida', 'transferencia', 'entrada'] as Acao[]).filter((a) => pode[a])

  // ── Carga ──────────────────────────────────────────────────────────────────
  const carregar = useCallback(async (forcar = false) => {
    try {
      const [est, vals] = await Promise.all([
        buscarEstoque(forcar) as Promise<unknown> as Promise<Item[]>,
        fetch('/api/validades/todos', { cache: 'no-store' }).then((r) => r.json()),
      ])
      setItens([...est].sort((a, b) => (a.produtos?.nome ?? '').localeCompare(b.produtos?.nome ?? '', 'pt-BR')))
      const mapa: Record<string, Validade[]> = {}
      if (Array.isArray(vals)) for (const v of vals as Validade[]) (mapa[v.produto_id] ??= []).push(v)
      setValidades(mapa)
      setErroCarga('')
    } catch (e) {
      setErroCarga(e instanceof Error ? e.message : 'Erro ao carregar')
    } finally {
      setCarregando(false)
    }
  }, [])

  useEffect(() => {
    carregar()
    fetch('/api/auth/me', { cache: 'no-store' }).then((r) => r.json()).then((me) => {
      const f = (id: string) => FUNCOES.find((x) => x.id === id)!
      const p = (id: string) => podeAcessar(f(id), me.perfil, me.permissoes)
      // Entrada no Balcão: admin ou quem tem Movimentação ligada em Equipe
      // (ex.: responsável pela conferência). O resto só retira e transfere.
      const entrada = me.perfil === 'admin' || p('movimentacao')
      const permitidas = { entrada, saida: p('movimentacao') || p('saida'), transferencia: p('transferencia') }
      setPode(permitidas)
      if (!permitidas.saida) setAcaoVarios(permitidas.transferencia ? 'transferencia' : 'entrada')
    }).catch(() => {})
  }, [carregar])

  const mostrarAviso = useCallback((msg: string, ok: boolean) => {
    setAviso({ msg, ok })
    window.setTimeout(() => setAviso((a) => (a?.msg === msg ? null : a)), ok ? 2500 : 5000)
  }, [])

  // ── Produto escolhido (toque, busca ou bip) ────────────────────────────────
  const escolher = useCallback((item: Item) => {
    navigator.vibrate?.(40)
    setBusca('')
    if (modo === 'varios') {
      setCarrinho((c) => {
        const i = c.findIndex((l) => l.produto_id === item.produto_id && l.acao === acaoVarios)
        if (i >= 0) {
          const nova = [...c]
          // quantidade mudou: a validade precisa ser conferida de novo
          nova[i] = { ...nova[i], qtd: nova[i].qtd + 1, validadeOk: false, lotesAdd: undefined, lotesRemover: undefined, erro: undefined }
          return nova
        }
        const local: Local = acaoVarios !== 'entrada' && principalDe(item) <= 0 && (item.qtd_cozinha ?? 0) > 0 ? 'cozinha' : 'principal'
        return [...c, { key: novaKey(), produto_id: item.produto_id, acao: acaoVarios, qtd: 1, local, validadeOk: false }]
      })
      mostrarAviso(`+1 ${item.produtos?.nome ?? ''}`, true)
      return
    }
    const so = acoesPermitidas.length === 1 ? acoesPermitidas[0] : null
    const local: Local = principalDe(item) <= 0 && (item.qtd_cozinha ?? 0) > 0 ? 'cozinha' : 'principal'
    setLotesDe(null)
    setAberto({ produto_id: item.produto_id, acao: so, qtd: '1', local: so === 'entrada' ? 'principal' : local })
  }, [modo, acaoVarios, acoesPermitidas, mostrarAviso])

  const porCodigo = useCallback(async (codigoBruto: string) => {
    const codigo = codigoBruto.trim()
    if (!codigo) return
    const achado = itens.find((i) => (i.produtos?.codigo_barras ?? '').trim() === codigo)
    if (achado) { escolher(achado); return }
    try {
      const r = await fetch(`/api/produto/barcode?codigo=${encodeURIComponent(codigo)}`, { cache: 'no-store' })
      const j = await r.json()
      const item = r.ok ? porId.get(j.produto_id ?? j.id) : undefined
      if (item) { escolher(item); return }
    } catch { /* cai no aviso abaixo */ }
    navigator.vibrate?.([80, 60, 80])
    mostrarAviso(`Código ${codigo} não cadastrado`, false)
  }, [itens, porId, escolher, mostrarAviso])

  // Leitor USB/Bluetooth: escuta a tela toda. Se o foco estiver num campo que
  // não é a busca (quantidade, data...), deixa o campo receber.
  const buffer = useRef({ texto: '', ultimo: 0 })
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const alvo = e.target as HTMLElement | null
      const emCampo = !!alvo && (alvo.tagName === 'INPUT' || alvo.tagName === 'TEXTAREA' || alvo.isContentEditable)
      if (emCampo && alvo !== buscaRef.current) return
      if (alvo === buscaRef.current) return // a busca trata o Enter dela
      if (lotesDe) return
      const agora = Date.now()
      const b = buffer.current
      if (e.key === 'Enter') {
        if (b.texto.length >= MIN_CODIGO && agora - b.ultimo < 300) {
          e.preventDefault()
          porCodigo(b.texto)
        }
        b.texto = ''
        return
      }
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return
      const rapido = agora - b.ultimo <= GAP_LEITOR_MS
      b.texto = rapido ? b.texto + e.key : e.key
      b.ultimo = agora
      // Digitou fora de qualquer campo (teclado ou leitor): já vai para a busca,
      // sem precisar tocar na barra de cima.
      if (!emCampo && !aberto && buscaRef.current) {
        e.preventDefault()
        const campo = buscaRef.current
        setBusca((atual) => (rapido ? atual : '') + e.key)
        campo.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [porCodigo, lotesDe, aberto])

  function enterNaBusca(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const termo = busca.trim()
    if (!termo) return
    if (/^\d{4,}$/.test(termo)) { porCodigo(termo); setBusca(''); return }
    if (filtrados.length === 1) { escolher(filtrados[0]); return }
    // Código de barras com letras (lido pelo leitor) que não bate com nenhum nome
    if (filtrados.length === 0 && /^\S{4,}$/.test(termo)) { porCodigo(termo); setBusca('') }
  }

  const filtrados = useMemo(() => {
    const t = semAcento(busca.trim())
    if (!t) return itens
    return itens.filter((i) => semAcento(i.produtos?.nome ?? '').includes(t) || (i.produtos?.codigo_barras ?? '').includes(t))
  }, [itens, busca])

  // ── Envio ──────────────────────────────────────────────────────────────────
  async function enviar(linhas: Linha[]): Promise<boolean> {
    if (!linhas.length) return true
    setEnviando(true)
    try {
      const corpo = linhas.map((l) => l.acao === 'transferencia'
        ? { key: l.key, tipo: 'transferencia', produto_id: l.produto_id, quantidade: l.qtd, destino: outro(l.local),
            ...(l.lotesRemover ? { lotes_remover: l.lotesRemover } : {}), fora_da_ordem: l.foraDaOrdem ?? null }
        : {
            key: l.key, tipo: l.acao, produto_id: l.produto_id, quantidade: l.qtd, local: l.local,
            ...(l.acao === 'entrada' ? { lotes_add: l.lotesAdd ?? [] } : l.lotesRemover ? { lotes_remover: l.lotesRemover } : {}),
            fora_da_ordem: l.acao === 'saida' ? l.foraDaOrdem ?? null : null,
          })
      const { res, json } = await postLancamento('/api/lancamento-rapido/lancar', { itens: corpo })
      if (json.cancelado) return false
      if (!res.ok || json.erro) { mostrarAviso(String(json.erro ?? 'Erro ao lançar'), false); return false }
      const resultados = (json.resultados ?? []) as { key: string; ok: boolean; erro?: string }[]
      const okKeys = new Set(resultados.filter((r) => r.ok).map((r) => r.key))
      const erros = new Map(resultados.filter((r) => !r.ok).map((r) => [r.key, r.erro ?? 'Erro']))
      setCarrinho((c) => c.filter((l) => !okKeys.has(l.key)).map((l) => (erros.has(l.key) ? { ...l, erro: erros.get(l.key) } : l)))
      invalidarEstoqueCache()
      await carregar(true)
      if (erros.size) {
        mostrarAviso(okKeys.size ? `${okKeys.size} lançado(s), ${erros.size} com erro` : [...erros.values()][0], false)
        return false
      }
      navigator.vibrate?.(60)
      const texto = linhas.length === 1 ? `${NOME[linhas[0].acao]}: ${linhas[0].qtd} ${porId.get(linhas[0].produto_id)?.produtos?.nome ?? ''} ✓` : `${linhas.length} itens lançados ✓`
      const id = Date.now()
      setAviso(null)
      setDesfazer({ produto_ids: linhas.map((l) => l.produto_id), linhas: linhas.length, texto, id })
      window.setTimeout(() => setDesfazer((d) => (d?.id === id ? null : d)), 10_000)
      return true
    } finally {
      setEnviando(false)
    }
  }

  async function desfazerUltimo() {
    if (!desfazer || desfazendo) return
    setDesfazendo(true)
    try {
      const { res, json } = await postLancamento('/api/balcao/desfazer', { produto_ids: desfazer.produto_ids, linhas: desfazer.linhas })
      setDesfazer(null)
      if (json.cancelado) return
      if (!res.ok || json.erro) { mostrarAviso(String(json.erro ?? 'Não foi possível desfazer'), false); return }
      invalidarEstoqueCache()
      await carregar(true)
      navigator.vibrate?.([40, 40, 40])
      mostrarAviso(json.falhas?.length ? `Desfeito em parte: ${json.falhas[0]}` : 'Desfeito. O estoque voltou.', !json.falhas?.length)
    } catch {
      mostrarAviso('Sem conexão. Tente de novo.', false)
    } finally {
      setDesfazendo(false)
    }
  }

  // "Um por vez": confirmar a quantidade → validade (se tiver) → lança
  function confirmarUm() {
    if (!aberto?.acao) return
    const item = porId.get(aberto.produto_id)
    const qtd = Math.floor(Number(aberto.qtd))
    if (!item || !(qtd > 0)) return
    const linha: Linha = { key: novaKey(), produto_id: item.produto_id, acao: aberto.acao, qtd, local: aberto.local, validadeOk: false }
    if (precisaValidade(item, aberto.acao, aberto.local, validades[item.produto_id] ?? [])) { setLotesDe({ linha, depois: 'enviar-uma' }); return }
    enviar([linha]).then((ok) => { if (ok) setAberto(null) })
  }

  // "Juntar vários": pede a validade das linhas que faltam, uma por vez, e lança
  function lancarCarrinho(c = carrinho) {
    const falta = c.find((l) => !l.validadeOk && precisaValidade(porId.get(l.produto_id), l.acao, l.local, validades[l.produto_id] ?? []))
    if (falta) { setLotesDe({ linha: falta, depois: 'seguir-carrinho' }); return }
    enviar(c).then((ok) => { if (ok) setRevisando(false) })
  }

  function validadeConfirmada(lotesAdd: LoteAdd[], lotesRemover: LoteRemover[], foraDaOrdem?: string | null) {
    if (!lotesDe) return
    const linha: Linha = { ...lotesDe.linha, lotesAdd, lotesRemover, foraDaOrdem: foraDaOrdem ?? null, validadeOk: true, erro: undefined }
    const depois = lotesDe.depois
    setLotesDe(null)
    if (depois === 'enviar-uma') { enviar([linha]).then((ok) => { if (ok) setAberto(null) }); return }
    const nova = carrinho.map((l) => (l.key === linha.key ? linha : l))
    setCarrinho(nova)
    if (depois === 'seguir-carrinho') lancarCarrinho(nova)
  }

  function mudarLinha(key: string, mudar: Partial<Linha>) {
    setCarrinho((c) => c.map((l) => (l.key === key ? { ...l, ...mudar, validadeOk: false, lotesAdd: undefined, lotesRemover: undefined, foraDaOrdem: null, erro: undefined } : l)))
  }

  const problemaLinha = (l: Linha): string | null => {
    const item = porId.get(l.produto_id)
    if (!item) return 'Produto não encontrado'
    if (l.acao !== 'entrada' && l.qtd > disponivel(item, l.local)) return `Só tem ${disponivel(item, l.local)} ${l.local === 'cozinha' ? 'na cozinha' : 'no principal'}`
    return null
  }
  const carrinhoTemProblema = carrinho.some((l) => problemaLinha(l))
  const totalUnidades = carrinho.reduce((s, l) => s + l.qtd, 0)

  // ── Tela ───────────────────────────────────────────────────────────────────
  const itemAberto = aberto ? porId.get(aberto.produto_id) : undefined
  const qtdAberto = Math.floor(Number(aberto?.qtd)) || 0
  const maxAberto = itemAberto && aberto?.acao && aberto.acao !== 'entrada' ? disponivel(itemAberto, aberto.local) : undefined
  const excedeu = maxAberto != null && qtdAberto > maxAberto

  return (
    <Pagina>
      <PageHeader titulo="Balcão" subtitulo="Bipe ou toque no produto" voltarPara="/?menu=1"
        acao={<BarcodeCameraButton instanceId="balcao-camera" onScanned={porCodigo} renderTrigger={(abrir) => { abrirCameraRef.current = abrir; return (
          <button type="button" onClick={abrir} aria-label="Ler código com a câmera"
            style={{ width: 44, height: 44, borderRadius: 14, border: 'none', background: '#6366F1', color: '#fff', cursor: 'pointer', display: 'grid', placeItems: 'center' }}>
            <Icon nome="camera" size={22} cor="#fff" />
          </button>
        ) }} />} />

      {/* Modo */}
      <div role="radiogroup" aria-label="Modo" style={{ display: 'flex', background: D.input, borderRadius: 16, padding: 4, gap: 4, marginBottom: 10 }}>
        {([['um', 'Um por vez'], ['varios', 'Juntar vários']] as const).map(([m, rotulo]) => (
          <button key={m} type="button" role="radio" aria-checked={modo === m} onClick={() => { setModo(m); setAberto(null) }}
            style={{ flex: 1, padding: '10px 8px', borderRadius: 12, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, fontWeight: 800,
              background: modo === m ? '#6366F1' : 'transparent', color: modo === m ? '#fff' : D.text2 }}>
            {rotulo}
          </button>
        ))}
      </div>

      {/* No "juntar vários": o que cada bip faz */}
      {modo === 'varios' && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          {acoesPermitidas.map((a) => (
            <button key={a} type="button" onClick={() => setAcaoVarios(a)} aria-pressed={acaoVarios === a}
              style={{ flex: 1, padding: '8px 4px', borderRadius: 12, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 700,
                border: `2px solid ${acaoVarios === a ? COR[a] : D.border}`, background: acaoVarios === a ? COR[a] : D.card, color: acaoVarios === a ? '#fff' : D.text }}>
              {NOME[a]}
            </button>
          ))}
        </div>
      )}

      {/* Busca */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: D.card, border: `1px solid ${D.border}`, borderRadius: 16, padding: '0 14px', marginBottom: 12 }}>
        <Icon nome="search" size={18} cor="var(--text2)" />
        <input ref={buscaRef} autoFocus value={busca} onChange={(e) => setBusca(e.target.value)} onKeyDown={enterNaBusca}
          placeholder="Buscar pelo nome ou bipar…" aria-label="Buscar produto" inputMode="search" enterKeyHint="search"
          style={{ flex: 1, border: 'none', outline: 'none', background: 'transparent', color: D.text, fontSize: 16, padding: '14px 0', fontFamily: 'inherit' }} />
        {busca && <button type="button" onClick={() => setBusca('')} aria-label="Limpar busca" style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: D.text2 }}><Icon nome="close" size={18} /></button>}
      </div>

      {carregando && <p style={{ color: D.text2, textAlign: 'center', padding: 24 }}>Carregando…</p>}
      {erroCarga && <p style={{ color: '#EF4444', textAlign: 'center', padding: 12 }}>{erroCarga}</p>}

      {/* Lista */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingBottom: carrinho.length ? 150 : 90 }}>
        {filtrados.map((i) => {
          const vs = validades[i.produto_id] ?? []
          const noCarrinho = carrinho.filter((l) => l.produto_id === i.produto_id).reduce((s, l) => s + l.qtd, 0)
          return (
            <button key={i.produto_id} type="button" onClick={() => escolher(i)}
              style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit',
                background: D.card, border: `1px solid ${noCarrinho ? '#6366F1' : D.border}`, borderRadius: 16, padding: 10 }}>
              <FotoThumb src={i.produtos?.foto_url ?? null} size={44} radius={12} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ margin: 0, color: D.text, fontWeight: 700, fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.produtos?.nome}</p>
                <p style={{ margin: '2px 0 0', color: D.text2, fontSize: 12 }}>
                  Principal {principalDe(i)} · Cozinha {i.qtd_cozinha ?? 0} · {i.produtos?.unidade}
                  {controlaValidade(i.produtos) && vs.length > 0 && ` · Val. ${formatarDataCurta(vs[0].data_validade)}`}
                </p>
              </div>
              {noCarrinho > 0
                ? <span style={{ background: '#6366F1', color: '#fff', borderRadius: 999, padding: '4px 10px', fontWeight: 800, fontSize: 14 }}>{noCarrinho}</span>
                : <span style={{ color: i.qtd_atual > 0 ? D.text : '#EF4444', fontWeight: 800, fontSize: 20 }}>{i.qtd_atual}</span>}
            </button>
          )
        })}
        {!carregando && filtrados.length === 0 && <p style={{ color: D.text2, textAlign: 'center', padding: 24 }}>Nenhum produto com “{busca}”</p>}
      </div>

      {/* Aviso rápido */}
      {desfazer && !aviso && (
        <div role="status" style={{ position: 'fixed', left: '50%', transform: 'translateX(-50%)', top: 16, zIndex: 90, maxWidth: 440, width: 'calc(100% - 32px)',
          background: '#10B981', color: '#fff', borderRadius: 14, padding: '8px 8px 8px 16px', fontWeight: 700, boxShadow: '0 6px 24px rgba(0,0,0,0.3)',
          display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ flex: 1 }}>{desfazer.texto}</span>
          <button type="button" onClick={desfazerUltimo} disabled={desfazendo}
            style={{ minHeight: 44, padding: '0 16px', borderRadius: 10, border: 'none', background: '#fff', color: '#047857', fontWeight: 800, fontSize: 15, cursor: 'pointer', fontFamily: 'inherit' }}>
            {desfazendo ? 'Desfazendo...' : 'Desfazer'}
          </button>
        </div>
      )}
      {aviso && (
        <div role="status" style={{ position: 'fixed', left: '50%', transform: 'translateX(-50%)', top: 16, zIndex: 90, maxWidth: 440, width: 'calc(100% - 32px)',
          background: aviso.ok ? '#10B981' : '#EF4444', color: '#fff', borderRadius: 14, padding: '12px 16px', fontWeight: 700, textAlign: 'center', boxShadow: '0 6px 24px rgba(0,0,0,0.3)' }}>
          {aviso.msg}
        </div>
      )}

      {/* Barra do carrinho */}
      {modo === 'varios' && carrinho.length > 0 && !revisando && (
        <div style={{ position: 'fixed', left: 0, right: 0, bottom: 84, zIndex: 40, display: 'flex', justifyContent: 'center', padding: '0 16px' }}>
          <button type="button" onClick={() => setRevisando(true)}
            style={{ width: '100%', maxWidth: 448, padding: '16px', borderRadius: 18, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
              background: '#6366F1', color: '#fff', fontSize: 16, fontWeight: 800, boxShadow: '0 8px 30px rgba(99,102,241,0.45)' }}>
            {carrinho.length} {carrinho.length === 1 ? 'produto' : 'produtos'} · {totalUnidades} un. — Revisar e lançar
          </button>
        </div>
      )}

      {/* Um por vez: o que fazer com o produto */}
      {aberto && itemAberto && !lotesDe && (
        <Folha onFechar={() => setAberto(null)}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16 }}>
            <FotoThumb src={itemAberto.produtos?.foto_url ?? null} size={52} radius={14} />
            <div style={{ minWidth: 0 }}>
              <p style={{ margin: 0, color: D.text, fontWeight: 800, fontSize: 18 }}>{itemAberto.produtos?.nome}</p>
              <p style={{ margin: '2px 0 0', color: D.text2, fontSize: 13 }}>Principal {principalDe(itemAberto)} · Cozinha {itemAberto.qtd_cozinha ?? 0} · {itemAberto.produtos?.unidade}</p>
            </div>
          </div>

          {!aberto.acao ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {acoesPermitidas.map((a) => (
                <button key={a} type="button"
                  onClick={() => setAberto({ ...aberto, acao: a, local: a === 'entrada' ? 'principal' : aberto.local })}
                  style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '18px 16px', borderRadius: 16, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
                    background: COR[a], color: '#fff', fontSize: 18, fontWeight: 800 }}>
                  <Icon nome={ICONE[a]} size={22} cor="#fff" /> {NOME[a]}
                </button>
              ))}
              {acoesPermitidas.length === 0 && <p style={{ color: D.text2 }}>Seu usuário não tem permissão para lançar.</p>}
            </div>
          ) : (
            <>
              <p style={{ color: COR[aberto.acao], fontWeight: 800, fontSize: 13, textTransform: 'uppercase', letterSpacing: 1, margin: '0 0 10px' }}>{NOME[aberto.acao]}</p>
              <EscolhaLocal valor={aberto.local} onChange={(local) => setAberto({ ...aberto, local })}
                principal={principalDe(itemAberto)} cozinha={itemAberto.qtd_cozinha ?? 0} unidade={itemAberto.produtos?.unidade}
                rotulo={aberto.acao === 'entrada' ? 'Onde vai guardar?' : aberto.acao === 'saida' ? 'De onde está saindo?' : `Sai de onde? (vai para ${aberto.local === 'principal' ? 'a cozinha' : 'o principal'})`}
                cor={COR[aberto.acao]} />
              <CampoQuantidade valor={aberto.qtd} onMudar={(qtd) => setAberto({ ...aberto, qtd })} max={maxAberto} autoFocus onEnter={confirmarUm} />
              {excedeu && <p style={{ color: '#EF4444', fontSize: 13, fontWeight: 600, margin: '8px 0 0' }}>Só tem {maxAberto} {aberto.local === 'cozinha' ? 'na cozinha' : 'no principal'}.</p>}
              <button type="button" onClick={confirmarUm} disabled={enviando || qtdAberto < 1 || excedeu}
                style={{ width: '100%', marginTop: 16, padding: 16, borderRadius: 16, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 16, fontWeight: 800,
                  background: COR[aberto.acao], color: '#fff', opacity: enviando || qtdAberto < 1 || excedeu ? 0.5 : 1 }}>
                {enviando ? 'Lançando…' : precisaValidade(itemAberto, aberto.acao, aberto.local, validades[itemAberto.produto_id] ?? []) ? 'Continuar — validade' : `Confirmar ${NOME[aberto.acao].toLowerCase()}`}
              </button>
              {acoesPermitidas.length > 1 && (
                <button type="button" onClick={() => setAberto({ ...aberto, acao: null })} style={{ ...botaoSecundario, marginTop: 10 }}>Trocar ação</button>
              )}
            </>
          )}
        </Folha>
      )}

      {/* Juntar vários: revisar */}
      {revisando && !lotesDe && (
        <Folha onFechar={() => setRevisando(false)}>
          <p style={{ color: D.text, fontWeight: 800, fontSize: 18, margin: '0 0 12px' }}>Revisar ({carrinho.length})</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {carrinho.map((l) => {
              const item = porId.get(l.produto_id)
              const prob = problemaLinha(l)
              const pedeVal = precisaValidade(item, l.acao, l.local, validades[l.produto_id] ?? [])
              return (
                <div key={l.key} style={{ border: `1px solid ${l.erro || prob ? '#EF4444' : D.border}`, borderRadius: 14, padding: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ background: COR[l.acao], color: '#fff', borderRadius: 8, padding: '2px 8px', fontSize: 11, fontWeight: 800 }}>{NOME[l.acao]}</span>
                    <p style={{ flex: 1, margin: 0, color: D.text, fontWeight: 700, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item?.produtos?.nome ?? '?'}</p>
                    <button type="button" aria-label="Tirar da lista" onClick={() => setCarrinho((c) => c.filter((x) => x.key !== l.key))}
                      style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: D.text2 }}><Icon nome="trash" size={18} /></button>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <button type="button" aria-label="Menos" onClick={() => l.qtd > 1 && mudarLinha(l.key, { qtd: l.qtd - 1 })} style={botaoQtd}>−</button>
                      <span style={{ minWidth: 28, textAlign: 'center', fontWeight: 800, color: D.text, fontSize: 16 }}>{l.qtd}</span>
                      <button type="button" aria-label="Mais" onClick={() => mudarLinha(l.key, { qtd: l.qtd + 1 })} style={botaoQtd}>+</button>
                    </div>
                    <button type="button" onClick={() => mudarLinha(l.key, { local: outro(l.local) })}
                      style={{ ...botaoQtd, width: 'auto', padding: '0 10px', fontSize: 12, fontWeight: 700 }}>
                      {l.acao === 'transferencia'
                        ? `${l.local === 'principal' ? 'Principal → Cozinha' : 'Cozinha → Principal'}`
                        : l.local === 'principal' ? 'Principal' : 'Cozinha'} ⇄
                    </button>
                    {pedeVal && (
                      <button type="button" onClick={() => setLotesDe({ linha: l, depois: 'so-salvar' })}
                        style={{ ...botaoQtd, width: 'auto', padding: '0 10px', fontSize: 12, fontWeight: 700,
                          background: l.validadeOk ? 'rgba(16,185,129,0.15)' : 'rgba(245,158,11,0.15)', color: l.validadeOk ? '#10B981' : '#F59E0B' }}>
                        {l.validadeOk ? `Validade ✓ ${resumoLotes(l, validades[l.produto_id] ?? [])}` : 'Validade: falta'}
                      </button>
                    )}
                  </div>
                  {(prob || l.erro) && <p style={{ color: '#EF4444', fontSize: 12, fontWeight: 600, margin: '6px 0 0' }}>{prob ?? l.erro}</p>}
                </div>
              )
            })}
          </div>
          <button type="button" onClick={() => lancarCarrinho()} disabled={enviando || carrinhoTemProblema || !carrinho.length}
            style={{ width: '100%', marginTop: 16, padding: 16, borderRadius: 16, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 16, fontWeight: 800,
              background: '#6366F1', color: '#fff', opacity: enviando || carrinhoTemProblema ? 0.5 : 1 }}>
            {enviando ? 'Lançando…' : `Lançar tudo (${totalUnidades} un.)`}
          </button>
          <button type="button" onClick={() => setRevisando(false)} style={{ ...botaoSecundario, marginTop: 10 }}>Continuar bipando</button>
        </Folha>
      )}

      {/* Validade (sempre perguntada) */}
      {lotesDe && (() => {
        const item = porId.get(lotesDe.linha.produto_id)
        const { linha } = lotesDe
        const entrada = linha.acao === 'entrada'
        return (
          <ModalLotes
            key={linha.key + linha.qtd}
            produtoNome={item?.produtos?.nome ?? ''}
            unidade={item?.produtos?.unidade ?? 'un'}
            delta={entrada ? linha.qtd : -linha.qtd}
            validades={lotesDoLugar(validades[linha.produto_id] ?? [], linha.local)}
            titulo={entrada ? `Entrada${linha.local === 'cozinha' ? ' na cozinha' : ''} — qual a validade?`
              : linha.acao === 'transferencia' ? `Vai para ${linha.local === 'principal' ? 'a cozinha' : 'o principal'} — qual validade você levou?`
              : `Retirada${linha.local === 'cozinha' ? ' da cozinha' : ''} — de qual validade?`}
            textoConfirmar={lotesDe.depois === 'enviar-uma' ? (entrada ? 'Lançar entrada' : linha.acao === 'transferencia' ? 'Lançar transferência' : 'Lançar retirada') : 'Confirmar validade'}
            corConfirmar={COR[linha.acao]}
            salvando={enviando}
            feedback={null}
            onVoltar={() => setLotesDe(null)}
            onConfirmar={validadeConfirmada}
            exigirData={entrada}
            lotesIniciaisAdd={entrada ? linha.lotesAdd : undefined}
            lotesIniciaisRemover={!entrada ? linha.lotesRemover : undefined}
          />
        )
      })()}
    </Pagina>
  )
}

function resumoLotes(l: Linha, vs: Validade[]): string {
  if (l.acao === 'entrada') return (l.lotesAdd ?? []).map((x) => formatarDataCurta(x.data_validade)).join(', ')
  const porId = new Map(vs.map((v) => [v.id, v.data_validade]))
  return (l.lotesRemover ?? []).map((x) => (porId.has(x.validade_id) ? formatarDataCurta(porId.get(x.validade_id)!) : '')).filter(Boolean).join(', ')
}

function Folha({ children, onFechar }: { children: React.ReactNode; onFechar: () => void }) {
  return (
    <div onClick={onFechar} style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', background: 'rgba(0,0,0,0.6)' }}>
      <div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true"
        style={{ width: '100%', maxWidth: 480, maxHeight: '90vh', overflowY: 'auto', background: D.card, borderRadius: '24px 24px 0 0', padding: '20px 20px 32px', boxSizing: 'border-box' }}>
        <div style={{ width: 40, height: 4, borderRadius: 2, background: D.border, margin: '0 auto 16px' }} />
        {children}
      </div>
    </div>
  )
}

const botaoQtd: React.CSSProperties = {
  width: 34, height: 34, borderRadius: 10, border: `1px solid ${D.border}`, background: D.input, color: D.text,
  fontSize: 18, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
}
const botaoSecundario: React.CSSProperties = {
  width: '100%', padding: 12, borderRadius: 14, border: `1px solid ${D.border}`, background: 'transparent', color: D.text2,
  fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
}
