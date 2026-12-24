import { createSupabaseAdmin } from '@/app/lib/supabase-admin'
import { exigirPermissao, usuarioLogado } from '@/app/lib/exigirPermissao'
import { motivoForaDaOrdem } from '@/app/lib/foraDaOrdem'
import { comIdempotencia, lancamentoRepetido, respostaRepetido } from '@/app/lib/idempotencia'

type ResultadoTransferir = { qtd_atual: number; qtd_cozinha: number }

export async function POST(request: Request) {
  const user = await usuarioLogado()
  if (!user) return Response.json({ erro: 'Não autenticado' }, { status: 401 })
  const negado = await exigirPermissao(user, ['transferencia', 'estoque'])
  if (negado) return negado
  let body: {
    produto_id: string; quantidade: number; direction?: 'cozinha' | 'principal'; confirmar_repeticao?: boolean
    /** lotes do lugar de ORIGEM que vão junto [{validade_id, quantidade}] */
    lotes?: { validade_id: string; quantidade: number }[] | null
    fora_da_ordem?: string | null
  }
  try { body = await request.json() } catch {
    return Response.json({ erro: 'Body inválido' }, { status: 400 })
  }

  const { produto_id, quantidade, direction = 'cozinha', confirmar_repeticao } = body
  if (!produto_id || !quantidade || quantidade <= 0) {
    return Response.json({ erro: 'produto_id e quantidade > 0 são obrigatórios' }, { status: 400 })
  }

  // Mesmo envio não grava duas vezes (ver app/lib/idempotencia.ts)
  return comIdempotencia(request, 'transferir', user.id, async () => {

  const supabase = createSupabaseAdmin({ usuarioId: user.id, origem: 'transferencia', motivo: motivoForaDaOrdem(body.fora_da_ordem) })

  // Mesma pessoa, mesmo produto, mesma quantidade e direção há menos de 3 min: pergunta antes
  if (!confirmar_repeticao) {
    const anterior = await lancamentoRepetido({ usuarioId: user.id, produtoId: produto_id, operacao: 'transferencia', quantidade: Number(quantidade), direcao: direction })
    if (anterior) {
      const { data: p } = await supabase.from('produtos').select('nome, unidade').eq('id', produto_id).maybeSingle()
      const para = direction === 'principal' ? 'para a Principal' : 'para a Cozinha'
      return respostaRepetido(anterior, `transferência de ${quantidade}${p?.unidade ? ` ${p.unidade}` : ''} de ${p?.nome ?? 'este produto'} ${para}`)
    }
  }

  // Leitura, validação de saldo e escrita em uma única transação atômica no Postgres —
  // evita que duas transferências concorrentes do mesmo produto validem contra o
  // mesmo saldo "antigo" e juntas ultrapassem o disponível (oversell)
  const { data: resultado, error: erro } = await supabase
    .rpc('estoque_transferir', {
      p_produto_id: produto_id,
      p_quantidade: quantidade,
      p_direction: direction,
      // Lotes escolhidos mudam de lugar junto (null = app antigo: só a quantidade)
      p_lotes: Array.isArray(body.lotes) ? body.lotes : null,
    })
    .single<ResultadoTransferir>()

  if (erro || !resultado) {
    const code = erro?.code ?? ''
    const status = code === 'ESTK1' ? 404 : code === 'ESTK2' || code.startsWith('MOV') || code.startsWith('CNF') ? 400 : 500
    return Response.json({ erro: erro?.message ?? 'Erro ao transferir' }, { status })
  }

  return Response.json({ ok: true, qtd_cozinha: resultado.qtd_cozinha })
  })
}
