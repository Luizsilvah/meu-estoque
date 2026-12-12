// Deixa as fotos de produto que já estão no Supabase mais leves.
//
// As fotos antigas foram enviadas sem compressão (~2,4 MB cada). Este script
// baixa cada uma, reduz para no máximo 900 px em JPEG (~100–200 KB), sobe com
// um nome novo (o endereço muda, então nenhum celular fica com a foto velha em
// cache), aponta o produto para ela e apaga a antiga.
//
// Antes de trocar, guarda a original numa pasta do lado do projeto:
//   ..\fotos-originais-AAAA-MM-DD\<produto_id>-<arquivo>
//
// Uso (na pasta meu-estoque):
//   node --env-file=.env.local scripts/otimizar-fotos.mjs            → só mostra o que faria
//   node --env-file=.env.local scripts/otimizar-fotos.mjs --aplicar  → faz
//
// Lê NEXT_PUBLIC_SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY do .env.local.
// Pode rodar de novo sem problema: fotos já leves são puladas.
import { createClient } from '@supabase/supabase-js'
import sharp from 'sharp'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const BUCKET = 'produtos'
const MAX_PX = 900
const QUALIDADE = 75
const PULAR_ABAIXO_DE = 250 * 1024 // já está leve

const aplicar = process.argv.includes('--aplicar')
const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const chave = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !chave) {
  console.error('Faltou NEXT_PUBLIC_SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY. Rode com: node --env-file=.env.local scripts/otimizar-fotos.mjs')
  process.exit(1)
}

const supabase = createClient(url, chave, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { headers: { 'x-fluxio-origem': 'otimizar-fotos' } }, // aparece assim no Histórico
})

const kb = (n) => `${Math.round(n / 1024)} KB`
const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
const pastaBackup = path.resolve(process.cwd(), '..', `fotos-originais-${hoje}`)
const prefixo = `${url.replace(/\/$/, '')}/storage/v1/object/public/${BUCKET}/`

/** Caminho dentro do bucket a partir do foto_url (ou null se não for deste projeto). */
function caminhoDoBucket(fotoUrl) {
  if (!fotoUrl || !fotoUrl.startsWith(prefixo)) return null
  return decodeURIComponent(fotoUrl.slice(prefixo.length).split('?')[0])
}

export async function comprimir(buf) {
  return sharp(buf, { failOn: 'none' })
    .rotate() // respeita a orientação da câmera
    .resize(MAX_PX, MAX_PX, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: QUALIDADE, mozjpeg: true })
    .toBuffer()
}

async function main() {
  console.log(aplicar ? '== APLICANDO ==' : '== SÓ TESTE (nada muda). Para aplicar: --aplicar ==')
  const { data: produtos, error } = await supabase
    .from('produtos').select('id, nome, foto_url').not('foto_url', 'is', null).order('nome')
  if (error) throw new Error('Erro ao ler produtos: ' + error.message)

  let antes = 0, depois = 0, trocadas = 0, puladas = 0, falhas = 0
  if (aplicar) await mkdir(pastaBackup, { recursive: true })

  for (const p of produtos) {
    const caminho = caminhoDoBucket(p.foto_url)
    if (!caminho) { console.log(`- ${p.nome}: foto fora do Supabase, pulando`); puladas++; continue }
    try {
      const { data: blob, error: e1 } = await supabase.storage.from(BUCKET).download(caminho)
      if (e1 || !blob) throw new Error(e1?.message ?? 'download vazio')
      const original = Buffer.from(await blob.arrayBuffer())
      if (original.length < PULAR_ABAIXO_DE) { puladas++; antes += original.length; depois += original.length; continue }

      const nova = await comprimir(original)
      if (nova.length >= original.length * 0.9) { puladas++; antes += original.length; depois += original.length; continue }

      antes += original.length
      depois += nova.length
      console.log(`- ${p.nome}: ${kb(original.length)} → ${kb(nova.length)}`)
      if (!aplicar) { trocadas++; continue }

      await writeFile(path.join(pastaBackup, `${p.id}-${path.basename(caminho)}`), original)

      const novoCaminho = `${p.id}/foto-${Date.now()}.jpg`
      const { error: e2 } = await supabase.storage.from(BUCKET)
        .upload(novoCaminho, nova, { contentType: 'image/jpeg', upsert: false })
      if (e2) throw new Error('upload: ' + e2.message)
      const { data: { publicUrl } } = supabase.storage.from(BUCKET).getPublicUrl(novoCaminho)

      const { error: e3 } = await supabase.from('produtos').update({ foto_url: publicUrl }).eq('id', p.id)
      if (e3) {
        await supabase.storage.from(BUCKET).remove([novoCaminho])
        throw new Error('atualizar produto: ' + e3.message)
      }
      await supabase.storage.from(BUCKET).remove([caminho])
      trocadas++
    } catch (err) {
      falhas++
      console.log(`! ${p.nome}: ${err instanceof Error ? err.message : err}`)
    }
  }

  console.log('')
  console.log(`Fotos: ${produtos.length} · ${aplicar ? 'trocadas' : 'a trocar'}: ${trocadas} · já leves/puladas: ${puladas} · com erro: ${falhas}`)
  console.log(`Tamanho total: ${(antes / 1048576).toFixed(1)} MB → ${(depois / 1048576).toFixed(1)} MB`)
  if (aplicar) console.log(`Originais guardadas em: ${pastaBackup}`)
  else console.log('Nada foi alterado. Para aplicar, rode de novo com --aplicar')
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main().catch((err) => { console.error(err.message ?? err); process.exit(1) })
}
