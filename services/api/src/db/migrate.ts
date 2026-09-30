import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from './pool'

const MIGRATION_FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/
/** Arbitrary constant: serializes concurrent migration runs across processes. */
const ADVISORY_LOCK_KEY = 7_311_742

export interface Migration {
  version: string
  name: string
  sql: string
  checksum: string
}

export interface MigrateResult {
  applied: string[]
  alreadyApplied: number
}

/** Locates `services/api/migrations` from both `src/` (tsx) and `dist/` (bundled) layouts. */
export function findMigrationsDir(start = path.dirname(fileURLToPath(import.meta.url))): string {
  let dir = start
  for (let i = 0; i < 6; i++) {
    const candidate = path.join(dir, 'migrations')
    if (existsSync(candidate)) return candidate
    dir = path.dirname(dir)
  }
  throw new Error(`migrations directory not found above ${start}`)
}

export async function loadMigrations(dir: string): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((file) => MIGRATION_FILE.test(file)).sort()
  const migrations: Migration[] = []
  for (const file of files) {
    const [, version = '', name = ''] = MIGRATION_FILE.exec(file) ?? []
    const sql = await readFile(path.join(dir, file), 'utf8')
    migrations.push({ version, name, sql, checksum: createHash('sha256').update(sql).digest('hex') })
  }
  const versions = new Set<string>()
  for (const migration of migrations) {
    if (versions.has(migration.version)) throw new Error(`duplicate migration version ${migration.version}`)
    versions.add(migration.version)
  }
  return migrations
}

/**
 * Applies pending migrations in order, each in its own transaction.
 * An already-applied migration whose file changed is a hard error: migrations are immutable.
 */
export async function migrate(db: Db, dir = findMigrationsDir()): Promise<MigrateResult> {
  const migrations = await loadMigrations(dir)
  const client = await db.connect()
  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_KEY])
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    text PRIMARY KEY,
        name       text NOT NULL,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`)
    const { rows } = await client.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations',
    )
    const applied = new Map(rows.map((row) => [row.version, row.checksum]))

    const result: MigrateResult = { applied: [], alreadyApplied: 0 }
    for (const migration of migrations) {
      const existing = applied.get(migration.version)
      if (existing !== undefined) {
        if (existing !== migration.checksum) {
          throw new Error(
            `migration ${migration.version}_${migration.name} was modified after being applied; add a new migration instead`,
          )
        }
        result.alreadyApplied++
        continue
      }
      try {
        await client.query('BEGIN')
        await client.query(migration.sql)
        await client.query('INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
          migration.version,
          migration.name,
          migration.checksum,
        ])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw new Error(`migration ${migration.version}_${migration.name} failed: ${(error as Error).message}`, {
          cause: error,
        })
      }
      result.applied.push(`${migration.version}_${migration.name}`)
    }
    return result
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]).catch(() => undefined)
    client.release()
  }
}
