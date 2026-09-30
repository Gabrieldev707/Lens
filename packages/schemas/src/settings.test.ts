import { describe, expect, it } from 'vitest'
import { applySettingsPatch, DEFAULT_SETTINGS, resolveSettings, SettingsPatchSchema, SettingsSchema } from './settings'

describe('settings', () => {
  it('defaults form a complete, valid settings object', () => {
    expect(SettingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS)
    expect(resolveSettings({})).toEqual(DEFAULT_SETTINGS)
  })

  it('a partial patch only touches the fields it names', () => {
    const patch = SettingsPatchSchema.parse({ voice: { voiceSpeed: 1.2 } })
    expect(patch).toEqual({ voice: { voiceSpeed: 1.2 } })
    const first = applySettingsPatch(DEFAULT_SETTINGS, { voice: { replyWithVoice: true } })
    const second = applySettingsPatch(first, patch)
    expect(second.voice.replyWithVoice).toBe(true)
    expect(second.voice.voiceSpeed).toBe(1.2)
  })

  it('ignores corrupt stored overrides instead of crashing', () => {
    expect(resolveSettings({ voice: { voiceSpeed: 'fast' } })).toEqual(DEFAULT_SETTINGS)
    expect(resolveSettings(null)).toEqual(DEFAULT_SETTINGS)
  })

  it('keeps the calm defaults from the spec', () => {
    expect(DEFAULT_SETTINGS.study.studyModeEnabled).toBe(false)
    expect(DEFAULT_SETTINGS.study.answerLength).toBe('short')
    expect(DEFAULT_SETTINGS.ai.memoryEnabled).toBe(true)
    expect(DEFAULT_SETTINGS.voice.videoWhileRecording).toBe('pause')
  })

  it('rejects unknown enum values in patches', () => {
    expect(SettingsPatchSchema.safeParse({ voice: { videoWhileRecording: 'mute' } }).success).toBe(false)
  })
})
