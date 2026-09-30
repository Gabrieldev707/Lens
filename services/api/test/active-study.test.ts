import { QuizSchema, type StudySession } from '@lens/schemas'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { StructuredRequest } from '../src/ai/companion-model'
import { completed, ofType, parseSse, syntheticLecture } from './fakes'
import { clientHeaders, createTestContext, type TestContext } from './helpers'

let t: TestContext

beforeAll(async () => {
  t = await createTestContext()
})
beforeEach(async () => {
  await t.reset()
  t.model.reset()
})
afterAll(async () => {
  await t.close()
})

const inject = (method: 'GET' | 'POST', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: clientHeaders, ...(payload ? { payload } : {}) })

async function studySession(sourceId = 'LECTURE0001', title = 'Auth lecture'): Promise<StudySession> {
  t.youtube.add(sourceId, {
    title,
    durationMs: 360_000,
    description: '0:00 Authentication\n2:00 Authorization\n4:00 Kerberos',
    tracks: [{ track: { languageCode: 'en', kind: 'manual', name: 'English' }, segments: syntheticLecture() }],
  })
  const video = (await inject('POST', '/v1/videos', { url: `https://youtu.be/${sourceId}` })).json()
  await t.app.lens.ingestion.idle()
  return (await inject('POST', '/v1/sessions', { videoId: video.id })).json() as StudySession
}

const GENERATED = {
  questions: [
    {
      level: 'recall',
      format: 'multiple_choice',
      prompt: 'O que a autorização decide?',
      choices: ['Quem é o usuário', 'O que o usuário pode acessar', 'Qual senha usar'],
      correct_choice: 1,
      answer_key: 'O acesso, com base em roles e permissões.',
      explanation: 'Autorização vem depois da autenticação e decide o acesso.',
      source_time: '2:24',
    },
    {
      level: 'application',
      format: 'scenario',
      prompt: 'Um usuário autenticado acessa um relatório fora do seu papel. Que controle falhou?',
      choices: [],
      correct_choice: null,
      answer_key: 'A autorização (RBAC): o papel não deveria conceder aquele acesso.',
      explanation: 'Autenticação passou; a falha é de autorização.',
      source_time: '9:59',
    },
  ],
}

/** Structured-output double: routes by schema name and records what it was asked. */
function scriptStructured(overrides: Partial<Record<string, (request: StructuredRequest) => unknown>> = {}) {
  const handlers: Record<string, (request: StructuredRequest) => unknown> = {
    quiz: () => GENERATED,
    quiz_evaluation: () => ({
      verdict: 'partial',
      what_was_correct: 'Você viu que o acesso não deveria acontecer.',
      what_was_missing: 'Faltou dizer que a falha é de autorização, não de autenticação.',
      confusion: 'Mistura autenticação com autorização.',
      needs_example: true,
      summary: 'Quase: o problema é de autorização.',
    }),
    quiz_weakness: () => ({
      has_real_gap: true,
      weakness: 'Distinguir autenticação de autorização.',
      evidence: 'Na questão de cenário atribuiu a falha à autenticação.',
      suggestion: 'Rever o trecho de authorization e montar um exemplo com roles.',
      revisit_time: '2:24',
    }),
    ...overrides,
  }
  t.model.onStructured((request) => handlers[request.schemaName]?.(request) ?? {})
}

async function startQuiz(session: StudySession, positionMs = 150_000) {
  const res = await inject('POST', `/v1/sessions/${session.id}/quizzes`, { scope: 'recent', positionMs })
  expect(res.statusCode).toBe(201)
  return QuizSchema.parse(res.json())
}

