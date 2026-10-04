import type { Quiz, QuizQuestion } from '@lens/schemas'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const quizApiMock = vi.hoisted(() => ({
  start: vi.fn(),
  active: vi.fn(),
  answer: vi.fn(),
  complete: vi.fn(),
}))
vi.mock('../lib/quiz-api', () => ({ quizApi: quizApiMock }))

const { matchChoice, quizAwaitingAnswer, useQuizStore } = await import('./quiz')
const { useSessionStore } = await import('./session')
const { useUiStore } = await import('./ui')

const question = (overrides: Partial<QuizQuestion> = {}): QuizQuestion => ({
  id: '00000000-0000-4000-8000-0000000000a1',
  seq: 0,
  level: 'recall',
  format: 'multiple_choice',
  prompt: 'O que a autorização decide?',
  choices: ['Quem é o usuário', 'O que o usuário pode acessar', 'Qual senha usar'],
  sourceStartMs: 144_000,
  attempt: null,
  reveal: null,
  ...overrides,
})

const quiz = (questions: QuizQuestion[]): Quiz => ({
  id: '00000000-0000-4000-8000-0000000000q1',
  sessionId: '00000000-0000-4000-8000-0000000000s1',
  scope: 'recent',
  status: 'active',
  positionMs: 150_000,
  questions,
  weakness: null,
  createdAt: new Date().toISOString(),
  completedAt: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  useQuizStore.getState().close()
  useUiStore.getState().setCompanionTab('companion')
  useSessionStore.setState({ session: { id: '00000000-0000-4000-8000-0000000000s1', currentPositionMs: 150_000 } as never })
})

describe('matchChoice (voice answers to multiple choice)', () => {
  const choices = ['Quem é o usuário', 'O que o usuário pode acessar', 'Qual senha usar']
  it.each([
    ['letra b', 1],
    ['B.', 1],
    ['alternativa 3', 2],
    ['a segunda', 1],
    ['acho que é o que o usuário pode acessar', 1],
  ])('%j → %i', (spoken, index) => {
    expect(matchChoice(spoken, choices)).toBe(index)
  })

  it.each(['não sei', 'letra d', 'usuário'])('refuses to guess on %j', (spoken) => {
    expect(matchChoice(spoken, choices)).toBeNull()
  })
})

