import type { ResumeBundle } from '@lens/schemas'
import { create } from 'zustand'

/** UI state (spec §37.2): which view is showing and which video is open. */
export interface OpenVideo {
  /** LENS video id (database). */
  videoId: string
  /** YouTube id used by the player. */
  sourceId: string
  title: string
  /** Explicit start position; null continues where the session stopped. */
  startMs: number | null
}

export type CompanionTab = 'companion' | 'transcript' | 'study'

/** Something to do once the study view is ready (e.g. "Recap first" from the resume card). */
export type StudyIntent = { kind: 'recap' } | null

interface UiState {
  view: 'library' | 'study'
  openVideo: OpenVideo | null
  companionTab: CompanionTab
  threadExpanded: boolean
  studyIntent: StudyIntent
  /** Offered once per app launch (spec §12.2). */
  resume: ResumeBundle | null
  settingsOpen: boolean
  settingsSection: 'Geral' | 'Estudo' | 'Voz' | 'Companion' | 'Avançado'
  setSettingsOpen: (open: boolean) => void
  openSettingsSection: (section: UiState['settingsSection']) => void
  /** The video reached its end: offer the smart ending (spec §21). */
  videoEnded: boolean
  setVideoEnded: (ended: boolean) => void
  openStudy: (video: OpenVideo, options?: { intent?: StudyIntent; threadExpanded?: boolean }) => void
  showLibrary: () => void
  setCompanionTab: (tab: CompanionTab) => void
  setThreadExpanded: (expanded: boolean) => void
  consumeStudyIntent: () => StudyIntent
  setResume: (bundle: ResumeBundle | null) => void
}

export const useUiStore = create<UiState>((set, get) => ({
  view: 'library',
  openVideo: null,
  companionTab: 'companion',
  threadExpanded: false,
  studyIntent: null,
  resume: null,
  settingsOpen: false,
  settingsSection: 'Geral',
  setSettingsOpen: (settingsOpen) => set({ settingsOpen, ...(settingsOpen ? { settingsSection: 'Geral' as const } : {}) }),
  openSettingsSection: (settingsSection) => set({ settingsOpen: true, settingsSection }),
  videoEnded: false,
  setVideoEnded: (videoEnded) => set({ videoEnded }),
  openStudy: (video, options = {}) =>
    set({
      view: 'study',
      openVideo: video,
      resume: null,
      companionTab: 'companion',
      studyIntent: options.intent ?? null,
      videoEnded: false,
      threadExpanded: options.threadExpanded ?? false,
    }),
  showLibrary: () => set({ view: 'library' }),
  setCompanionTab: (companionTab) => set({ companionTab }),
  setThreadExpanded: (threadExpanded) => set({ threadExpanded }),
  consumeStudyIntent: () => {
    const intent = get().studyIntent
    set({ studyIntent: null })
    return intent
  },
  setResume: (resume) => set({ resume }),
}))
