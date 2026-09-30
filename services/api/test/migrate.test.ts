import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadEnv } from '../src/config/env'
import { findMigrationsDir, loadMigrations, migrate } from '../src/db/migrate'

const SCHEMA = 'migrate_runner_test'
const env = loadEnv()
let db: pg.Pool
let dir: string

beforeAll(async () => {
  const admin = new pg.Pool({ connectionString: env.TEST_DATABASE_URL, max: 1 })
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}`)
  await admin.end()
  // Isolated schema so the runner's bookkeeping does not touch the real test schema.
  db = new pg.Pool({ connectionString: env.TEST_DATABASE_URL, max: 2, options: `-c search_path=${SCHEMA}` })
  dir = await mkdtemp(path.join(tmpdir(), 'lens-migrations-'))
})

afterAll(async () => {
  await db.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
  await db.end()
  await rm(dir, { recursive: true, force: true })
})

describe('migration runner', () => {
  it('applies pending migrations in order, then is idempotent', async () => {
    await writeFile(path.join(dir, '0001_create_a.sql'), 'CREATE TABLE a (id int);')
    await writeFile(path.join(dir, '0002_create_b.sql'), 'CREATE TABLE b (a_id int);')
    expect((await migrate(db, dir)).applied).toEqual(['0001_create_a', '0002_create_b'])
    expect(await migrate(db, dir)).toEqual({ applied: [], alreadyApplied: 2 })
  })

  it('rolls back a failing migration and reports it', async () => {
    await writeFile(path.join(dir, '0003_broken.sql'), 'CREATE TABLE c (id int); SELECT * FROM missing_table;')
    await expect(migrate(db, dir)).rejects.toThrow(/0003_broken failed/)
    const { rowCount } = await db.query("SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tablename = 'c'", [SCHEMA])
    expect(rowCount).toBe(0)
    await rm(path.join(dir, '0003_broken.sql'))
  })

  it('refuses to run when an applied migration was edited', async () => {
    await writeFile(path.join(dir, '0001_create_a.sql'), 'CREATE TABLE a (id bigint);')
    await expect(migrate(db, dir)).rejects.toThrow(/modified after being applied/)
  })

  it('finds the real migrations directory and it has no duplicate versions', async () => {
    const migrations = await loadMigrations(findMigrationsDir())
    expect(migrations[0]?.version).toBe('0001')
  })
})
