import type OpenAI from 'openai'
import { describe, expect, it } from 'vitest'
import { EMBEDDING_DIMENSIONS } from '../config/ai'
import { CachedEmbeddingProvider, OpenAIEmbeddingProvider } from './embeddings'

/** A client whose `embeddings.create` records params and answers with vectors of `size`. */
function fakeClient(size = EMBEDDING_DIMENSIONS, order: 'same' | 'reversed' = 'same') {
  const calls: Record<string, unknown>[] = []
  const client = {
    embeddings: {
      create: async (params: { input: string[] }) => {
        calls.push(params)
        const data = params.input.map((text, index) => ({ index, embedding: new Array<number>(size).fill(text.length) }))
        return { data: order === 'reversed' ? data.reverse() : data, usage: { prompt_tokens: params.input.length * 3 } }
      },
    },
  }
  return { client: client as unknown as OpenAI, calls }
}

describe('OpenAIEmbeddingProvider (text-embedding-3-small → vector(1536))', () => {
  it('asks for the configured model at the schema dimension, as floats', async () => {
    const { client, calls } = fakeClient()
    const provider = new OpenAIEmbeddingProvider(client, 'text-embedding-3-small', EMBEDDING_DIMENSIONS)
    const vectors = await provider.embed(['máscara causal', 'atenção'])
    expect(EMBEDDING_DIMENSIONS).toBe(1536)
    expect(calls).toEqual([{ model: 'text-embedding-3-small', input: ['máscara causal', 'atenção'], dimensions: 1536, encoding_format: 'float' }])
    expect(vectors.map((v) => v.length)).toEqual([1536, 1536])
  })

  it('keeps input order even when the provider answers out of order', async () => {
    const { client } = fakeClient(EMBEDDING_DIMENSIONS, 'reversed')
    const [first, second] = await new OpenAIEmbeddingProvider(client, 'm', EMBEDDING_DIMENSIONS).embed(['a', 'bbb'])
    expect(first?.[0]).toBe(1)
    expect(second?.[0]).toBe(3)
  })

  it('refuses vectors that would not fit the vector(1536) columns', async () => {
    const { client } = fakeClient(3072)
    await expect(new OpenAIEmbeddingProvider(client, 'm', EMBEDDING_DIMENSIONS).embed(['x'])).rejects.toThrow(/wrong dimensions/)
  })

  it('reports each request as billed', async () => {
    const { client } = fakeClient()
    const records: unknown[] = []
    await new OpenAIEmbeddingProvider(client, 'text-embedding-3-small', EMBEDDING_DIMENSIONS, (r) => records.push(r)).embed(['a', 'b'])
    expect(records).toEqual([
      expect.objectContaining({ kind: 'embedding', model: 'text-embedding-3-small', texts: 2, usage: { inputTokens: 6, cachedInputTokens: 0, outputTokens: 0 } }),
    ])
  })

  it('makes no call for nothing', async () => {
    const { client, calls } = fakeClient()
    expect(await new OpenAIEmbeddingProvider(client, 'm', EMBEDDING_DIMENSIONS).embed([])).toEqual([])
    expect(calls).toHaveLength(0)
  })

  it('caches repeated single queries, not ingestion batches', async () => {
    const { client, calls } = fakeClient()
    const cached = new CachedEmbeddingProvider(new OpenAIEmbeddingProvider(client, 'm', EMBEDDING_DIMENSIONS))
    await cached.embed(['não entendi'])
    await cached.embed(['não entendi'])
    await cached.embed(['a', 'b'])
    await cached.embed(['a', 'b'])
    expect(calls).toHaveLength(3)
    expect(cached.dimensions).toBe(1536)
  })
})