describe('quiz flow', () => {
  it('returns to a minimized generation with one action and without another request', async () => {
    let resolve!: (value: Quiz) => void
    quizApiMock.start.mockReturnValue(new Promise<Quiz>((done) => { resolve = done }))
    const pending = useQuizStore.getState().start('recent')
    useQuizStore.getState().minimize()
    await useQuizStore.getState().start('recent')
    expect(useQuizStore.getState().visible).toBe(true)
    expect(quizApiMock.start).toHaveBeenCalledOnce()
    resolve(quiz([question()]))
    await pending
  })
  it('minimizes and resumes without regenerating or losing a typed answer', async () => {
    quizApiMock.start.mockResolvedValue(quiz([question()]))
    await useQuizStore.getState().start('recent')
    useQuizStore.getState().setDraft(question().id, 'Resposta em progresso')
    const active = useQuizStore.getState().quiz
    useQuizStore.getState().minimize()
    expect(quizAwaitingAnswer()).toBe(false)
    await useQuizStore.getState().start('recent')
    expect(quizApiMock.start).toHaveBeenCalledOnce()
    expect(useQuizStore.getState().quiz).toBe(active)
    expect(useQuizStore.getState().drafts[question().id]).toBe('Resposta em progresso')
    expect(quizAwaitingAnswer()).toBe(true)
    useUiStore.getState().setCompanionTab('transcript')
    expect(quizAwaitingAnswer()).toBe(false)
  })

  it('keeps a generation running while minimized, without stealing the conversation', async () => {
    let resolve!: (value: Quiz) => void
    quizApiMock.start.mockReturnValue(new Promise<Quiz>((done) => { resolve = done }))
    const pending = useQuizStore.getState().start('recent')
    useQuizStore.getState().minimize()
    resolve(quiz([question()]))
    await pending
    expect(useQuizStore.getState()).toMatchObject({ phase: 'answering', visible: false })
    useQuizStore.getState().resume()
    expect(quizAwaitingAnswer()).toBe(true)
  })

  it('ignores a generation that finishes after leaving the study', async () => {
    let resolve!: (value: Quiz) => void
    quizApiMock.start.mockReturnValue(new Promise<Quiz>((done) => { resolve = done }))
    const pending = useQuizStore.getState().start('recent')
    useQuizStore.getState().close()
    resolve(quiz([question()]))
    await pending
    expect(useQuizStore.getState()).toMatchObject({ quiz: null, phase: 'idle', visible: false })
  })

  it('answers by voice, then shows feedback and moves on', async () => {
    const open = question({ id: '00000000-0000-4000-8000-0000000000a2', seq: 1, format: 'scenario', choices: [] })
    quizApiMock.start.mockResolvedValue(quiz([question(), open]))
    await useQuizStore.getState().start('recent')
    expect(quizAwaitingAnswer()).toBe(true)

    const answered = question({
      attempt: {
        id: '00000000-0000-4000-8000-0000000000t1',
        questionId: question().id,
        answer: 'O que o usuário pode acessar',
        inputMode: 'voice',
        verdict: 'correct',
        feedback: { summary: 'Isso.', whatWasCorrect: 'x', whatWasMissing: '', confusion: null, needsExample: false, revisitMs: null },
        createdAt: new Date().toISOString(),
      },
    })
    quizApiMock.answer.mockResolvedValue({ attempt: answered.attempt, question: answered })
    await useQuizStore.getState().answerByVoice('letra b')
    expect(quizApiMock.answer).toHaveBeenCalledWith(question().id, { answer: 'O que o usuário pode acessar', choiceIndex: 1, inputMode: 'voice' })
    expect(quizAwaitingAnswer()).toBe(false)

    useQuizStore.getState().next()
    expect(useQuizStore.getState().index).toBe(1)
    expect(quizAwaitingAnswer()).toBe(true)
  })

  it('asks the user to tap when a spoken choice is ambiguous, without submitting', async () => {
    quizApiMock.start.mockResolvedValue(quiz([question()]))
    await useQuizStore.getState().start('recent')
    await useQuizStore.getState().answerByVoice('hmm não sei')
    expect(quizApiMock.answer).not.toHaveBeenCalled()
    expect(useQuizStore.getState().error).toMatch(/Toque na opção/)
  })

  it('restores an unfinished quiz at the first unanswered question', async () => {
    const done = question({ attempt: { verdict: 'incorrect' } as never })
    const pending = question({ id: '00000000-0000-4000-8000-0000000000a3', seq: 1 })
    quizApiMock.active.mockResolvedValue({ quiz: quiz([done, pending]) })
    await useQuizStore.getState().restore('00000000-0000-4000-8000-0000000000s1')
    expect(useQuizStore.getState()).toMatchObject({ phase: 'answering', index: 1 })
  })

  it('reports generation failures in the panel', async () => {
    quizApiMock.start.mockRejectedValue(new Error('boom'))
    await useQuizStore.getState().start('video')
    expect(useQuizStore.getState()).toMatchObject({ phase: 'idle', quiz: null, error: 'Não consegui montar o quiz.' })
  })

  it('retries with the scope of the failed attempt', async () => {
    quizApiMock.start.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(quiz([question()]))
    await useQuizStore.getState().start('video')
    await useQuizStore.getState().retry()
    expect(quizApiMock.start).toHaveBeenLastCalledWith(expect.any(String), 'video', expect.any(Number))
    expect(useQuizStore.getState()).toMatchObject({ phase: 'answering', error: null })
  })
})

describe('asking for a quiz in words (Etapa 2 finding)', () => {
  it('"Me testa sobre o que eu acabei de estudar" opens the structured quiz, not a chat turn', async () => {
    const { useCompanionStore } = await import('./companion')
    quizApiMock.start.mockResolvedValue(quiz([question(), question({ id: '00000000-0000-4000-8000-0000000000a2', level: 'application' })]))
    const result = await useCompanionStore.getState().send('Me testa sobre o que eu acabei de estudar.')
    expect(result).toBe('command')
    expect(quizApiMock.start).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000s1', 'recent', expect.any(Number))
    await vi.waitFor(() => expect(useQuizStore.getState().quiz?.questions).toHaveLength(2))
    expect(useCompanionStore.getState().messages).toHaveLength(0)
  })
})
