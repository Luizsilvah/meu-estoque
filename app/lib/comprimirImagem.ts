// Comprime/redimensiona uma imagem NO CLIENTE antes do upload — roda no celular
// de quem está tirando a foto, não no servidor. Evita subir fotos de câmera de
// vários MB (chat e foto de produto) e não depende de nenhuma lib nativa tipo
// `sharp` (que não funciona bem em ambiente serverless/edge).
//
// Usa Canvas (suporte universal) em vez de WebP — toBlob('image/webp') ainda
// não é confiável em iOS/Safari mais antigos, que é justamente o tipo de
// aparelho usado no dia a dia de uma loja. JPEG com qualidade ~0.75 já reduz
// drasticamente o tamanho sem artefato visível nessa resolução.

const MAX_DIMENSAO = 1280
const QUALIDADE = 0.75

/**
 * Recebe um File (geralmente de <input type="file" accept="image/*">) e devolve
 * um novo File já redimensionado (maior lado <= 1280px, sem ampliar imagem
 * pequena) e recomprimido em JPEG. Se não for imagem, ou se o navegador não
 * suportar Canvas/createImageBitmap, devolve o arquivo original sem mudar nada
 * — upload nunca deveria travar por causa da otimização.
 */
export async function comprimirImagem(
  file: File,
  { maxDimensao = MAX_DIMENSAO, qualidade = QUALIDADE }: { maxDimensao?: number; qualidade?: number } = {},
): Promise<File> {
  if (!file.type.startsWith('image/')) return file
  // SVG não tem o que redimensionar/recomprimir como raster
  if (file.type === 'image/svg+xml') return file

  try {
    const fonte = await abrirImagem(file)
    if (!fonte) return file
    const maiorLado = Math.max(fonte.largura, fonte.altura)
    const escala = maiorLado > maxDimensao ? maxDimensao / maiorLado : 1
    const largura = Math.round(fonte.largura * escala)
    const altura = Math.round(fonte.altura * escala)

    const canvas = document.createElement('canvas')
    canvas.width = largura
    canvas.height = altura
    const ctx = canvas.getContext('2d')
    if (!ctx) { fonte.fechar(); return file }

    ctx.drawImage(fonte.imagem, 0, 0, largura, altura)
    fonte.fechar()

    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', qualidade))
    if (!blob) return file
    // Se por algum motivo ficou maior que o original, fica com o original
    if (blob.size >= file.size && file.type === 'image/jpeg') return file

    // Nome fixo (.jpg) — o resultado é sempre JPEG independente do formato
    // original (heic, png, webp...), então o nome tem que refletir isso.
    const nome = file.name.replace(/\.[a-zA-Z0-9]+$/, '') + '.jpg'
    return new File([blob], nome, { type: 'image/jpeg' })
  } catch {
    // Imagem corrompida etc. — melhor subir o original do que bloquear o usuário.
    return file
  }
}

// createImageBitmap falha em alguns celulares (Safari antigo, HEIC); aí tenta
// pelo <img>, que decodifica tudo o que o navegador consegue mostrar.
async function abrirImagem(file: File): Promise<{ imagem: CanvasImageSource; largura: number; altura: number; fechar: () => void } | null> {
  try {
    const bitmap = await createImageBitmap(file)
    return { imagem: bitmap, largura: bitmap.width, altura: bitmap.height, fechar: () => bitmap.close?.() }
  } catch { /* tenta pelo <img> */ }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return { imagem: img, largura: img.naturalWidth, altura: img.naturalHeight, fechar: () => URL.revokeObjectURL(url) }
  } catch {
    URL.revokeObjectURL(url)
    return null
  }
}

/** Foto de produto: aparece pequena nas listas, então 720px já sobra (~60–120 KB). */
export function comprimirFotoProduto(file: File): Promise<File> {
  return comprimirImagem(file, { maxDimensao: 720, qualidade: 0.7 })
}

/** Foto de nota fiscal: precisa dar pra ler as letras pequenas (~300–600 KB). */
export function comprimirFotoNota(file: File): Promise<File> {
  return comprimirImagem(file, { maxDimensao: 2000, qualidade: 0.85 })
}
