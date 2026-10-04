import type OpenAI from 'openai'
import { toFile } from 'openai'
import { mapOpenAIError } from './openai-models'

export interface TranscriptionRequest {
  audio: Buffer
  filename: string
  mimeType: string
  /** Free-form context: topic, what was just said (spec §6.2 transcription hints). */
  prompt?: string
  /** Literal terms that may be spoken (RBAC, Kerberos, pgvector…). */
  keywords?: string[]
  languages?: string[]
}

export interface Transcriber {
  transcribe(request: TranscriptionRequest, signal?: AbortSignal): Promise<{ text: string }>
}

export interface SpeechRequest {
  text: string
  voice: string
  speed: number
}

export interface SpeechAudio {
  contentType: string
  body: AsyncIterable<Uint8Array>
}

export interface Speaker {
  speak(request: SpeechRequest, signal?: AbortSignal): Promise<SpeechAudio>
}

/** How the companion sounds (spec §61 "spoken-style clarity"; §3.6 calm). */
export const VOICE_STYLE =
  'Use an original, composed assistant voice: calm, confident, subtly warm, with clear diction and a restrained lower register. ' +
  'Speak the language of the input; never translate it. For English, use a subtle British accent. ' +
  'For Brazilian Portuguese, prioritize natural Brazilian pronunciation and intelligibility; do not force an English accent onto Portuguese. ' +
  'Keep English technical terms intelligible inside Portuguese sentences. Use measured, conversational pacing with short pauses at punctuation. ' +
  'Avoid theatrical delivery, forced enthusiasm, robotic effects, and impersonation of any real person.'

/** Recorded-audio transcription (`gpt-transcribe`) and TTS (`gpt-4o-mini-tts`), spec §57. */
export class OpenAIVoice implements Transcriber, Speaker {
  constructor(
    private readonly client: OpenAI,
    private readonly models: { transcribe: string; tts: string },
  ) {}

  async transcribe(request: TranscriptionRequest, signal?: AbortSignal): Promise<{ text: string }> {
    try {
      const result = await this.client.audio.transcriptions.create(
        {
          file: await toFile(request.audio, request.filename, { type: request.mimeType }),
          model: this.models.transcribe,
          response_format: 'json',
          ...(request.prompt ? { prompt: request.prompt } : {}),
          ...(request.keywords?.length ? { keywords: request.keywords } : {}),
          ...(request.languages?.length ? { languages: request.languages } : {}),
        },
        { signal, timeout: 45_000, maxRetries: 0 },
      )
      return { text: result.text.trim() }
    } catch (error) {
      throw mapOpenAIError(error)
    }
  }

  async speak(request: SpeechRequest, signal?: AbortSignal): Promise<SpeechAudio> {
    try {
      const response = await this.client.audio.speech.create(
        {
          model: this.models.tts,
          voice: request.voice,
          input: request.text,
          ...(this.models.tts.startsWith('gpt-4o-mini-tts') ? { instructions: VOICE_STYLE } : {}),
          speed: request.speed,
          response_format: 'mp3',
        },
        { signal, timeout: 45_000, maxRetries: 0 },
      )
      if (!response.body) throw new Error('speech response has no body')
      return { contentType: 'audio/mpeg', body: response.body as unknown as AsyncIterable<Uint8Array> }
    } catch (error) {
      throw mapOpenAIError(error)
    }
  }
}
