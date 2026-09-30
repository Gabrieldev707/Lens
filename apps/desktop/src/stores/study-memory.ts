import type { Hypothesis, HypothesisStatus, Memory, OpenQuestion } from '@lens/schemas'
import { create } from 'zustand'
import { memoryApi } from '../lib/memory-api'

/** A short, calm acknowledgement of what the companion kept (spec §15, §16, §40). */
export interface MemoryNotice {
  id: string
  messageId: string | null
  text: string
}

interface StudyMemoryState {
  hypotheses: Hypothesis[]
  openQuestions: OpenQuestion[]
  memories: Memory[]
  notices: MemoryNotice[]
  /** An open question the current part of the video seems to answer (spec §16). */
  surfaced: OpenQuestion | null
  load: (videoId: string) => Promise<void>
  upsertHypothesis: (hypothesis: Hypothesis) => void
  upsertOpenQuestion: (question: OpenQuestion) => void
  addMemory: (memory: Memory) => void
  notify: (notice: MemoryNotice) => void
  setHypothesisStatus: (id: string, status: HypothesisStatus) => Promise<void>
  reviseHypothesis: (id: string, statement: string) => Promise<void>
  closeOpenQuestion: (id: string, status: 'resolved' | 'dismissed') => Promise<void>
  forgetMemory: (id: string) => Promise<void>
  setSurfaced: (question: OpenQuestion | null) => void
  clear: () => void
}

export const useStudyMemoryStore = create<StudyMemoryState>((set, get) => ({
  hypotheses: [],
  openQuestions: [],
  memories: [],
  notices: [],
  surfaced: null,
  load: async (videoId) => {
    // Hypotheses and open questions are user-level (they travel across videos, §11.3).
    const [hypotheses, openQuestions, memories] = await Promise.all([
      memoryApi.hypotheses().catch(() => []),
      memoryApi.openQuestions().catch(() => []),
      memoryApi.memories(videoId).catch(() => []),
    ])
    set({ hypotheses, openQuestions, memories })
  },
  upsertHypothesis: (hypothesis) =>
    set((state) => ({ hypotheses: [hypothesis, ...state.hypotheses.filter((h) => h.id !== hypothesis.id)] })),
  upsertOpenQuestion: (question) =>
    set((state) => ({
      openQuestions:
        question.status === 'open'
          ? [question, ...state.openQuestions.filter((q) => q.id !== question.id)]
          : state.openQuestions.filter((q) => q.id !== question.id),
    })),
  addMemory: (memory) => set((state) => ({ memories: [memory, ...state.memories.filter((m) => m.id !== memory.id)] })),
  notify: (notice) => set((state) => ({ notices: [...state.notices.filter((n) => n.id !== notice.id), notice] })),
  setHypothesisStatus: async (id, status) => get().upsertHypothesis(await memoryApi.updateHypothesis(id, { status })),
  reviseHypothesis: async (id, statement) =>
    get().upsertHypothesis(await memoryApi.updateHypothesis(id, { status: 'revised', statement })),
  closeOpenQuestion: async (id, status) => get().upsertOpenQuestion(await memoryApi.updateOpenQuestion(id, { status })),
  forgetMemory: async (id) => {
    await memoryApi.deleteMemory(id)
    set((state) => ({ memories: state.memories.filter((m) => m.id !== id) }))
  },
  setSurfaced: (surfaced) => set({ surfaced }),
  clear: () => set({ hypotheses: [], openQuestions: [], memories: [], notices: [], surfaced: null }),
}))
