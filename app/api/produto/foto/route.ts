import { createSupabaseAdmin } from '@/app/lib/supabase-admin'
import { exigirPermissao, usuarioLogado } from '@/app/lib/exigirPermissao'

const BUCKET = 'produtos'

export async function POST(request: Request) {
  const user = await usuarioLogado()
  if (!user) return Response.json({ erro: 'Não autenticado' }, { status: 401 })
  const negado = await exigirPermissao(user, 'estoque')
  if (negado) return negado
  let formData: FormData
  try { formData = await request.formData() } catch {
    return Response.json({ erro: 'FormData inválido' }, { status: 400 })
  }

  const file = formData.get('foto') as File | null
  const produto_id = formData.get('produto_id') as string | null
  if (!file || !produto_id) {
    return Response.json({ erro: 'foto e produto_id são obrigatórios' }, { status: 400 })
  }

  const supabase = createSupabaseAdmin({ usuarioId: user.id, origem: 'produto' })

  // Cria bucket público se ainda não existir; ignora erro de "já existe"
  const { error: erroBucket } = await supabase.storage.createBucket(BUCKET, { public: true })
  if (erroBucket) {
    const { error: erroList } = await supabase.storage.from(BUCKET).list('', { limit: 1 })
    if (erroList) return Response.json({ erro: 'Bucket inacessível: ' + erroBucket.message }, { status: 500 })
  }

  if (!file.type.startsWith('image/')) return Response.json({ erro: 'O arquivo não é uma imagem' }, { status: 400 })
  if (file.size > 4 * 1024 * 1024) return Response.json({ erro: 'Foto muito grande. Tire de novo ou escolha outra (máx. 4 MB).' }, { status: 400 })

  // Nome novo a cada troca: com o mesmo nome, o celular e o otimizador de
  // imagem continuavam mostrando a foto antiga (cache pelo endereço).
  const ext = (file.name.split('.').pop()?.toLowerCase() ?? 'jpg').replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg'
  const path = `${produto_id}/foto-${Date.now()}.${ext}`
  const bytes = await file.arrayBuffer()

  const { error: erroUpload } = await supabase.storage
    .from(BUCKET)
    .upload(path, bytes, { contentType: file.type, upsert: true })

  if (erroUpload) return Response.json({ erro: erroUpload.message }, { status: 500 })

  const { data: { publicUrl } } = supabase.storage.from(BUCKET).getPublicUrl(path)

  const { error: erroUpdate } = await supabase
    .from('produtos')
    .update({ foto_url: publicUrl })
    .eq('id', produto_id)

  if (erroUpdate) return Response.json({ erro: erroUpdate.message }, { status: 500 })

  // Apaga as fotos antigas deste produto (a nova já está gravada)
  const { data: antigas } = await supabase.storage.from(BUCKET).list(produto_id, { limit: 100 })
  const remover = (antigas ?? []).map((f) => `${produto_id}/${f.name}`).filter((p) => p !== path)
  if (remover.length) await supabase.storage.from(BUCKET).remove(remover)

  return Response.json({ ok: true, foto_url: publicUrl })
}