describe('structured quiz (spec §22, §44)', () => {
  it('asks only about what was watched and never sends answer keys before an attempt', async () => {
    const session = await studySession()
    scriptStructured()
    const quiz = await startQuiz(session)
    expect(quiz.questions.map((q) => q.level)).toEqual(['recall', 'application'])
    expect(quiz.questions.every((q) => q.reveal === null && q.attempt === null)).toBe(true)
    expect(JSON.stringify(quiz)).not.toContain('com base em roles e permissões')
    // Source times beyond the position cannot be revisited.
    expect(quiz.questions.map((q) => q.sourceStartMs)).toEqual([144_000, null])

    const request = t.model.structuredRequests.find((r) => r.schemaName === 'quiz')
    const content = request?.input[0]?.content ?? ''
    expect(content).toContain('Authorization decides access')
    expect(content).not.toContain('Kerberos issues a ticket') // starts at 4:00, after the position
    expect(content).toContain('Levels: recall, understanding, application')
  })

  it('scores multiple choice deterministically and explains open answers (what was right, missing, where to revisit)', async () => {
    const session = await studySession()
    scriptStructured()
    const quiz = await startQuiz(session)
    const [choice, scenario] = quiz.questions

    const mc = await inject('POST', `/v1/quiz-questions/${choice?.id}/attempts`, { answer: 'Quem é o usuário', choiceIndex: 0 })
    expect(mc.json().attempt).toMatchObject({ verdict: 'incorrect', feedback: { revisitMs: 144_000 } })
    expect(mc.json().question.reveal).toMatchObject({ correctChoice: 1 })
    expect(t.model.structuredRequests.filter((r) => r.schemaName === 'quiz_evaluation')).toHaveLength(0)

    const open = await inject('POST', `/v1/quiz-questions/${scenario?.id}/attempts`, {
      answer: 'foi a autenticação que falhou',
      inputMode: 'voice',
    })
    expect(open.json().attempt).toMatchObject({
      verdict: 'partial',
      inputMode: 'voice',
      feedback: { whatWasMissing: expect.stringContaining('autorização'), confusion: expect.any(String), needsExample: true },
    })
  })

  it('identifies one weakness and remembers it selectively: a recurring gap is merged, not duplicated', async () => {
    const session = await studySession()
    scriptStructured()
    for (let round = 0; round < 2; round++) {
      const quiz = await startQuiz(session)
      for (const question of quiz.questions) {
        await inject('POST', `/v1/quiz-questions/${question.id}/attempts`, { answer: 'foi a autenticação', choiceIndex: 0 })
      }
      const done = QuizSchema.parse((await inject('POST', `/v1/quizzes/${quiz.id}/complete`)).json())
      expect(done).toMatchObject({ status: 'completed', weakness: { weakness: 'Distinguir autenticação de autorização.', revisitMs: 144_000 } })
    }
    const { rows } = await t.db.query<{ importance: number }>("SELECT importance FROM memories WHERE memory_type = 'weakness'")
    expect(rows).toHaveLength(1)
    expect(rows[0]?.importance).toBeGreaterThan(0.75)
  })

  it('records no weakness (and asks no model) when every answer was right', async () => {
    const session = await studySession()
    scriptStructured({
      quiz: () => ({ questions: [GENERATED.questions[0]] }),
    })
    const quiz = await startQuiz(session)
    await inject('POST', `/v1/quiz-questions/${quiz.questions[0]?.id}/attempts`, { answer: 'O que o usuário pode acessar', choiceIndex: 1 })
    const done = (await inject('POST', `/v1/quizzes/${quiz.id}/complete`)).json()
    expect(done.weakness).toBeNull()
    expect(t.model.structuredRequests.some((r) => r.schemaName === 'quiz_weakness')).toBe(false)
    expect((await t.db.query('SELECT 1 FROM memories')).rowCount).toBe(0)
  })

  it('a new quiz replaces the unfinished one; the old one no longer accepts answers', async () => {
    const session = await studySession()
    scriptStructured()
    const first = await startQuiz(session)
    const second = await startQuiz(session)
    const active = (await inject('GET', `/v1/sessions/${session.id}/quizzes/active`)).json()
    expect(active.quiz.id).toBe(second.id)
    const late = await inject('POST', `/v1/quiz-questions/${first.questions[0]?.id}/attempts`, { answer: 'x', choiceIndex: 0 })
    expect(late.statusCode).toBe(409)
  })

  it('drops unusable multiple-choice questions instead of showing them broken', async () => {
    const session = await studySession()
    scriptStructured({
      quiz: () => ({ questions: [{ ...GENERATED.questions[0], correct_choice: 7 }, GENERATED.questions[1]] }),
    })
    const quiz = await startQuiz(session)
    expect(quiz.questions.map((q) => q.format)).toEqual(['scenario'])
  })
})

