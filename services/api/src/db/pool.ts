import pg from 'pg'

const INT8_OID = 20

/**
 * Millisecond positions are stored as `bigint`. They stay far below 2^53, so parsing
 * them as JS numbers is lossless. Scoped to our pools instead of mutating pg globals.
 */
const types = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
    if (oid === INT8_OID && format !== 'binary') return (value: string) => Number.parseInt(value, 10)
    return pg.types.getTypeParser(oid, format)
  }) as typeof pg.types.getTypeParser,
}

export type Db = pg.Pool
export type DbClient = pg.PoolClient
/** Anything that can run a query: the pool or a client inside a transaction. */
export type Queryable = Pick<pg.Pool, 'query'>

export function createPool(connectionString: string, options: { max?: number } = {}): Db {
  return new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    application_name: 'lens-api',
    idleTimeoutMillis: 30_000,
    types,
    // Vector searches are always filtered (by video, by user). pgvector >= 0.8 iterative
    // index scans keep producing candidates until the LIMIT is met after filtering.
    options: '-c hnsw.iterative_scan=relaxed_order',
  })
}

/** Runs `fn` inside a transaction, rolling back on any error. */
export async function withTransaction<T>(db: Db, fn: (client: DbClient) => Promise<T>): Promise<T> {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

export function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString()
}

export function toIsoOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIso(value)
}
