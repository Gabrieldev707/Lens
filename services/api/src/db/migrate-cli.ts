import { loadEnv } from '../config/env'
import { migrate } from './migrate'
import { createPool } from './pool'

const env = loadEnv()
const target = process.argv.includes('--test') ? env.TEST_DATABASE_URL : env.DATABASE_URL
const db = createPool(target, { max: 1 })

try {
  const result = await migrate(db)
  const where = new URL(target).pathname.slice(1)
  if (result.applied.length === 0) {
    console.log(`[${where}] up to date (${result.alreadyApplied} migrations)`)
  } else {
    for (const name of result.applied) console.log(`[${where}] applied ${name}`)
  }
} catch (error) {
  console.error((error as Error).message)
  process.exitCode = 1
} finally {
  await db.end()
}
