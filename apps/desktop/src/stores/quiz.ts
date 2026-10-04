import { normalizeUtterance } from '@lens/domain'
import type { InputMode, Quiz, QuizQuestion } from '@lens/schemas'
import { create } from 'zustand'
import { ApiRequestError } from '../lib/api'
import { quizApi } from '../lib/quiz-api'
import { player } from './player'
import { useSessionStore } from './session'
import { useUiStore } from './ui'

/** Structured quiz (spec §22, §44) shown in the companion panel. */
export type QuizPhase = 'idle' | 'generating' | 'answering' | 'evaluating' | 'finishing' | 'finished'

interface QuizState {
  quiz: Quiz | null
  phase: QuizPhase
  error: string | null
  /** Index of the question on screen. */
  index: number
  visible: boolean
  drafts: Record<string, string>
  setDraft: (questionId: string, text: string) => void
  minimize: () => void
  resume: () => void
  start: (scope: 'recent' | 'video') => Promise<void>
  /** Generates again with the scope of the last attempt (after a failure). */
  retry: () => Promise<void>
  restore: (sessionId: string) => Promise<void>
  answer: (text: string, options?: { choiceIndex?: number; inputMode?: InputMode }) => Promise<void>
  /** Voice answers to a multiple-choice question: "letra b", "a segunda", or the option text. */
  answerByVoice: (text: string) => Promise<void>
  next: () => void
  finish: () => Promise<void>
  close: () => void
}

const LETTERS = ['a', 'b', 'c', 'd']
const ORDINALS = ['primeira', 'segunda', 'terceira', 'quarta']

/** Maps a spoken reply to a choice index, or null when it is not clearly one option. */
export function matchChoice(spoken: string, choices: readonly string[]): number | null {
  const text = normalizeUtterance(spoken)
  const letter = /^(?:letra |alternativa |opcao )?([abcd])$/.exec(text)?.[1]
  if (letter) {
    const index = LETTERS.indexOf(letter)
    return index < choices.length ? index : null
  }
  const number = /^(?:alternativa |opcao |numero )?([1-4])$/.exec(text)?.[1]
  if (number) return Number(number) - 1 < choices.length ? Number(number) - 1 : null
  const ordinal = ORDINALS.findIndex((word) => new RegExp(`\\b${word}\\b`).test(text))
  if (ordinal !== -1 && ordinal < choices.length) return ordinal
  const matches = choices.map((c, i) => [normalizeUtterance(c), i] as const).filter(([c]) => c.length > 3 && text.includes(c))
  return matches.length === 1 ? (matches[0]?.[1] ?? null) : null
}

const firstUnanswered = (quiz: Quiz) => {
  const index = quiz.questions.findIndex((q) => !q.attempt)
  return index === -1 ? Math.max(0, quiz.questions.length - 1) : index
}

let lastScope: 'recent' | 'video' = 'recent'
// Late responses from a closed study must never repopulate the next video's quiz.
let generation = 0

export const useQuizStore = create<QuizState>((set, get) => {
  const replaceQuestion = (question: QuizQuestion) => {
    const quiz = get().quiz
    if (!quiz) return
    set({ quiz: { ...quiz, questions: quiz.questions.map((q) => (q.id === question.id ? question : q)) } })
  }
  const failure = (error: unknown, fallback: string) => (error instanceof ApiRequestError ? error.message : fallback)

  return {
    quiz: null,
    phase: 'idle',
    error: null,
    index: 0,
    visible: false,
    drafts: {},
    setDraft: (questionId, text) => set({ drafts: { ...get().drafts, [questionId]: text } }),
    minimize: () => set({ visible: false }),
    resume: () => {
      useUiStore.getState().setCompanionTab('companion')
      set({ visible: true })
    },
    start: async (scope) => {
      const session = useSessionStore.getState().session
      if (!session) return
      if (get().phase === 'generating') {
        get().resume()
        return
      }
      if (get().quiz && get().phase !== 'finished') {
        get().resume()
        return
      }
      const token = ++generation
      lastScope = scope
      useUiStore.getState().setCompanionTab('companion')
      set({ phase: 'generating', error: null, quiz: null, index: 0, visible: true, drafts: {} })
      try {
        const quiz = await quizApi.start(session.id, scope, player()?.getPositionMs() ?? session.currentPositionMs)
        if (token !== generation) return
        set({ quiz, phase: 'answering', index: 0 })
      } catch (error) {
        if (token !== generation) return
        set({ phase: 'idle', error: failure(error, 'Não consegui montar o quiz.') })
      }
    },
    retry: () => get().start(lastScope),
    restore: async (sessionId) => {
      const token = ++generation
      const { quiz } = await quizApi.active(sessionId).catch(() => ({ quiz: null }))
      if (token !== generation) return
      if (quiz) set({ quiz, phase: 'answering', index: firstUnanswered(quiz), error: null, visible: true, drafts: {} })
      else set({ quiz: null, phase: 'idle', index: 0, error: null, visible: false, drafts: {} })
    },
    answer: async (text, options = {}) => {
      const question = get().quiz?.questions[get().index]
      if (!question || question.attempt || get().phase !== 'answering') return
      const token = generation
      set({ phase: 'evaluating', error: null })
      try {
        const result = await quizApi.answer(question.id, {
          answer: text,
          inputMode: options.inputMode ?? 'text',
          ...(options.choiceIndex !== undefined ? { choiceIndex: options.choiceIndex } : {}),
        })
        if (token !== generation) return
        replaceQuestion(result.question)
        set({ phase: 'answering' })
      } catch (error) {
        if (token !== generation) return
        set({ phase: 'answering', error: failure(error, 'Não consegui corrigir a resposta. Tente de novo.') })
      }
    },
    answerByVoice: async (text) => {
      const question = get().quiz?.questions[get().index]
      if (!question) return
      if (question.format === 'multiple_choice') {
        const choiceIndex = matchChoice(text, question.choices)
        if (choiceIndex === null) {
          set({ error: `Não reconheci qual alternativa você escolheu ("${text}"). Toque na opção ou diga "letra a", "letra b"…` })
          return
        }
        await get().answer(question.choices[choiceIndex] ?? text, { choiceIndex, inputMode: 'voice' })
        return
      }
      await get().answer(text, { inputMode: 'voice' })
    },
    next: () => {
      const quiz = get().quiz
      if (quiz) set({ index: Math.min(get().index + 1, quiz.questions.length - 1), error: null })
    },
    finish: async () => {
      const quiz = get().quiz
      if (!quiz || get().phase !== 'answering') return
      const token = generation
      set({ phase: 'finishing', error: null })
      try {
        const completed = await quizApi.complete(quiz.id)
        if (token !== generation) return
        set({ quiz: completed, phase: 'finished' })
      } catch (error) {
        if (token !== generation) return
        set({ phase: 'answering', error: failure(error, 'Não consegui fechar o quiz. Tente de novo.') })
      }
    },
    close: () => {
      generation++
      set({ quiz: null, phase: 'idle', index: 0, error: null, visible: false, drafts: {} })
    },
  }
})

/** True while the next voice or typed input is an answer to the quiz on screen. */
export function quizAwaitingAnswer(): boolean {
  const { quiz, phase, index, visible } = useQuizStore.getState()
  return visible && useUiStore.getState().companionTab === 'companion' && phase === 'answering' && quiz !== null && quiz.questions[index]?.attempt === null
}
