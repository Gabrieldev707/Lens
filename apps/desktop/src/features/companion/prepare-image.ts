const MAX_DATA_URL = 3_000_000
const MAX_INPUT_BYTES = 12_000_000
const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem.'))
    reader.readAsDataURL(blob)
  })
}

/** Keep a screenshot legible while bounding what is sent to the local API and model. */
export async function prepareImage(file: File): Promise<string> {
  if (!TYPES.has(file.type)) throw new Error('Use uma imagem PNG, JPG ou WebP.')
  if (file.size > MAX_INPUT_BYTES) throw new Error('A imagem é grande demais (limite de 12 MB).')
  if (file.size <= 2_100_000) {
    const original = await readDataUrl(file)
    if (original.length <= MAX_DATA_URL) return original
  }
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Não foi possível preparar a imagem.')
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    for (const quality of [0.88, 0.76, 0.62]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality)
      if (dataUrl.length <= MAX_DATA_URL) return dataUrl
    }
    throw new Error('A imagem ainda está grande demais. Tente recortar o print.')
  } finally {
    bitmap.close()
  }
}