describe('conversational modes across turns (spec §20, §23, §27)', () => {
  const turn = async (sessionId: string, payload: object) =>
    parseSse((await inject('POST', `/v1/sessions/${sessionId}/turns`, payload)).body)

  it('a debate continues until the user leaves it', async () => {
    const session = await studySession()
    t.model.next([{ type: 'text_delta', delta: 'Discordo em parte. Por que você acha isso?' }, completed()])
    await turn(session.id, { text: 'vamos debater: segurança de agentes é só alinhamento', positionMs: 150_000 })
    const second = await turn(session.id, { text: 'mas o modelo pode aprender a recusar', positionMs: 150_000 })
    expect(ofType(second, 'turn.started')[0]?.mode).toBe('debate')
    expect(t.model.requests[1]?.reasoningEffort).toBe('medium')
    const left = await turn(session.id, { text: 'ok, chega de debate', positionMs: 150_000 })
    expect(ofType(left, 'turn.started')[0]?.mode).toBe('direct')
  })

  it('evaluates the explanation after "acho que entendi"', async () => {
    const session = await studySession()
    t.model.next([{ type: 'text_delta', delta: 'Então me explica com suas palavras?' }, completed()])
    await turn(session.id, { text: 'acho que entendi', positionMs: 150_000 })
    const answer = await turn(session.id, { text: 'autorização decide o que alguém autenticado pode fazer', positionMs: 150_000 })
    expect(ofType(answer, 'turn.started')[0]?.mode).toBe('explain_back')
    const context = t.model.requests[1]?.input.at(-2)?.content ?? ''
    expect(context).toMatch(/correctness; any missing qualifier; any conceptual confusion/)
  })

  it('"eu viajei" looks five minutes back for the last transition', async () => {
    const session = await studySession()
    await turn(session.id, { text: 'eu viajei', positionMs: 330_000 })
    const context = t.model.requests[0]?.input.at(-2)?.content ?? ''
    expect(context).toContain('<transcript_now from="0:30" to="5:40">')
    expect(context).toContain('Authorization decides access') // before the Kerberos transition at 4:00
  })

  it('next step uses quiz weaknesses, gaps and other studied videos (§25)', async () => {
    const other = await studySession('OTHERVIDEO1', 'Trust boundaries 101')
    await inject('POST', '/v1/sessions', { videoId: other.videoId })
    const session = await studySession()
    scriptStructured()
    const quiz = await startQuiz(session)
    for (const question of quiz.questions) {
      await inject('POST', `/v1/quiz-questions/${question.id}/attempts`, { answer: 'autenticação', choiceIndex: 0 })
    }
    await inject('POST', `/v1/quizzes/${quiz.id}/complete`)

    await turn(session.id, { text: 'qual o próximo passo?', positionMs: 200_000 })
    const context = t.model.requests[0]?.input.at(-2)?.content ?? ''
    expect(context).toMatch(/<study_signals[\s\S]*Ponto fraco: Distinguir autenticação de autorização/)
    expect(context).toContain('Quiz answers that missed something')
    expect(context).toContain('Trust boundaries 101')
    expect(t.model.requests[0]?.reasoningEffort).toBe('medium')
  })

  it('ordinary turns do not pay for study signals', async () => {
    const session = await studySession()
    await turn(session.id, { text: 'o que é RBAC?', positionMs: 150_000 })
    expect(t.model.requests[0]?.input.at(-2)?.content).not.toContain('<study_signals')
  })
})

describe('visual explanations in the turn (spec §19)', () => {
  it('streams a validated diagram action and offers the tool only when enabled', async () => {
    const session = await studySession()
    t.model.next([
      { type: 'text_delta', delta: 'O ponto é que a política fica fora do modelo.' },
      {
        type: 'tool_call',
        callId: 'd1',
        name: 'render_diagram',
        arguments: JSON.stringify({
          diagram: {
            kind: 'sequence',
            title: 'Kerberos',
            actors: ['Cliente', 'KDC', 'Serviço'],
            steps: [
              { from: 'Cliente', to: 'KDC', label: 'pede TGT' },
              { from: 'KDC', to: 'Cliente', label: 'TGT' },
              { from: 'Cliente', to: 'Serviço', label: 'ticket de serviço' },
            ],
          },
        }),
      },
      completed(),
    ])
    const events = parseSse((await inject('POST', `/v1/sessions/${session.id}/turns`, { text: 'me mostra visualmente', positionMs: 250_000 })).body)
    expect(ofType(events, 'action')[0]?.action).toMatchObject({ type: 'diagram', diagram: { kind: 'sequence', actors: ['Cliente', 'KDC', 'Serviço'] } })
    expect(t.model.requests[0]?.tools.map((tool) => tool.name)).toContain('render_diagram')

    await t.app.inject({ method: 'PATCH', url: '/v1/settings', headers: clientHeaders, payload: { ai: { visualExplanations: false } } })
    await inject('POST', `/v1/sessions/${session.id}/turns`, { text: 'o que é RBAC?', positionMs: 250_000 })
    expect(t.model.requests[1]?.tools.map((tool) => tool.name)).not.toContain('render_diagram')
  })
})
