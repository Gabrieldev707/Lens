import type { Memory, MemoryScope } from '@lens/schemas'
import type { EmbeddingProvider } from '../../ai/embeddings'
import { toIso, type Queryable } from '../../db/pool'
import { toVectorLiteral } from '../../db/vector'

export interface ScopeFilter {
  scope: MemoryScope
  /** Required for session/video scopes; omitted for global. */
  scopeId?: string
}

export interface SemanticSearchInput {
  userId: string
  /** Pass a precomputed query vector to avoid a second embedding call. */
  embedding: readonly number[]
  scopes: readonly ScopeFilter[]
  k?: number
  minSimilarity?: number
  memoryTypes?: readonly string[]
}

export interface MemoryHit extends Memory {
  similarity: number
}

export interface SaveMemoryInput {
  userId: string
  scope: MemoryScope
  scopeId: string | null
  memoryType: string
  content: string
  importance?: number
  sourceSessionId?: string | null
  sourceVideoId?: string | null
  sourceTimestampMs?: number | null
  /** Where the content came from (ADR-017). Defaults to the assistant, the conservative choice. */
  origin?: Memory['origin']
}

export interface UpdateMemoryInput {
  id: string
  userId: string
  content?: string
  importance?: number
}

/**
 * Spec §10.5: the app talks to memory through this boundary, never to pgvector directly,
 * so another vector store could replace it later without touching callers.
 */
export interface MemoryStore {
  semanticSearch(input: SemanticSearchInput): Promise<MemoryHit[]>
  saveMemory(input: SaveMemoryInput): Promise<Memory>
  updateMemory(input: UpdateMemoryInput): Promise<void>
  deleteMemory(id: string, userId: string): Promise<void>
}

interface MemoryRow {
  id: string
  scope: MemoryScope
  scope_id: string | null
  memory_type: string
  content: string
  importance: number
  source_video_id: string | null
  source_session_id: string | null
  source_timestamp_ms: number | null
  origin: Memory['origin']
  created_at: Date
}

export function mapMemory(row: MemoryRow): Memory {
  return {
    id: row.id,
    scope: row.scope,
    scopeId: row.scope_id,
    memoryType: row.memory_type,
    content: row.content,
    importance: row.importance,
    sourceVideoId: row.source_video_id,
    sourceSessionId: row.source_session_id,
    sourceTimestampMs: row.source_timestamp_ms,
    origin: row.origin,
    createdAt: toIso(row.created_at),
  }
}

export class PgVectorMemoryStore implements MemoryStore {
  constructor(
    private readonly db: Queryable,
    private readonly embeddings: EmbeddingProvider | null,
  ) {}

  async semanticSearch(input: SemanticSearchInput): Promise<MemoryHit[]> {
    if (input.scopes.length === 0) return []
    const { rows } = await this.db.query<MemoryRow & { distance: number }>(
      `WITH candidates AS MATERIALIZED (
         SELECT m.*, m.embedding <=> $2::vector AS distance
         FROM memories m
         WHERE m.user_id = $1
           AND m.embedding IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM jsonb_to_recordset($3::jsonb) AS s(scope text, scope_id uuid)
             WHERE s.scope = m.scope AND s.scope_id IS NOT DISTINCT FROM m.scope_id
           )
           AND ($5::text[] IS NULL OR m.memory_type = ANY($5))
         ORDER BY m.embedding <=> $2::vector
         LIMIT $4
       )
       SELECT * FROM candidates ORDER BY distance`,
      [
        input.userId,
        toVectorLiteral(input.embedding),
        JSON.stringify(input.scopes.map((s) => ({ scope: s.scope, scope_id: s.scopeId ?? null }))),
        input.k ?? 5,
        input.memoryTypes ?? null,
      ],
    )
    const hits = rows
      .map((row) => ({ ...mapMemory(row), similarity: 1 - row.distance }))
      .filter((hit) => hit.similarity >= (input.minSimilarity ?? 0.3))
    if (hits.length > 0) {
      await this.db.query('UPDATE memories SET last_recalled_at = now() WHERE id = ANY($1)', [hits.map((h) => h.id)])
    }
    return hits
  }

  async saveMemory(input: SaveMemoryInput): Promise<Memory> {
    const embedding = await this.embed(input.content)
    const { rows } = await this.db.query<MemoryRow>(
      `INSERT INTO memories (user_id, scope, scope_id, memory_type, content, embedding, importance,
                             source_session_id, source_video_id, source_timestamp_ms, origin)
       VALUES ($1, $2, $3, $4, $5, $6::vector, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        input.userId,
        input.scope,
        input.scope === 'global' ? null : input.scopeId,
        input.memoryType,
        input.content,
        embedding ? toVectorLiteral(embedding) : null,
        input.importance ?? 0.5,
        input.sourceSessionId ?? null,
        input.sourceVideoId ?? null,
        input.sourceTimestampMs ?? null,
        input.origin ?? 'assistant_statement',
      ],
    )
    const row = rows[0]
    if (!row) throw new Error('memory insert returned no row')
    return mapMemory(row)
  }

  async updateMemory(input: UpdateMemoryInput): Promise<void> {
    const embedding = input.content !== undefined ? await this.embed(input.content) : null
    await this.db.query(
      `UPDATE memories SET
         content = COALESCE($3, content),
         importance = COALESCE($4, importance),
         embedding = CASE WHEN $3::text IS NULL THEN embedding ELSE $5::vector END
       WHERE id = $1 AND user_id = $2`,
      [input.id, input.userId, input.content ?? null, input.importance ?? null, embedding ? toVectorLiteral(embedding) : null],
    )
  }

  async deleteMemory(id: string, userId: string): Promise<void> {
    await this.db.query('DELETE FROM memories WHERE id = $1 AND user_id = $2', [id, userId])
  }

  /** Embeds memories saved while no embedding provider was available. */
  async backfillEmbeddings(batchSize = 64): Promise<number> {
    if (!this.embeddings) return 0
    let total = 0
    for (;;) {
      const { rows } = await this.db.query<{ id: string; content: string }>(
        'SELECT id, content FROM memories WHERE embedding IS NULL ORDER BY created_at LIMIT $1',
        [batchSize],
      )
      if (rows.length === 0) return total
      const vectors = await this.embeddings.embed(rows.map((row) => row.content))
      await this.db.query(
        `UPDATE memories AS m SET embedding = u.embedding::vector
         FROM unnest($1::uuid[], $2::text[]) AS u(id, embedding) WHERE m.id = u.id`,
        [rows.map((row) => row.id), vectors.map((vector) => toVectorLiteral(vector))],
      )
      total += rows.length
    }
  }

  private async embed(text: string): Promise<number[] | null> {
    if (!this.embeddings) return null
    const [vector] = await this.embeddings.embed([text])
    return vector ?? null
  }
}
