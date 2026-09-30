import { applySettingsPatch, DEFAULT_SETTINGS, SettingsSchema, type Settings, type SettingsPatch } from '@lens/schemas'
import { create } from 'zustand'
import { api } from '../lib/api'

interface SettingsState {
  settings: Settings
  loaded: boolean
  load: () => Promise<void>
  /** Optimistic: applies locally at once, then persists (reverts if the server refuses). */
  update: (patch: SettingsPatch) => Promise<void>
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  load: async () => {
    const settings = await api('GET', '/v1/settings', { schema: SettingsSchema }).catch(() => null)
    if (settings) set({ settings, loaded: true })
  },
  update: async (patch) => {
    const previous = get().settings
    set({ settings: applySettingsPatch(previous, patch) })
    try {
      const saved = await api('PATCH', '/v1/settings', { body: patch, schema: SettingsSchema })
      set({ settings: saved })
    } catch {
      set({ settings: previous })
    }
  },
}))

export const settings = (): Settings => useSettingsStore.getState().settings
