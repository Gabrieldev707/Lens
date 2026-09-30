import { resolveSettings, SettingsPatchSchema, type Settings, type SettingsPatch } from '@lens/schemas'
import type { Queryable } from '../../db/pool'

export async function getSettings(db: Queryable, userId: string): Promise<Settings> {
  return resolveSettings(await getOverrides(db, userId))
}

/** Merges a section-wise patch into the stored overrides; returns the effective settings. */
export async function updateSettings(db: Queryable, userId: string, patch: SettingsPatch): Promise<Settings> {
  const stored = SettingsPatchSchema.safeParse(await getOverrides(db, userId))
  const current: SettingsPatch = stored.success ? stored.data : {}
  const overrides: SettingsPatch = {
    general: mergeSection(current.general, patch.general),
    study: mergeSection(current.study, patch.study),
    voice: mergeSection(current.voice, patch.voice),
    ai: mergeSection(current.ai, patch.ai),
    performance: mergeSection(current.performance, patch.performance),
  }

  await db.query(
    `INSERT INTO user_settings (user_id, settings) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET settings = EXCLUDED.settings`,
    [userId, JSON.stringify(overrides)],
  )
  return resolveSettings(overrides)
}

function mergeSection<T extends object>(current: T | undefined, patch: T | undefined): T | undefined {
  return current || patch ? ({ ...current, ...patch } as T) : undefined
}

/** Only overrides are stored, so improving a default reaches existing users. */
async function getOverrides(db: Queryable, userId: string): Promise<unknown> {
  const { rows } = await db.query<{ settings: unknown }>('SELECT settings FROM user_settings WHERE user_id = $1', [userId])
  return rows[0]?.settings ?? {}
}
