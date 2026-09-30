import { z } from 'zod'

/**
 * User settings (spec §49).
 *
 * Field schemas carry no `.default()`: in zod 4 a default inside `.partial()` still
 * fires, which would turn every partial patch into a full section and silently reset
 * earlier overrides. Defaults live in one explicit, fully typed object instead.
 */
export const GeneralSettingsSchema = z.object({
  theme: z.enum(['dark', 'light', 'system']),
  fontScale: z.number().min(0.85).max(1.4),
  reduceMotion: z.boolean(),
  highContrast: z.boolean(),
  language: z.enum(['pt-BR', 'en']),
})

export const StudySettingsSchema = z.object({
  studyModeEnabled: z.boolean(),
  pauseOnBlur: z.boolean(),
  returnToContext: z.boolean(),
  proactiveSuggestions: z.boolean(),
  quizSuggestions: z.boolean(),
  answerLength: z.enum(['short', 'medium', 'long']),
})

export const VoiceSettingsSchema = z.object({
  inputDeviceId: z.string().nullable(),
  showLiveTranscript: z.boolean(),
  replyWithVoice: z.boolean(),
  companionVoice: z.string().min(1).max(32),
  voiceSpeed: z.number().min(0.5).max(2),
  interruptTtsOnRecord: z.boolean(),
  videoWhileRecording: z.enum(['pause', 'keep_playing']),
  resumeAfterAnswer: z.enum(['offer', 'auto', 'never']),
})

export const AiSettingsSchema = z.object({
  answerDepth: z.enum(['concise', 'balanced', 'deep']),
  debateStrictness: z.enum(['gentle', 'balanced', 'strict']),
  useGeneralKnowledge: z.boolean(),
  memoryEnabled: z.boolean(),
  visualExplanations: z.boolean(),
})

export const PerformanceSettingsSchema = z.object({
  orbQuality: z.enum(['off', 'low', 'medium', 'high']),
  reduceOrbOnBattery: z.boolean(),
  preloadTranscript: z.boolean(),
})

export const SettingsSchema = z.object({
  general: GeneralSettingsSchema,
  study: StudySettingsSchema,
  voice: VoiceSettingsSchema,
  ai: AiSettingsSchema,
  performance: PerformanceSettingsSchema,
})
export type Settings = z.infer<typeof SettingsSchema>
export type SettingsSection = keyof Settings

export const SettingsPatchSchema = z.object({
  general: GeneralSettingsSchema.partial().optional(),
  study: StudySettingsSchema.partial().optional(),
  voice: VoiceSettingsSchema.partial().optional(),
  ai: AiSettingsSchema.partial().optional(),
  performance: PerformanceSettingsSchema.partial().optional(),
})
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>

export const DEFAULT_SETTINGS: Settings = {
  general: {
    theme: 'dark', // §3.6 dark-mode-first
    fontScale: 1,
    reduceMotion: false,
    highContrast: false,
    language: 'pt-BR',
  },
  study: {
    studyModeEnabled: false, // §29: nothing is forcibly locked by default
    pauseOnBlur: false,
    returnToContext: true,
    proactiveSuggestions: false,
    quizSuggestions: true,
    answerLength: 'short', // §3.2
  },
  voice: {
    inputDeviceId: null,
    showLiveTranscript: false,
    replyWithVoice: false,
    companionVoice: 'marin',
    voiceSpeed: 1,
    interruptTtsOnRecord: true,
    videoWhileRecording: 'pause', // §6.3 default: pause and freeze the timestamp
    resumeAfterAnswer: 'offer', // §6.3 default: answer, then offer to resume
  },
  ai: {
    answerDepth: 'concise',
    debateStrictness: 'balanced',
    useGeneralKnowledge: true,
    memoryEnabled: true, // §3.4 memory is core
    visualExplanations: true,
  },
  performance: {
    orbQuality: 'medium',
    reduceOrbOnBattery: true,
    preloadTranscript: true,
  },
}

/** Effective settings = defaults with stored (possibly stale or partial) overrides on top. */
export function resolveSettings(overrides: unknown): Settings {
  const stored = SettingsPatchSchema.safeParse(overrides)
  return applySettingsPatch(DEFAULT_SETTINGS, stored.success ? stored.data : {})
}

export function applySettingsPatch(base: Settings, patch: SettingsPatch): Settings {
  return {
    general: { ...base.general, ...patch.general },
    study: { ...base.study, ...patch.study },
    voice: { ...base.voice, ...patch.voice },
    ai: { ...base.ai, ...patch.ai },
    performance: { ...base.performance, ...patch.performance },
  }
}
