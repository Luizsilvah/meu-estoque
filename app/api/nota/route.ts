import Anthropic from '@anthropic-ai/sdk'
import { createSupabaseAdmin } from '../../lib/supabase-admin'
import { exigirPermissao, usuarioLogado } from '@/app/lib/exigirPermissao'

// Ler várias folhas com a IA pode passar dos 10 s padrão
export const maxDuration = 60

type MediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'

export async function POST(req: Request) {
  const user = await usuarioLogado()
  if (!user) return Response.json({ erro: 'Não autenticado' }, { status: 401 })
  const negado = await exigirPermissao(user, 'nota')
  if (negado) return negado
  let body: { imagens?: { base64: string; mediaType: string }[]; imagemBase64?: string; mediaType?: string }
  try {
    body = await req.json()
  } catch {
    return Response.json({ erro: 'Body inválido' }, { status: 400 })
  }

  // Aceita várias fotos (folhas da mesma nota) ou o formato antigo de 1 foto.
  const imagens = Array.isArray(body.imagens) && body.imagens.length > 0
    ? body.imagens
    : body.imagemBase64 && body.mediaType ? [{ base64: body.imagemBase64, mediaType: body.mediaType }] : []
  if (imagens.length === 0) {
    return Response.json({ erro: 'Envie pelo menos uma foto da nota' }, { status: 400 })
  }
  if (imagens.length > 6) {
    return Response.json({ erro: 'No máximo 6 fotos por nota' }, { status: 400 })
  }

  const tiposValidos: MediaType[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
  for (const img of imagens) {
    if (!img?.base64 || !tiposValidos.includes(img.mediaType as MediaType)) {
      return Response.json({ erro: `Tipo de imagem inválido: ${img?.mediaType}` }, { status: 400 })
    }
  }

  // Produtos cadastrados + o que já aprendemos das notas anteriores
  const admin = createSupabaseAdmin()
  const [{ data: estoque }, { data: dicionario }] = await Promise.all([
    admin.from('estoque').select('produto_id, produtos(nome, unidade, preco_custo, preco_custo_data, fornecedores(nome))'),
    admin.from('nota_dicionario').select('fornecedor_cnpj, codigo, descricao, produto_id, fator, ultimo_preco'),
  ])

  type Conhecido = { produto_id: string; nome: string; unidade: string; preco_custo: number | null; preco_custo_data: string | null; fornecedor: string }
  const produtosConhecidos: Conhecido[] = (estoque ?? []).map((e: Record<string, unknown>) => {
    const p = e.produtos as Record<string, unknown> | null
    const f = p?.fornecedores as Record<string, unknown> | null
    return {
      produto_id: e.produto_id as string,
      nome: (p?.nome as string) ?? '',
      unidade: (p?.unidade as string) ?? '',
      preco_custo: p?.preco_custo != null ? Number(p.preco_custo) : null,
      preco_custo_data: (p?.preco_custo_data as string) ?? null,
      fornecedor: (f?.nome as string) ?? '',
    }
  })
  const porId = new Map(produtosConhecidos.map((p) => [p.produto_id, p]))

  // Como cada produto costuma aparecer escrito nas notas (ajuda a IA a casar o nome)
  const apelidos = new Map<string, string[]>()
  for (const d of dicionario ?? []) {
    if (!d.descricao) continue
    const lista = apelidos.get(d.produto_id as string) ?? []
    lista.push(d.descricao as string)
    apelidos.set(d.produto_id as string, lista)
  }

  const listaConhecida = produtosConhecidos.length > 0
    ? produtosConhecidos
        .map((p) => {
          const a = apelidos.get(p.produto_id)
          return `ID:${p.produto_id} | ${p.nome} | ${p.unidade}${a ? ` | na nota aparece como: ${a.map((x) => `"${x}"`).join(', ')}` : ''}`
        })
        .join('\n')
    : '(nenhum produto cadastrado ainda)'

  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

  const message = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 8192,
    messages: [
      {
        role: 'user',
        content: [
          ...imagens.map((img) => ({
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: img.mediaType as MediaType, data: img.base64 },
          })),
          {
            type: 'text',
            text: `${imagens.length > 1 ? `Estas ${imagens.length} fotos são folhas da MESMA nota fiscal (ex.: "FOLHA 1/2" e "FOLHA 2/2"). Junte os itens de todas, sem repetir.` : 'Esta foto é uma nota fiscal (DANFE) ou recibo.'}
Extraia o fornecedor e todos os produtos.

Produtos cadastrados no sistema:
${listaConhecida}

Como ler a DANFE:
- Fornecedor = EMITENTE (quadro do topo, à esquerda, e o CNPJ ao lado da inscrição estadual). O destinatário é a Point Açaí (CNPJ 47.228.758/0001-45): nunca use ele como fornecedor.
- "COD. PROD." é o código do item (ex.: AR022076, 1294). Copie exatamente.
- Cada item tem QTD, VLR UNIT e VLR TOTAL. Alguns itens têm 2 linhas de quantidade (ex.: "UND 135 × 5,29 = 714,15" e embaixo "CXA 5 × 142,83"): use SEMPRE a primeira linha.
- Ignore as linhas de "Valor Aprox. Tributos", "ICMS-ST-RET-ANT", "FCP" e o texto de embalagem ("CXA 1 X 27 395G") — eles não são itens.
- Na foto as colunas podem sair tortas. Confira: quantidade × valor unitário ≈ valor total. Se não bater, você leu a linha errada.
- Números brasileiros: "1.516,90" = 1516.90 e "5,29000" = 5.29.
- Para casar com o sistema, use o nome parecido e o "na nota aparece como". Se não tiver certeza, produto_id = null.

Responda APENAS com JSON válido neste formato (sem markdown, sem explicações):
{
  "fornecedor": "nome do emitente ou null",
  "fornecedor_cnpj": "CNPJ do emitente só com números ou null",
  "numero_nota": "número da nota ou null",
  "data_emissao": "AAAA-MM-DD ou null",
  "produtos": [
    {
      "codigo": "código do produto na nota ou null",
      "nome_nota": "descrição como aparece na nota",
      "quantidade": 10,
      "unidade": "UND, CXA, PCT... ou null",
      "valor_unitario": 5.29,
      "valor_total": 52.90,
      "produto_id": "uuid correspondente ou null",
      "nome_sistema": "nome do produto no sistema ou null"
    }
  ]
}`,
          },
        ],
      },
    ],
  })

  const texto = message.content[0].type === 'text' ? message.content[0].text : ''

  // Tenta parsear diretamente, depois tenta extrair JSON do texto
  type ItemLido = {
    codigo?: string | null; nome_nota: string; quantidade: number; unidade?: string | null
    valor_unitario?: number | null; valor_total?: number | null; produto_id?: string | null; nome_sistema?: string | null
  }
  let resultado: { fornecedor?: string | null; fornecedor_cnpj?: string | null; numero_nota?: string | null; data_emissao?: string | null; produtos?: ItemLido[] }
  try {
    resultado = JSON.parse(texto)
  } catch {
    const match = texto.match(/\{[\s\S]*\}/)
    if (!match) return Response.json({ erro: 'Não foi possível extrair dados da nota', raw: texto }, { status: 422 })
    try {
      resultado = JSON.parse(match[0])
    } catch {
      return Response.json({ erro: 'Não foi possível extrair dados da nota', raw: texto }, { status: 422 })
    }
  }

  // O que já aprendemos manda: mesmo CNPJ + mesmo código = mesmo produto.
  const cnpj = (resultado.fornecedor_cnpj ?? '').replace(/\D/g, '')
  const doFornecedor = new Map(
    (dicionario ?? []).filter((d) => d.fornecedor_cnpj === cnpj).map((d) => [String(d.codigo).trim().toUpperCase(), d])
  )
  const data = /^\d{4}-\d{2}-\d{2}$/.test(resultado.data_emissao ?? '') ? resultado.data_emissao! : null

  const produtos = (resultado.produtos ?? []).map((item) => {
    const codigo = item.codigo ? String(item.codigo).trim() : null
    const aprendido = codigo ? doFornecedor.get(codigo.toUpperCase()) : undefined
    const fator = aprendido ? Number(aprendido.fator) || 1 : 1
    const produto_id = aprendido ? (aprendido.produto_id as string) : (item.produto_id && porId.has(item.produto_id) ? item.produto_id : null)
    const conhecido = produto_id ? porId.get(produto_id) : undefined
    let qtdNota = Number(item.quantidade) || 0
    let unitNota = item.valor_unitario != null ? Number(item.valor_unitario) : null
    const totalNota = item.valor_total != null ? Number(item.valor_total) : null

    // Na foto as colunas saem tortas e a IA às vezes pega o número da linha de
    // cima. Confere a conta: quantidade × preço tem que dar o total da linha.
    let aviso: string | null = null
    const contaFecha = (q: number, u: number | null) => !!totalNota && !!u && Math.abs(q * u - totalNota) <= Math.max(0.05, totalNota * 0.02)
    if (totalNota && totalNota > 0 && !contaFecha(qtdNota, unitNota)) {
      // 1º: com o último preço que já conhecemos, total ÷ preço dá a quantidade
      const ultimo = aprendido?.ultimo_preco != null ? Number(aprendido.ultimo_preco) * fator : null
      const qPeloUltimo = ultimo ? totalNota / ultimo : null
      // 2º: com o preço lido, total ÷ preço
      const qPeloLido = unitNota ? totalNota / unitNota : null
      const inteiro = (q: number | null) => q != null && q >= 1 && Math.abs(q - Math.round(q)) <= Math.max(0.02, q * 0.01)
      if (inteiro(qPeloLido)) {
        qtdNota = Math.round(qPeloLido!)
        aviso = `Ajustei a quantidade pela conta da nota (R$ ${totalNota.toFixed(2).replace('.', ',')} ÷ preço). Confira.`
      } else if (inteiro(qPeloUltimo)) {
        qtdNota = Math.round(qPeloUltimo!)
        unitNota = totalNota / qtdNota
        aviso = `Ajustei pela conta da nota e pelo último preço. Confira a quantidade.`
      } else {
        aviso = 'A conta desta linha não fechou (quantidade × preço ≠ total). Confira na nota.'
      }
    } else if (aprendido?.ultimo_preco != null && unitNota) {
      // A conta fecha mas o preço está muito longe do da última nota: a IA pode
      // ter juntado quantidade e preço de linhas diferentes (ex.: 2 × 91,91 em
      // vez de 20 × 9,19). Se total ÷ último preço der inteiro, usa isso.
      const ultimo = Number(aprendido.ultimo_preco) * fator
      if (ultimo > 0 && Math.abs(unitNota - ultimo) / ultimo > 0.4) {
        const q = totalNota ? totalNota / ultimo : null
        if (q != null && q >= 1 && Math.abs(q - Math.round(q)) <= Math.max(0.02, q * 0.01)) {
          qtdNota = Math.round(q)
          unitNota = totalNota! / qtdNota
          aviso = 'Preço muito diferente da última nota: ajustei a quantidade pela conta. Confira.'
        } else {
          aviso = 'Preço bem diferente da última nota. Confira.'
        }
      }
    }

    return {
      codigo,
      nome_nota: item.nome_nota,
      quantidade: Math.max(1, Math.round(qtdNota * fator)),
      unidade: item.unidade ?? null,
      // preço por unidade do Fluxio
      valor_unitario: unitNota != null && unitNota > 0 ? Math.round((unitNota / fator) * 10000) / 10000 : null,
      aviso,
      produto_id,
      nome_sistema: conhecido?.nome ?? null,
      lembrado: !!aprendido,
      preco_atual: conhecido?.preco_custo ?? null,
      preco_atual_data: conhecido?.preco_custo_data ?? null,
    }
  })

  return Response.json({
    fornecedor: resultado.fornecedor ?? null,
    fornecedor_cnpj: cnpj.length === 14 ? cnpj : null,
    numero_nota: resultado.numero_nota ?? null,
    data_emissao: data,
    produtos,
  })
}
