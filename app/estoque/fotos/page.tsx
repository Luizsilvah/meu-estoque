'use client'
// Produtos sem foto: lista para ir tirando as fotos direto pelo celular.
// Fica em /estoque/fotos, então o proxy trava com a mesma permissão do
// Estoque (funcoesDaRota). Grava por /api/produto/foto, igual à tela Estoque.
import { useEffect, useMemo, useState } from 'react'

import { D } from '@/app/lib/theme'
import Page from '@/app/components/ui/Page'
import PageHeader from '@/app/components/ui/PageHeader'
import Card from '@/app/components/ui/Card'
import Chips from '@/app/components/ui/Chips'
import Icon from '@/app/components/ui/Icon'
import SearchBar from '@/app/components/ui/SearchBar'
import FotoThumb from '@/app/components/FotoThumb'
import { buscarEstoque, invalidarEstoqueCache } from '@/app/lib/estoqueCache'
import { comprimirFotoProduto } from '@/app/lib/comprimirImagem'

type Produto = {
  id: string
  nome: string
  unidade: string | null
  foto_url: string | null
  fornecedores: { nome: string } | null
}

type Estado = { enviando?: boolean; erro?: string; ok?: boolean }

const normalizar = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

export default function FotosProdutos() {
  const [produtos, setProdutos] = useState<Produto[]>([])
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState<string | null>(null)
  const [filtro, setFiltro] = useState<'sem' | 'todos'>('sem')
  const [busca, setBusca] = useState('')
  const [estado, setEstado] = useState<Record<string, Estado>>({})
  // Os que ganharam foto agora continuam na lista "Sem foto" até sair da tela,
  // para a pessoa ver o "Foto salva" em vez de o item sumir de repente.
  const [feitosAgora, setFeitosAgora] = useState<Set<string>>(new Set())

  useEffect(() => {
    buscarEstoque(true)
      .then((itens) => {
        const lista = itens
          .map((i) => i.produtos as Produto | null)
          .filter((p): p is Produto => !!p)
          .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
        setProdutos(lista)
      })
      .catch(() => setErro('Não foi possível carregar os produtos.'))
      .finally(() => setCarregando(false))
  }, [])

  const semFoto = produtos.filter((p) => !p.foto_url).length
  const visiveis = useMemo(() => {
    const b = normalizar(busca.trim())
    return produtos.filter((p) =>
      (filtro === 'todos' || !p.foto_url || feitosAgora.has(p.id)) && (!b || normalizar(p.nome).includes(b)))
  }, [produtos, filtro, busca, feitosAgora])

  async function enviar(p: Produto, file: File | undefined) {
    if (!file) return
    setEstado((e) => ({ ...e, [p.id]: { enviando: true } }))
    try {
      const comprimido = await comprimirFotoProduto(file)
      const fd = new FormData()
      fd.append('foto', comprimido)
      fd.append('produto_id', p.id)
      const res = await fetch('/api/produto/foto', { method: 'POST', body: fd })
      const json = await res.json().catch(() => ({}))
      if (!res.ok || json.erro) {
        setEstado((e) => ({ ...e, [p.id]: { erro: json.erro ?? 'Erro ao enviar a foto' } }))
        return
      }
      invalidarEstoqueCache()
      setProdutos((lista) => lista.map((x) => (x.id === p.id ? { ...x, foto_url: json.foto_url } : x)))
      setFeitosAgora((s) => new Set(s).add(p.id))
      setEstado((e) => ({ ...e, [p.id]: { ok: true } }))
    } catch {
      setEstado((e) => ({ ...e, [p.id]: { erro: 'Sem conexão. Tente de novo.' } }))
    }
  }

  return (
    <Page>
      <PageHeader titulo="Fotos dos produtos" subtitulo={carregando ? 'Carregando...' : `${semFoto} sem foto`} voltarPara="/estoque" />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
        <SearchBar value={busca} onChange={setBusca} placeholder="Buscar produto..." />
        <Chips itens={[
          { chave: 'sem', label: `Sem foto ${semFoto}`, ativo: filtro === 'sem', onClick: () => setFiltro('sem') },
          { chave: 'todos', label: 'Todos (trocar foto)', ativo: filtro === 'todos', onClick: () => setFiltro('todos') },
        ]} />
      </div>

      {erro && <p style={{ color: '#EF4444', fontWeight: 700, textAlign: 'center' }}>{erro}</p>}

      {!carregando && !erro && visiveis.length === 0 && (
        <Card style={{ padding: 20, textAlign: 'center' }}>
          <p style={{ color: D.text, fontSize: 15, fontWeight: 700, margin: 0 }}>
            {filtro === 'sem' && !busca ? 'Todos os produtos têm foto 🎉' : 'Nada encontrado.'}
          </p>
        </Card>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {visiveis.map((p) => {
          const st = estado[p.id] ?? {}
          return (
            <Card key={p.id}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px' }}>
                <FotoThumb src={p.foto_url} size={56} radius={14} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ color: D.text, fontSize: 15, fontWeight: 800, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.nome}</p>
                  <p style={{ fontSize: 12, margin: '3px 0 0', fontWeight: st.ok || st.erro ? 700 : 400,
                    color: st.ok ? '#10B981' : st.erro ? '#EF4444' : D.text2 }}>
                    {st.ok ? 'Foto salva ✓' : st.erro ?? p.fornecedores?.nome ?? 'Sem fornecedor'}
                  </p>
                </div>
                <label style={{
                  display: 'flex', alignItems: 'center', gap: 6, height: 42, padding: '0 14px', borderRadius: 12, flexShrink: 0,
                  background: p.foto_url ? 'transparent' : '#6366F1', color: p.foto_url ? 'var(--accent-text)' : '#fff',
                  border: p.foto_url ? `1px solid ${D.border}` : 'none',
                  fontSize: 14, fontWeight: 700, cursor: st.enviando ? 'wait' : 'pointer', opacity: st.enviando ? 0.6 : 1,
                }}>
                  <Icon nome="camera" size={18} traco={2.2} />
                  {st.enviando ? 'Enviando...' : p.foto_url ? 'Trocar' : 'Tirar foto'}
                  <input
                    type="file" accept="image/*" capture="environment" hidden disabled={st.enviando}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; void enviar(p, f) }}
                  />
                </label>
              </div>
            </Card>
          )
        })}
      </div>
    </Page>
  )
}
