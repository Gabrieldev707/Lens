import type OpenAI from 'openai'
import { LruCache } from '../lib/lru'
import type { UsageSink } from './companion-model'

/** Anything that turns texts into vectors of a fixed dimension (spec §10.5 boundary). */
export interface EmbeddingProvider {
  readonly model: string
  readonly dimensions: number
  embed(texts: readonly string[]): Promise<number[][]>
}

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  constructor(
    private readonly client: OpenAI,
    readonly model: string,
    readonly dimensions: number,
    private readonly onUsage: UsageSink = () => {},
  ) {}

  async embed(texts: readonly string[]): Promise<number[][]> {
    if (texts.length === 0) return []
    const started = performance.now()
    const response = await this.client.embeddings.create({
      model: this.model,
      input: texts.map((text) => text.slice(0, 24_000)),
      dimensions: this.dimensions,
      encoding_format: 'float',
    })
    this.onUsage({
      kind: 'embedding',
      model: this.model,
      texts: texts.length,
      usage: { inputTokens: response.usage?.prompt_tokens ?? 0, cachedInputTokens: 0, outputTokens: 0 },
      ms: Math.round(performance.now() - started),
    })
    const vectors = new Array<number[]>(texts.length)
    for (const item of response.data) vectors[item.index] = item.embedding
    for (const [i, vector] of vectors.entries()) {
      if (vector?.length !== this.dimensions) throw new Error(`embedding ${i} missing or has wrong dimensions`)
    }
    return vectors
  }
}

/**
 * Caches single-text embeddings (user queries repeat: "não entendi", "me dá um exemplo").
 * Batch calls from ingestion bypass the cache.
 */
export class CachedEmbeddingProvider implements EmbeddingProvider {
  private readonly cache = new LruCache<string, number[]>(500)

  constructor(private readonly inner: EmbeddingProvider) {}

  get model(): string {
    return this.inner.model
  }

  get dimensions(): number {
    return this.inner.dimensions
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    if (texts.length !== 1) return this.inner.embed(texts)
    const text = texts[0] ?? ''
    const cached = this.cache.get(text)
    if (cached) return [cached]
    const [vector] = await this.inner.embed([text])
    if (!vector) throw new Error('embedding provider returned no vector')
    this.cache.set(text, vector)
    return [vector]
  }
}
