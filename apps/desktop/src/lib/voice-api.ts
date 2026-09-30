import { z } from 'zod'
import { apiFetch, ApiRequestError } from './api'

const TranscriptionSchema = z.object({ text: z.string(), durationMs: z.number() })

export const voiceApi = {
  /** Uploads the recording; fields go before the file (the server reads them first). */
  async transcribe(audio: Blob, context: { sessionId?: string; positionMs?: number }, signal?: AbortSignal) {
    const form = new FormData()
    if (context.sessionId) form.append('sessionId', context.sessionId)
    if (context.positionMs !== undefined) form.append('positionMs', String(Math.round(context.positionMs)))
    const extension = audio.type.includes('mp4') ? 'm4a' : audio.type.includes('ogg') ? 'ogg' : 'webm'
    form.append('audio', audio, `recording.${extension}`)
    const response = await apiFetch('/v1/voice/transcriptions', { method: 'POST', body: form, signal })
    const parsed = TranscriptionSchema.safeParse(await response.json())
    if (!parsed.success) throw new ApiRequestError('invalid_response', 'Resposta inesperada da transcrição', 200, false)
    return parsed.data
  },

  async speech(text: string, signal?: AbortSignal): Promise<Blob> {
    const response = await apiFetch('/v1/voice/speech', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      signal,
    })
    return response.blob()
  },
}
