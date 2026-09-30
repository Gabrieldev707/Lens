import { HypothesisSchema, ResumeBundleSchema, type StudySession, type TurnEvent } from '@lens/schemas'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { loadAiConfig } from '../src/config/ai'
import { runTurn } from '../src/modules/companion/turn'
import { RELATION_POLICY } from '../src/modules/memory/relation'
import { getSession } from '../src/modules/sessions/repository'
import { getSettings } from '../src/modules/settings/repository'
import type { RawSegment } from '../src/modules/transcripts/segments'
import { getVideo } from '../src/modules/videos/repository'
import { completed, deferred, ofType, parseSse, syntheticLecture } from './fakes'
import { clientHeaders, createTestContext, type TestContext } from './helpers'

let t: TestContext

beforeAll(async () => {
  t = await createTestContext()
})
/** The relation check's verdicts (Etapa 3.3). Tests that expect a change say which relation justifies it. */
const verdict = (relation: 'supports' | 'challenges' | 'related' | 'insufficient', confidence = 0.9) => ({
  subject: 'same',
  coverage: 'all',
  relation,
  rationale: 'O trecho decide isso.',
  confidence,
})

beforeEach(async () => {
  await t.reset()
  t.model.reset()
  // By default the relation check agrees with a proposed support: the tests below that predate
  // Etapa 3.3 are about provenance (ADR-017), which runs first and is unchanged.
  t.model.onRelation(() => verdict('supports'))
  reflections = []
})
afterAll(async () => {
  await t.close()
})

const inject = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: clientHeaders, ...(payload ? { payload } : {}) })

const history: RawSegment[] = Array.from({ length: 40 }, (_, i) => ({
  startMs: i * 4_000,
  endMs: i * 4_000 + 3_800,
  text: `Operation Barbarossa logistics railways supply lines winter front point ${i}.`,
}))

async function studySession(sourceId: string, title: string, segments = syntheticLecture()): Promise<StudySession> {
  t.youtube.add(sourceId, { title, durationMs: 360_000, tracks: [{ track: { languageCode: 'en', kind: 'manual', name: 'en' }, segments }] })
  const video = (await inject('POST', '/v1/videos', { url: `https://youtu.be/${sourceId}` })).json()
  await t.app.lens.ingestion.idle()
  return (await inject('POST', '/v1/sessions', { videoId: video.id })).json() as StudySession
}

interface ReflectionScript {
  hypotheses?: object[]
  open_questions?: object[]
  memories?: object[]
}
let reflections: ReflectionScript[] = []

/** Each turn's reflection pops the next scripted result (thread fields are filled in). */
function scriptReflections(...scripts: ReflectionScript[]) {
  reflections = scripts
  t.model.onStructured((request) => {
    if (request.schemaName !== 'thread_reflection') return {}
    const next = reflections.shift() ?? {}
    return {
      thread_action: 'continue',
      thread_title: 'Segurança de agentes',
      thread_summary: 'Discutindo se a falha é de autorização ou de alinhamento.',
      hypotheses: [],
      open_questions: [],
      memories: [],
      ...next,
    }
  })
}

const turn = async (sessionId: string, text: string, positionMs = 150_000) =>
  parseSse((await inject('POST', `/v1/sessions/${sessionId}/turns`, { text, positionMs })).body)

const CLAIM = 'Agent security is more an authorization architecture problem than an alignment problem.'
/** Segment 37 of the synthetic lecture (2:28), near the default position 2:30. */
const TRANSCRIPT_EVIDENCE = { source: 'video_transcript', ref: '2:28', quote: 'Authorization decides access using roles and permissions' }

const hypotheses = async () => HypothesisSchema.array().parse((await inject('GET', '/v1/hypotheses')).json())
const events = async (id: string) => (await inject('GET', `/v1/hypotheses/${id}/events`)).json() as { kind: string; evidence: { source: string; independent: boolean }[] }[]

describe('hypothesis integrity (ADR-017)', () => {
  const USER_CLAIM = 'Authorization decides what a logged-in user may access, not authentication.'
  const create = { hypotheses: [{ action: 'create', ref: null, statement: USER_CLAIM, confidence: 0.6, note: 'user claim', evidence: [] }] }
  const support = (evidence: object[], confidence: number | null = null) => ({
    hypotheses: [{ action: 'support', ref: 'H1', statement: USER_CLAIM, confidence, note: 'support', evidence }],
  })

  it('keeps the hypothesis open when only the companion agrees', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(
      create,
      support([{ source: 'assistant_statement', ref: null, quote: 'Exatamente, você está certo: é autorização que decide o acesso.' }], 0.95),
      // The user restating the hypothesis is not support either.
      support([{ source: 'user_statement', ref: null, quote: 'authorization decides what a logged-in user may access' }], 0.95),
    )
    await turn(session.id, 'acho que authorization decides what a logged-in user may access, not authentication')
    const agreed = await turn(session.id, 'você concorda comigo?')
    const repeated = await turn(session.id, 'pois é, authorization decides what a logged-in user may access')

    expect(ofType(agreed, 'hypothesis.saved')).toHaveLength(0)
    expect(ofType(repeated, 'hypothesis.saved')).toHaveLength(0)
    // It was in play both times: the refusal is the rule, not a missing target.
    const seen = t.model.structuredRequests.filter((r) => r.schemaName === 'thread_reflection').slice(1)
    for (const request of seen) expect(request.input[0]?.content).toContain(`H1 (open): ${USER_CLAIM}`)
    const [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: 0.6 })
    expect((await events(h?.id ?? '')).map((e) => e.kind)).toEqual(['created'])
  })

  it('supports it on clear, independent evidence from the transcript', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(create, support([TRANSCRIPT_EVIDENCE]))
    await turn(session.id, 'acho que authorization decides what a logged-in user may access, not authentication')
    const supported = await turn(session.id, 'o vídeo confirma isso?')

    expect(ofType(supported, 'hypothesis.saved')).toMatchObject([{ change: 'supported' }])
    // The reflection saw the transcript it may quote from.
    const reflection = t.model.structuredRequests.filter((r) => r.schemaName === 'thread_reflection').at(-1)
    expect(reflection?.input[0]?.content).toMatch(/Transcript around the moment[\s\S]*\[2:28\] Authorization decides access/)
    const [h] = await hypotheses()
    const history = await events(h?.id ?? '')
    expect(history.at(-1)).toMatchObject({ kind: 'supported', evidence: [{ source: 'video_transcript', independent: true }] })
  })

  it('challenges it when the transcript contradicts it', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const wrong = 'Authentication is what decides access with roles and permissions.'
    scriptReflections(
      { hypotheses: [{ action: 'create', ref: null, statement: wrong, confidence: null, note: '', evidence: [] }] },
      { hypotheses: [{ action: 'challenge', ref: 'H1', statement: wrong, confidence: null, note: 'The video says authorization does that.', evidence: [TRANSCRIPT_EVIDENCE] }] },
    )
    t.model.onRelation(() => verdict('challenges'))
    await turn(session.id, 'acho que authentication is what decides access with roles and permissions')
    const challenged = await turn(session.id, 'o vídeo concorda?')
    expect(ofType(challenged, 'hypothesis.saved')).toMatchObject([{ change: 'challenged', hypothesis: { status: 'challenged' } }])
  })

  it('never gains confidence from repetition, by the companion or of the same evidence', async () => {
    const first = await studySession('LECTURE0001', 'Auth lecture')
    const agree = [{ source: 'assistant_statement', ref: null, quote: 'Sim, autorização decide o acesso, como eu disse.' }]
    scriptReflections(create, support(agree, 0.9), support(agree, 0.95), support(agree, 0.99), support([TRANSCRIPT_EVIDENCE], 0.8))
    await turn(first.id, 'acho que authorization decides what a logged-in user may access, not authentication')
    for (const text of ['né?', 'confirma de novo?', 'então tá certo?']) await turn(first.id, text)
    let [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: 0.6 })

    await turn(first.id, 'e o vídeo?')
    ;[h] = await hypotheses()
    expect(h).toMatchObject({ status: 'supported', confidence: 0.8 })

    // Another session, the same transcript line again: already used, so nothing changes.
    await inject('POST', `/v1/sessions/${first.id}/complete`)
    const second = (await inject('POST', '/v1/sessions', { videoId: first.videoId })).json() as StudySession
    scriptReflections(support([TRANSCRIPT_EVIDENCE], 0.99))
    const again = await turn(second.id, 'o vídeo confirma de novo?')
    expect(ofType(again, 'hypothesis.saved')).toHaveLength(0)
    ;[h] = await hypotheses()
    expect(h).toMatchObject({ status: 'supported', confidence: 0.8 })
    expect((await events(h?.id ?? '')).map((e) => e.kind)).toEqual(['created', 'supported'])
  })

  it('does not treat a memory that came from the companion as independent evidence', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const note = 'authorization roles permissions decide access for each user'
    const fromCompanion = await t.app.lens.memory.saveMemory({ userId: session.userId, scope: 'global', scopeId: null, memoryType: 'durable_insight', content: note, importance: 0.8 })
    expect(fromCompanion.origin).toBe('assistant_statement')
    scriptReflections(create, support([{ source: 'video_memory', ref: 'M1', quote: note }], 0.9))
    await turn(session.id, 'acho que authorization decides what a logged-in user may access, not authentication')
    const recalled = await turn(session.id, 'authorization decides what a logged-in user may access? roles permissions decide access for each user?')

    const reflection = t.model.structuredRequests.filter((r) => r.schemaName === 'thread_reflection').at(-1)
    // Retrieved for the answer, but never offered to the reflection as evidence (Etapa 3.1)…
    expect(reflection?.input[0]?.content).not.toContain(note)
    const [answer] = ofType(recalled, 'answer.done')
    expect(answer?.message.metadata.retrieval).toMatchObject({
      evidence: { memories: [], discarded: [{ ref: fromCompanion.id, origin: 'assistant_statement', reason: 'provenance_not_useful' }] },
    })
    // …and the hypothesis was in play, so the refusal is the rule, not a missing target.
    expect(reflection?.input[0]?.content).toContain(`H1 (open): ${USER_CLAIM}`)
    expect(ofType(recalled, 'hypothesis.saved')).toHaveLength(0)
    const [h] = await hypotheses()
    expect(h?.status).toBe('open')

    // The same memory, had it come from the video, would count.
    await inject('DELETE', `/v1/memories/${fromCompanion.id}`)
    await t.app.lens.memory.saveMemory({ userId: session.userId, scope: 'global', scopeId: null, memoryType: 'durable_insight', content: note, importance: 0.8, origin: 'video_transcript' })
    scriptReflections(support([{ source: 'video_memory', ref: 'M1', quote: note }]))
    const fromVideo = await turn(session.id, 'authorization decides what a logged-in user may access: roles permissions decide access for each user, lembra?')
    expect(ofType(fromVideo, 'hypothesis.saved')).toMatchObject([{ change: 'supported' }])
  })

  it('ignores transcript quotes that are not in the transcript', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(create, support([{ source: 'video_transcript', ref: '2:28', quote: 'Authentication alone decides every access decision in modern systems' }]))
    await turn(session.id, 'acho que authorization decides what a logged-in user may access, not authentication')
    const invented = await turn(session.id, 'o vídeo confirma?')
    expect(ofType(invented, 'hypothesis.saved')).toHaveLength(0)
  })

  it('never shows internal labels to the user', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    t.model.onStructured((request) =>
      request.schemaName === 'thread_reflection'
        ? { thread_action: 'continue', thread_title: 'Autorização (H1)', thread_summary: 'A discussão está em torno de H1 e da hipótese H2; Q1 segue aberta.', hypotheses: [], open_questions: [], memories: [] }
        : {},
    )
    const events = await turn(session.id, 'o que é authorization?')
    const [updated] = ofType(events, 'thread.updated')
    expect(updated?.thread.title).toBe('Autorização')
    expect(updated?.thread.summary).toBe('A discussão está em torno de sua hipótese e da hipótese; sua pergunta aberta segue aberta.')
  })

  it('stores and restores the answer without the label or the unfounded quote it streamed', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(create)
    await turn(session.id, 'acho que authorization decides what a logged-in user may access, not authentication')
    t.model.next([
      { type: 'text_delta', delta: 'H' },
      { type: 'text_delta', delta: '1 está correta. O que o professor diz em [0:40] — "authentication alone decides every access" — confirma.' },
      { type: 'text_delta', delta: ' Em [2:28], ele diz que "Authorization decides access using roles and permissions".' },
      completed(),
    ])
    const answered = await turn(session.id, 'então estou certo?')
    // H1 was really shown to the model in this turn: the label is internal, not a coincidence.
    expect(t.model.requests.at(-1)?.input.at(-2)?.content).toContain('[H1] (open')
    expect(ofType(answered, 'answer.delta').map((e) => e.delta).join('')).toContain('H1 está correta')

    const final = 'Sua hipótese está correta. Em [2:28], ele diz que "Authorization decides access using roles and permissions".'
    const [done] = ofType(answered, 'answer.done')
    expect(done?.message.text).toBe(final)
    expect(done?.message.metadata.references).toEqual([{ type: 'video_timestamp', startMs: 148_000 }])
    const restored = (await inject('GET', `/v1/sessions/${session.id}/messages`)).json() as { text: string }[]
    expect(restored.at(-1)?.text).toBe(final)
  })
})

describe('hypotheses (spec §15)', () => {
  it('creates from the user claim, then supports, revises and ignores what it should not', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(
      { hypotheses: [{ action: 'create', ref: null, statement: CLAIM, confidence: 0.7, note: 'user claim' }] },
      {
        hypotheses: [
          { action: 'support', ref: 'H1', statement: CLAIM, confidence: null, note: 'The video shows authorization deciding access.', evidence: [TRANSCRIPT_EVIDENCE] },
          { action: 'retire', ref: 'H9', statement: 'x', confidence: null, note: 'unknown ref', evidence: [] },
        ],
      },
      { hypotheses: [{ action: 'support', ref: 'H1', statement: CLAIM, confidence: null, note: 'again', evidence: [TRANSCRIPT_EVIDENCE] }] },
      {
        hypotheses: [
          {
            action: 'revise',
            ref: 'H1',
            statement: 'Agent security needs authorization architecture and alignment, separately.',
            confidence: 0.8,
            note: 'nuance',
            evidence: [{ source: 'user_statement', ref: null, quote: 'agent security authorization architecture alignment: revendo minha ideia' }],
          },
          { action: 'create', ref: null, statement: CLAIM, confidence: null, note: 'duplicate' },
        ],
      },
    )

    const first = await turn(session.id, 'acho que agent security é mais authorization architecture do que alignment')
    const created = ofType(first, 'hypothesis.saved')
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ change: 'created', hypothesis: { statement: CLAIM, status: 'open', confidence: 0.7 } })

    const second = await turn(session.id, 'agent security: authorization architecture problem or alignment problem, o vídeo confirma?')
    expect(t.model.requests[1]?.input.at(-2)?.content).toMatch(/<hypotheses[\s\S]*\[H1\] \(open from "Auth lecture" at 2:30\) Agent security/)
    expect(ofType(second, 'hypothesis.saved').map((e) => e.change)).toEqual(['supported'])

    const third = await turn(session.id, 'agent security authorization architecture alignment de novo')
    expect(ofType(third, 'hypothesis.saved')).toHaveLength(0) // same verdict, same session: nothing new

    const fourth = await turn(session.id, 'agent security authorization architecture alignment: revendo minha ideia')
    expect(ofType(fourth, 'hypothesis.saved').map((e) => e.change)).toEqual(['revised'])

    const [hypothesis] = (await inject('GET', '/v1/hypotheses')).json()
    expect(HypothesisSchema.parse(hypothesis)).toMatchObject({ status: 'revised', statement: expect.stringContaining('separately') })
    const events = (await inject('GET', `/v1/hypotheses/${hypothesis.id}/events`)).json()
    expect(events.map((e: { kind: string }) => e.kind)).toEqual(['created', 'supported', 'revised'])
    expect(events[2]).toMatchObject({ previousStatement: CLAIM, source: 'reflection' })
  })

  it('lets the user retire a hypothesis, recorded as their own event', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections({ hypotheses: [{ action: 'create', ref: null, statement: CLAIM, confidence: null, note: '' }] })
    await turn(session.id, 'acho que é mais authorization')
    const [h] = (await inject('GET', '/v1/hypotheses')).json()
    const retired = await inject('PATCH', `/v1/hypotheses/${h.id}`, { status: 'retired', note: 'mudei de ideia' })
    expect(retired.json().status).toBe('retired')
    const events = (await inject('GET', `/v1/hypotheses/${h.id}/events`)).json()
    expect(events.at(-1)).toMatchObject({ kind: 'retired', source: 'user', note: 'mudei de ideia' })
  })

  it('shows the latest hypothesis when resuming (spec §28)', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections({ hypotheses: [{ action: 'create', ref: null, statement: CLAIM, confidence: null, note: '' }] })
    await turn(session.id, 'acho que é mais authorization')
    const bundle = ResumeBundleSchema.parse((await inject('GET', '/v1/sessions/resume-candidate')).json().bundle)
    expect(bundle.hypothesis?.statement).toBe(CLAIM)
  })
})

describe('open questions (spec §16)', () => {
  const QUESTION = 'How does Kerberos issue a ticket granting ticket from the KDC?'

  it('opens once, is surfaced by related content in a later session only once, and resolves', async () => {
    const early = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(
      { open_questions: [{ action: 'open', ref: null, question: QUESTION, resolution: null }] },
      { open_questions: [{ action: 'open', ref: null, question: QUESTION, resolution: null }] },
    )
    const opened = await turn(early.id, 'e o kerberos, como emite o ticket?', 60_000)
    expect(ofType(opened, 'question.saved')[0]).toMatchObject({ change: 'opened', question: { question: QUESTION, status: 'open' } })
    await turn(early.id, 'kerberos ticket granting ticket KDC, ficou a dúvida', 60_000)
    expect((await inject('GET', '/v1/open-questions?status=open')).json()).toHaveLength(1) // duplicate skipped

    // Same session: never surfaced (the user just asked it).
    const same = (await inject('GET', `/v1/sessions/${early.id}/open-questions/relevant?positionMs=250000`)).json()
    expect(same.question).toBeNull()

    // A later session on the Kerberos part of a video surfaces it…
    await inject('POST', `/v1/sessions/${early.id}/complete`)
    const later = (await inject('POST', '/v1/sessions', { videoId: early.videoId })).json()
    const relevant = (await inject('GET', `/v1/sessions/${later.id}/open-questions/relevant?positionMs=250000`)).json()
    expect(relevant.question?.question).toBe(QUESTION)
    expect(relevant.similarity).toBeGreaterThan(0.45)
    // …but not on unrelated content, and only once per session.
    expect((await inject('GET', `/v1/sessions/${later.id}/open-questions/relevant?positionMs=30000`)).json().question).toBeNull()
    await inject('POST', `/v1/open-questions/${relevant.question.id}/surfaced`, { sessionId: later.id })
    expect((await inject('GET', `/v1/sessions/${later.id}/open-questions/relevant?positionMs=250000`)).json().question).toBeNull()

    scriptReflections({ open_questions: [{ action: 'resolve', ref: 'Q1', question: QUESTION, resolution: 'O KDC emite o TGT após autenticar.' }] })
    const resolving = await turn(later.id, 'então how does kerberos issue a ticket granting ticket from the KDC?', 250_000)
    expect(ofType(resolving, 'question.saved')[0]).toMatchObject({ change: 'resolved', question: { status: 'resolved' } })
  })
})

describe('a short follow-up keeps the conversation on its subject (pre-dogfood)', () => {
  const create = { hypotheses: [{ action: 'create', ref: null, statement: CLAIM, confidence: null, note: '', evidence: [] }] }
  /** At 5:30 the video is about Kerberos: nothing on screen shares a word with the hypothesis. */
  const KERBEROS = 330_000
  const lastContext = () => t.model.requests.at(-1)?.input.at(-2)?.content ?? ''
  const lastReflection = () => t.model.structuredRequests.filter((r) => r.schemaName === 'thread_reflection').at(-1)?.input[0]?.content ?? ''
  const retrievalOf = (events: Awaited<ReturnType<typeof turn>>) =>
    ofType(events, 'answer.done')[0]?.message.metadata.retrieval as {
      continuity?: { anchorMessageId: string; hypotheses: string[]; pending: boolean; window: string }
      selected: { ref: string; detail?: string }[]
    }

  it.each([['por quê?'], ['como assim?'], ['e isso?'], ['mas nesse caso?']])('"%s" right after a hypothesis: the hypothesis comes first, whatever embeddings find', async (followUp) => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(create)
    const stated = await turn(session.id, 'acho que agent security is more an authorization architecture problem than an alignment problem', KERBEROS)
    const [h] = await hypotheses()
    const anchor = ofType(stated, 'turn.started')[0]?.userMessage.id

    const events = await turn(session.id, followUp, KERBEROS)
    expect(lastContext()).toContain(CLAIM)
    // The reflection sees it too: the follow-up can support or challenge it.
    expect(lastReflection()).toContain(`H1 (open): ${CLAIM}`)
    const retrieval = retrievalOf(events)
    expect(retrieval.continuity).toEqual({ anchorMessageId: anchor, hypotheses: [h?.id], openQuestions: [], pending: false, window: 'current' })
    expect(retrieval.selected.find((item) => item.ref === h?.id)).toMatchObject({ detail: 'conversation continuity' })
  })

  it('without continuity the same follow-up would miss it: nothing on screen is about the hypothesis', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(create)
    await turn(session.id, 'acho que agent security is more an authorization architecture problem than an alignment problem', KERBEROS)
    // Asked with a subject of its own, about what is on screen: the hypothesis is not in play.
    await turn(session.id, 'como o kerberos emite o ticket granting ticket?', KERBEROS)
    expect(lastContext()).not.toContain(CLAIM)
  })

  it('stays on the subject through a chain of follow-ups', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(create)
    await turn(session.id, 'acho que agent security is more an authorization architecture problem than an alignment problem', KERBEROS)
    for (const followUp of ['por quê?', 'como assim?', 'isso muda alguma coisa?']) {
      await turn(session.id, followUp, KERBEROS)
      expect(lastContext()).toContain(CLAIM)
    }
  })

  it('a clear change of subject after a follow-up leaves the old line of thought behind', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(create)
    await turn(session.id, 'acho que agent security is more an authorization architecture problem than an alignment problem', KERBEROS)
    await turn(session.id, 'por quê?', KERBEROS)
    expect(lastContext()).toContain(CLAIM)

    const changed = await turn(session.id, 'agora me explica o que o kerberos faz com o KDC', KERBEROS)
    expect(lastContext()).not.toContain(CLAIM)
    expect(retrievalOf(changed).continuity).toBeUndefined()
    // A follow-up now continues the new subject, not the old one.
    const after = await turn(session.id, 'por quê?', KERBEROS)
    expect(lastContext()).not.toContain(CLAIM)
    expect(retrievalOf(after).continuity).toMatchObject({ anchorMessageId: ofType(changed, 'turn.started')[0]?.userMessage.id, hypotheses: [] })
  })

  it('a follow-up long after the last exchange is about the screen, not the old conversation', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(create)
    await turn(session.id, 'acho que agent security is more an authorization architecture problem than an alignment problem', KERBEROS)
    await t.db.query("UPDATE messages SET created_at = created_at - interval '30 minutes' WHERE session_id = $1", [session.id])
    const late = await turn(session.id, 'por quê?', KERBEROS)
    expect(lastContext()).not.toContain(CLAIM)
    expect(retrievalOf(late).continuity).toBeUndefined()
  })

  it('what the last answer with a subject was shown is what a follow-up is about, even an older hypothesis', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections(create)
    await turn(session.id, 'acho que agent security is more an authorization architecture problem than an alignment problem', 150_000)
    await t.db.query("UPDATE messages SET created_at = created_at - interval '2 hours' WHERE session_id = $1", [session.id])
    await t.db.query("UPDATE hypothesis_events SET created_at = created_at - interval '2 hours'")
    // A question with a subject finds it by meaning…
    await turn(session.id, 'is agent security an authorization architecture problem?', 150_000)
    expect(lastContext()).toContain(CLAIM)
    // …and the follow-up, with nothing of its own, stays on it.
    await turn(session.id, 'como assim?', KERBEROS)
    expect(lastContext()).toContain(CLAIM)
  })
})

describe('a follow-up sent while the previous reflection runs (dogfood RC)', () => {
  const create = { hypotheses: [{ action: 'create', ref: null, statement: CLAIM, confidence: null, note: '', evidence: [] }] }
  const STATED = 'acho que agent security is more an authorization architecture problem than an alignment problem'
  const KERBEROS = 330_000
  type Step = { output: object; title?: string; fail?: boolean; started: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> }
  let steps: Step[] = []
  /** The next reflection: it signals when it starts and answers only when the test releases it. */
  const step = (output: object = {}, options: { title?: string; fail?: boolean; held?: boolean } = {}): Step => {
    const next: Step = { output, title: options.title, fail: options.fail, started: deferred(), release: deferred() }
    if (!options.held) next.release.resolve()
    steps.push(next)
    return next
  }
  beforeEach(() => {
    steps = []
    t.model.onStructured(async (request) => {
      if (request.schemaName !== 'thread_reflection') return {}
      const next = steps.shift()
      if (!next) return {}
      next.started.resolve()
      await next.release.promise
      if (next.fail) throw new Error('reflection failed')
      return { thread_action: 'continue', thread_title: next.title ?? 'Segurança de agentes', thread_summary: 'Resumo.', hypotheses: [], open_questions: [], memories: [], ...next.output }
    })
  })

  /** A turn run directly, so the test sees its answer before its reflection (the route streams both). */
  async function start(session: StudySession, text: string, positionMs = KERBEROS) {
    const video = await getVideo(t.db, session.videoId)
    const current = await getSession(t.db, session.userId, session.id)
    if (!video || !current) throw new Error('fixture missing')
    const events: TurnEvent[] = []
    const answered = deferred()
    const done = runTurn(
      { db: t.db, embeddings: t.embeddings, model: t.model, structured: t.model, memory: t.app.lens.memory, reflections: t.app.lens.reflections, ai: loadAiConfig(t.env), log: t.app.log },
      { userId: session.userId, session: current, video, request: { text, positionMs, inputMode: 'text' }, settings: await getSettings(t.db, session.userId), retryOf: null },
      (event) => {
        events.push(event)
        if (event.type === 'answer.done') answered.resolve()
      },
      new AbortController().signal,
    )
    return { events, answered: answered.promise, done }
  }
  const answerOf = (events: TurnEvent[]) => ofType(events, 'answer.done')[0]?.message
  const continuityOf = (events: TurnEvent[]) =>
    (answerOf(events)?.metadata.retrieval as { continuity?: { anchorMessageId: string; hypotheses: string[]; pending: boolean } }).continuity
  const reflections = () => t.model.structuredRequests.filter((r) => r.schemaName === 'thread_reflection').map((r) => r.input[0]?.content ?? '')
  const created = async () => (await t.db.query("SELECT 1 FROM hypothesis_events WHERE kind = 'created'")).rows.length
  const unreflected = async () => (await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM messages WHERE reflected_at IS NULL')).rows[0]?.n

  it('A. reflection A held: "por quê?" keeps the conversation, and nothing is invented meanwhile', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const reflectA = step(create, { held: true })
    step({}, { title: 'Por que autorização' })
    const a = await start(session, STATED)
    await a.answered
    await reflectA.started.promise

    const b = await start(session, 'por quê?')
    await b.answered
    // B was answered with A's exchange in front of it, knowing A's reflection had not landed yet.
    const request = t.model.requests.at(-1)
    expect(request?.input.some((m) => m.role === 'user' && m.content.includes(STATED))).toBe(true)
    expect(request?.input.some((m) => m.role === 'assistant' && m.content === 'Resposta curta.')).toBe(true)
    expect(continuityOf(b.events)).toMatchObject({ anchorMessageId: answerOf(a.events)?.replyToId, hypotheses: [], pending: true })
    expect(await hypotheses()).toHaveLength(0)
    // B's reflection waits for A's: only A's has been asked for.
    expect(reflections()).toHaveLength(1)

    reflectA.release.resolve()
    await Promise.all([a.done, b.done])
    expect(await hypotheses()).toMatchObject([{ statement: CLAIM }])
    // B's reflection ran after A's landed, with A's hypothesis in play.
    expect(reflections()[1]).toContain(`H1 (open): ${CLAIM}`)
    const threads = (await t.db.query<{ title: string }>('SELECT title FROM threads')).rows
    expect(threads).toEqual([{ title: 'Por que autorização' }])
  })

  it('B. reflection A done before B gathers its context: the persisted hypothesis, once', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    step(create)
    step()
    const a = await start(session, STATED)
    await a.done
    const b = await start(session, 'por quê?')
    await b.done
    const [h] = await hypotheses()
    expect(continuityOf(b.events)).toMatchObject({ hypotheses: [h?.id], pending: false })
    const context = t.model.requests.at(-1)?.input.at(-2)?.content ?? ''
    expect(context.split(CLAIM)).toHaveLength(2)
  })

  it('C. reflection A lands after B gathered its context: B stays coherent, no duplicate', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const reflectA = step(create, { held: true })
    // B's reflection proposes the user's hypothesis again, from the exchanges it reads.
    step(create)
    const a = await start(session, STATED)
    await a.answered
    await reflectA.started.promise
    const b = await start(session, 'como assim?')
    await b.answered
    reflectA.release.resolve()
    await Promise.all([a.done, b.done])
    expect(await hypotheses()).toHaveLength(1)
    expect(await created()).toBe(1)
    expect(ofType(b.events, 'hypothesis.saved')).toHaveLength(0)
    expect(reflections()[1]).toContain(`H1 (open): ${CLAIM}`)
  })

  it('D. reflections land in turn order even when B would answer first: B over A, each exchange once', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const reflectA = step(create, { held: true, title: 'Título de A' })
    step({}, { title: 'Título de B' })
    const a = await start(session, STATED)
    await a.answered
    await reflectA.started.promise
    const b = await start(session, 'e isso?')
    await b.answered
    expect(reflections()).toHaveLength(1)
    reflectA.release.resolve()
    await Promise.all([a.done, b.done])
    // B's reflection started from what A left: A's thread title is what it was shown.
    expect(reflections()[1]).toContain('Título de A')
    const threads = (await t.db.query<{ title: string }>('SELECT title FROM threads')).rows
    expect(threads).toEqual([{ title: 'Título de B' }])
    expect(await unreflected()).toBe(0)
    expect(await created()).toBe(1)
  })

  it('E. reflection A fails: B still continues the conversation, and catches A up', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const reflectA = step({}, { held: true, fail: true })
    step(create)
    const a = await start(session, STATED)
    await a.answered
    await reflectA.started.promise
    const b = await start(session, 'por quê?')
    await b.answered
    expect(continuityOf(b.events)).toMatchObject({ anchorMessageId: answerOf(a.events)?.replyToId, pending: true })
    reflectA.release.resolve()
    await Promise.all([a.done, b.done])
    expect(ofType(a.events, 'thread.stale')).toHaveLength(1)
    // B's reflection read A's exchange too (it was never reflected) and kept the hypothesis.
    expect(reflections()[1]).toContain(STATED)
    expect(await hypotheses()).toMatchObject([{ statement: CLAIM }])
    expect(await unreflected()).toBe(0)
  })

  it('F. a clear change of subject while A is pending: nothing of A leaks into it', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const reflectA = step(create, { held: true })
    step()
    const a = await start(session, STATED)
    await a.answered
    await reflectA.started.promise
    const b = await start(session, 'agora me explica o que o kerberos faz com o KDC')
    await b.answered
    expect(continuityOf(b.events)).toBeUndefined()
    reflectA.release.resolve()
    await Promise.all([a.done, b.done])
    expect(t.model.requests.at(-1)?.input.at(-2)?.content).not.toContain(CLAIM)
    expect(reflections()[1]).not.toContain(`H1 (open): ${CLAIM}`)
    expect(await hypotheses()).toHaveLength(1)
  })

  it('a follow-up after the video moved away uses the moment that was discussed', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    step()
    step()
    const a = await start(session, 'como a authentication verifica a identidade com passwords?', 60_000)
    await a.done
    const b = await start(session, 'por quê?', KERBEROS)
    await b.done
    const context = t.model.requests.at(-1)?.input.at(-2)?.content ?? ''
    expect(context).toContain('Authentication verifies identity')
    expect(answerOf(b.events)?.metadata.retrieval).toMatchObject({ continuity: { window: 'anchor' } })
  })
})

describe('a settled question does not come back as a duplicate (pre-dogfood)', () => {
  const QUESTION = 'How does Kerberos issue a ticket granting ticket from the KDC?'
  // The same doubt in other words: close to QUESTION by meaning (≥ the duplicate threshold).
  const AGAIN = 'How does Kerberos issue the ticket granting ticket from the KDC server?'
  const RESOLUTION = 'O KDC emite o TGT depois de autenticar o usuário.'
  const open = (question: string) => ({ open_questions: [{ action: 'open', ref: null, question, resolution: null }] })
  const questions = async () =>
    ((await inject('GET', '/v1/open-questions')).json() as { id: string; question: string; status: string; resolution: string | null; videoId: string; reopensId: string | null }[])
  /** What the reflection did with each question it wanted to open, from the answer's trace. */
  const decisions = async () => {
    const { rows } = await t.db.query<{ questions: { decision: string; earlierId: string | null; earlierStatus: string | null; earlierVideoId: string | null }[] | null }>(
      "SELECT metadata->'reflection'->'questions' AS questions FROM messages WHERE role = 'assistant' ORDER BY created_at DESC LIMIT 1",
    )
    return rows[0]?.questions ?? []
  }
  /** Opens QUESTION in a session and settles it, as the user would. */
  async function settled(session: StudySession) {
    scriptReflections(open(QUESTION))
    await turn(session.id, 'e o kerberos, como emite o ticket?', 60_000)
    const [question] = await questions()
    await inject('PATCH', `/v1/open-questions/${question?.id}`, { status: 'resolved', resolution: RESOLUTION })
    return question?.id ?? ''
  }

  it('asked again in other words: the same question, not a new one; the settled one keeps its resolution', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const id = await settled(session)
    scriptReflections(open(AGAIN))
    const again = await turn(session.id, 'e aquela parte do kerberos com o KDC?', 60_000)

    expect(ofType(again, 'question.saved')).toHaveLength(0)
    expect(await questions()).toMatchObject([{ id, status: 'resolved', resolution: RESOLUTION, reopensId: null }])
    expect(await decisions()).toMatchObject([{ decision: 'duplicate', earlierId: id, earlierStatus: 'resolved' }])
  })

  it('brought back on purpose: reopened as a question of its own that points at the settled one', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const id = await settled(session)
    scriptReflections(open(AGAIN), open(AGAIN))
    const reopening = await turn(session.id, 'Ainda não entendi como o kerberos emite o ticket com o KDC', 60_000)

    const [saved] = ofType(reopening, 'question.saved')
    expect(saved).toMatchObject({ change: 'reopened', question: { question: AGAIN, status: 'open', reopensId: id } })
    expect(await decisions()).toMatchObject([{ decision: 'reopened', earlierId: id, earlierStatus: 'resolved' }])
    // Nothing erased: the settled question and its resolution are still there.
    const all = await questions()
    expect(all).toHaveLength(2)
    expect(all.find((q) => q.id === id)).toMatchObject({ status: 'resolved', resolution: RESOLUTION })

    // Once reopened, the doubt is open: saying it once more is a duplicate of that one, not a third.
    await turn(session.id, 'ainda não entendi como o KDC emite o ticket', 60_000)
    expect(await questions()).toHaveLength(2)
    expect(await decisions()).toMatchObject([{ decision: 'duplicate', earlierId: saved?.question.id, earlierStatus: 'open' }])
  })

  it('across videos: settled in one video, asked again in another is the same question, unless brought back', async () => {
    const first = await studySession('LECTURE0001', 'Auth lecture')
    const id = await settled(first)
    const second = await studySession('LECTURE0002', 'Kerberos deep dive')
    scriptReflections(open(AGAIN), open(AGAIN))

    const again = await turn(second.id, 'e o KDC nesse vídeo?', 60_000)
    expect(ofType(again, 'question.saved')).toHaveLength(0)
    expect(await decisions()).toMatchObject([{ decision: 'duplicate', earlierId: id, earlierStatus: 'resolved', earlierVideoId: first.videoId }])

    const reopening = await turn(second.id, 'continuo com essa dúvida: como o kerberos emite o ticket?', 60_000)
    expect(ofType(reopening, 'question.saved')[0]).toMatchObject({ change: 'reopened', question: { videoId: second.videoId, reopensId: id } })
    expect((await questions()).find((q) => q.id === id)).toMatchObject({ status: 'resolved', videoId: first.videoId })
  })

  it('a different question is new, and says so in the trace', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    await settled(session)
    scriptReflections(open('Why do RBAC roles group permissions instead of users?'))
    const opened = await turn(session.id, 'por que roles agrupam permissões?', 150_000)
    expect(ofType(opened, 'question.saved')).toMatchObject([{ change: 'opened', question: { reopensId: null } }])
    expect(await decisions()).toMatchObject([{ decision: 'new', earlierId: null }])
  })
})

describe('selective memory (spec §40)', () => {
  it('keeps explicit and meaningful candidates, drops weak ones, merges duplicates', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const preference = { kind: 'explanation_preference', scope: 'global', content: 'Prefere exemplos concretos de cibersegurança.', importance: 0.7 }
    scriptReflections(
      {
        memories: [
          { kind: 'user_request', scope: 'video', content: 'Lembrar: a política deve ficar fora do modelo.', importance: 0.2 },
          { kind: 'durable_insight', scope: 'video', content: 'Uma ideia fraca qualquer sobre o vídeo.', importance: 0.3 },
        ],
      },
      { memories: [preference] },
      { memories: [{ ...preference, importance: 0.8 }] },
    )
    const first = await turn(session.id, 'lembra disso: a política fica fora do modelo')
    expect(ofType(first, 'memory.saved').map((e) => e.memory.memoryType)).toEqual(['user_request'])
    expect(ofType(first, 'memory.saved')[0]?.memory.importance).toBeCloseTo(0.9)

    await turn(session.id, 'prefiro exemplos de cyber')
    const again = await turn(session.id, 'de novo: prefiro exemplos de cyber')
    expect(ofType(again, 'memory.saved')[0]).toMatchObject({ merged: true, memory: { importance: 0.8 } })

    const { rows } = await t.db.query<{ scope: string; scope_id: string | null; memory_type: string }>(
      'SELECT scope, scope_id, memory_type FROM memories ORDER BY created_at',
    )
    expect(rows).toEqual([
      { scope: 'video', scope_id: session.videoId, memory_type: 'user_request' },
      { scope: 'global', scope_id: null, memory_type: 'explanation_preference' },
    ])

    const listed = (await inject('GET', `/v1/memories?videoId=${session.videoId}`)).json()
    expect(listed).toHaveLength(2)
    expect((await inject('DELETE', `/v1/memories/${listed[0].id}`)).statusCode).toBe(204)
    expect((await inject('GET', `/v1/memories?videoId=${session.videoId}`)).json()).toHaveLength(1)
  })

  it('reads and writes nothing when memory is turned off', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    await inject('PATCH', '/v1/settings', { ai: { memoryEnabled: false } })
    scriptReflections({
      hypotheses: [{ action: 'create', ref: null, statement: CLAIM, confidence: null, note: '' }],
      memories: [{ kind: 'user_request', scope: 'global', content: 'Lembrar isso sempre, por favor.', importance: 0.9 }],
    })
    const events = await turn(session.id, 'acho que é mais authorization; lembra disso')
    expect(ofType(events, 'thread.updated')).toHaveLength(1)
    expect(ofType(events, 'hypothesis.saved')).toHaveLength(0)
    expect(ofType(events, 'memory.saved')).toHaveLength(0)
    await inject('PATCH', '/v1/settings', { ai: { memoryEnabled: true } })
  })
})

describe('cross-video recall (spec §42)', () => {
  async function studiedKerberosBefore() {
    const kerberos = await studySession('KERBEROS001', 'Kerberos explained')
    await t.app.lens.memory.saveMemory({
      userId: kerberos.userId,
      scope: 'video',
      scopeId: kerberos.videoId,
      memoryType: 'insight',
      content: 'Kerberos: the ticket granting ticket avoids sending the password to every service.',
      sourceVideoId: kerberos.videoId,
      sourceTimestampMs: 250_000,
      importance: 0.8,
    })
    const history = await studySession('HISTORY0001', 'Barbarossa', history_segments())
    return { kerberos, history }
  }
  const history_segments = () => history

  it('recalls another video on "lembra daquela aula…" and offers to reopen it at the moment', async () => {
    const { kerberos, history: session } = await studiedKerberosBefore()
    t.model.next([
      { type: 'text_delta', delta: 'Lembro: na aula de Kerberos você salvou que o TGT evita mandar a senha.' },
      { type: 'tool_call', callId: 'r1', name: 'offer_reopen', arguments: JSON.stringify({ source: 'S1', reason: 'onde o TGT é explicado' }) },
      completed(),
    ])
    const events = await turn(session.id, 'tu lembra daquela aula de kerberos sobre o ticket granting ticket e a password?', 60_000)
    const request = t.model.requests[0]
    expect(request?.input.at(-2)?.content).toMatch(/<prior_study[\s\S]*\[S1\] \(insight, video "Kerberos explained" at 4:10, from the companion's explanation, \d{4}-\d\d-\d\d, similarity 0\.\d\d\)/)
    expect(request?.tools.map((tool) => tool.name)).toContain('offer_reopen')
    expect(ofType(events, 'action')[0]?.action).toMatchObject({
      type: 'open_video',
      videoId: kerberos.videoId,
      sourceId: 'KERBEROS001',
      title: 'Kerberos explained',
      ms: 250_000,
    })
  })

  it('says it found nothing instead of inventing (§65)', async () => {
    const session = await studySession('HISTORY0001', 'Barbarossa', history)
    await turn(session.id, 'lembra daquela aula sobre criptografia quântica pós-quântica lattice?', 60_000)
    expect(t.model.requests[0]?.input.at(-2)?.content).toContain('<prior_study>(nothing matching was found in LENS memories)</prior_study>')
    expect(t.model.requests[0]?.tools.map((tool) => tool.name)).not.toContain('offer_reopen')
  })

  it('does not volunteer weak connections in ordinary turns', async () => {
    const { history: session } = await studiedKerberosBefore()
    await turn(session.id, 'por que a logística das ferrovias pesou tanto em Barbarossa?', 60_000)
    expect(t.model.requests[0]?.input.at(-2)?.content).not.toContain('<prior_study')
  })

  it('recalls earlier lines of thought (threads) from other videos', async () => {
    const auth = await studySession('LECTURE0001', 'Auth lecture')
    scriptReflections({})
    t.model.onStructured((request) =>
      request.schemaName === 'thread_reflection'
        ? {
            thread_action: 'continue',
            thread_title: 'Trust boundary e policy enforcement',
            thread_summary: 'Discutindo trust boundary: policy enforcement deve ficar fora do modelo.',
            hypotheses: [],
            open_questions: [],
            memories: [],
          }
        : {},
    )
    await turn(auth.id, 'onde fica a trust boundary?')
    const other = await studySession('HISTORY0001', 'Barbarossa', history)
    await turn(other.id, 'lembra da conversa sobre trust boundary e policy enforcement fora do modelo?', 60_000)
    expect(t.model.requests.at(-1)?.input.at(-2)?.content).toMatch(/\[S1\] \(earlier conversation, video "Auth lecture" at 2:30, [\s\S]*Trust boundary e policy enforcement/)
  })
})

describe('retrieval and hypothesis integrity (Etapa 3.1, ADR-017)', () => {
  const HYPOTHESIS = 'Authentication verifies identity with passwords before any session exists.'
  // 5:30 is in the Kerberos part: the authentication part (0:00–1:56) is outside the window,
  // so it can only reach the reflection through semantic retrieval.
  const AT = 330_000
  const ASK = 'authentication verifies identity with passwords and login factors before any session exists, o vídeo sustenta minha hipótese?'
  type Evidence = { source: string; ref: string | null; quote: string }

  /** Reflections: the first creates the hypothesis, later ones build evidence from what they were shown. */
  function reflect(build: (content: string) => Evidence[], confidence: number | null = null) {
    let calls = 0
    t.model.onStructured((request) => {
      if (request.schemaName !== 'thread_reflection') return {}
      calls++
      const content = String(request.input[0]?.content ?? '')
      const hypotheses =
        calls === 1
          ? [{ action: 'create', ref: null, statement: HYPOTHESIS, confidence: null, note: 'user claim', evidence: [] }]
          : [{ action: 'support', ref: 'H1', statement: HYPOTHESIS, confidence, note: 'support', evidence: build(content) }]
      return { thread_action: 'continue', thread_title: 'Autenticação', thread_summary: 'Hipótese sobre autenticação.', hypotheses, open_questions: [], memories: [] }
    })
  }
  /** The first line of the retrieved passages the reflection was shown: "[0:40] Authentication …". */
  const firstRetrievedLine = (content: string) => {
    const section = content.slice(content.indexOf('Other parts of this video'))
    const match = /\n\[(\d{1,2}:\d{2})\] (.+?)(?: point \d+\.)?\n/.exec(section)
    if (!match?.[1] || !match[2]) throw new Error('no retrieved line in the reflection input')
    return { ref: match[1], text: match[2] }
  }
  const lastReflection = () => String(t.model.structuredRequests.filter((r) => r.schemaName === 'thread_reflection').at(-1)?.input[0]?.content ?? '')
  const CLAIM = 'acho que authentication verifies identity with passwords before any session exists'

  it('B: a part of the video found by meaning can support the hypothesis, verified by the server', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    reflect((content) => {
      const line = firstRetrievedLine(content)
      return [{ source: 'video_transcript', ref: line.ref, quote: line.text }]
    })
    await turn(session.id, CLAIM, AT)
    const supported = await turn(session.id, ASK, AT)

    const content = lastReflection()
    expect(content).toMatch(/R1 \[\d+:\d{2}–\d+:\d{2}\] \(this video, similarity 0\.\d\d\):\n\[\d+:\d{2}\] Authentication verifies identity/)
    // The window around 5:30 has no authentication line: the evidence came from retrieval.
    expect(content.slice(content.indexOf('Transcript around the moment'), content.indexOf('Other parts'))).not.toContain('Authentication')
    expect(ofType(supported, 'hypothesis.saved')).toMatchObject([{ change: 'supported' }])
    const [h] = await hypotheses()
    expect((await events(h?.id ?? '')).at(-1)).toMatchObject({ kind: 'supported', evidence: [{ source: 'video_transcript', independent: true }] })
    const [answer] = ofType(supported, 'answer.done')
    expect(answer?.message.metadata.retrieval).toMatchObject({ query: 'question', evidence: { passages: expect.arrayContaining([expect.objectContaining({ startMs: 0 })]) } })
  })

  it('C: a retrieved part whose text does not say what is claimed changes nothing', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    reflect(
      (content) => [{ source: 'video_transcript', ref: firstRetrievedLine(content).ref, quote: 'Authentication becomes optional once a Kerberos ticket exists for the session' }],
      0.9,
    )
    await turn(session.id, CLAIM, AT)
    const claimed = await turn(session.id, ASK, AT)
    expect(ofType(claimed, 'hypothesis.saved')).toHaveLength(0)
    const [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: null })
  })

  it('A: a very similar memory from the companion is context for the answer, never evidence', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const memory = await t.app.lens.memory.saveMemory({
      userId: session.userId,
      scope: 'video',
      scopeId: session.videoId,
      memoryType: 'durable_insight',
      content: 'authentication verifies identity with passwords and login factors before any session exists',
      importance: 0.9,
    })
    reflect(() => [{ source: 'video_memory', ref: 'M1', quote: memory.content }], 0.95)
    await turn(session.id, CLAIM, AT)
    const answered = await turn(session.id, ASK, AT)

    // Highly similar, so the companion gets it as context…
    expect(t.model.requests.at(-1)?.input.at(-2)?.content).toContain(memory.content)
    // …but the reflection never sees it, and citing it proves nothing.
    expect(lastReflection()).toContain('Memories in play:\n(none)')
    expect(ofType(answered, 'hypothesis.saved')).toHaveLength(0)
    const [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: null })
  })

  it('D: the same companion memory repeated across sessions adds no confidence', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const content = 'authentication verifies identity with passwords before any session exists, as explained'
    for (const sourceSessionId of [session.id, null]) {
      await t.app.lens.memory.saveMemory({ userId: session.userId, scope: 'video', scopeId: session.videoId, memoryType: 'insight', content, importance: 0.8, sourceSessionId })
    }
    reflect(
      () => [
        { source: 'video_memory', ref: 'M1', quote: content },
        { source: 'video_memory', ref: 'M2', quote: content },
        { source: 'assistant_statement', ref: null, quote: content },
      ],
      0.95,
    )
    await turn(session.id, CLAIM, AT)
    for (let i = 0; i < 2; i++) expect(ofType(await turn(session.id, ASK, AT), 'hypothesis.saved')).toHaveLength(0)
    const [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: null })
    expect((await events(h?.id ?? '')).map((e) => e.kind)).toEqual(['created'])
  })

  it('E: a line from another video cannot pass as evidence from this one', async () => {
    await studySession('HISTORY0001', 'Barbarossa', history)
    const session = await studySession('LECTURE0001', 'Auth lecture')
    // A real line of the other video, cited with its real timestamp.
    reflect(() => [{ source: 'video_transcript', ref: '0:40', quote: 'Operation Barbarossa logistics railways supply lines winter front point 10' }])
    await turn(session.id, CLAIM, AT)
    const cited = await turn(session.id, ASK, AT)
    expect(ofType(cited, 'hypothesis.saved')).toHaveLength(0)
    // Retrieved passages are labeled with the video they come from.
    expect(lastReflection()).toContain('(this video, similarity')
  })
})

describe('cross-video memory (Etapa 3.2, ADR-017, ADR-020)', () => {
  // Video A, studied earlier: the first half says why the loss is averaged over batches, the
  // second half explains the causal mask.
  const lossLecture = (): RawSegment[] =>
    Array.from({ length: 60 }, (_, i) => ({
      startMs: i * 4_000,
      endMs: i * 4_000 + 3_800,
      text:
        i < 30
          ? `Averaging the loss over many batches makes the evaluation estimate much less noisy point ${i}.`
          : `The causal mask stops tokens from seeing future tokens in attention point ${i}.`,
    }))
  /** Video B's part far from everything video A's parts cover (5:30 in the auth lecture). */
  const AT = 330_000
  const CLAIM_B = 'acho que averaging the loss over many batches makes the evaluation estimate less noisy'
  const HYPOTHESIS_B = 'Averaging the loss over many batches makes the evaluation estimate less noisy.'
  const ASK_B = 'averaging the loss over many batches makes the evaluation estimate less noisy, isso vale?'
  type Evidence = { source: string; ref: string | null; quote: string }

  /** Studies video A up to its end (a turn there moves the position), then opens video B. */
  async function studiedAThenB(segmentsB: RawSegment[] = syntheticLecture(), sourceB = 'LECTURE0001', titleB = 'Auth lecture') {
    const a = await studySession('LOSSLECT001', 'Loss lecture', lossLecture())
    await turn(a.id, 'o que ele está explicando agora?', 236_000)
    const b = await studySession(sourceB, titleB, segmentsB)
    return { a, b }
  }

  /** Reflections in video B: the first creates the hypothesis, later ones act with evidence built from what they saw. */
  function reflectInB(build: (content: string) => Evidence[], action: 'support' | 'challenge' = 'support', confidence: number | null = null) {
    let calls = 0
    t.model.onStructured((request) => {
      if (request.schemaName !== 'thread_reflection') return {}
      calls++
      const content = String(request.input[0]?.content ?? '')
      const hypotheses =
        calls === 1
          ? [{ action: 'create', ref: null, statement: HYPOTHESIS_B, confidence: null, note: 'user claim', evidence: [] }]
          : [{ action, ref: 'H1', statement: HYPOTHESIS_B, confidence, note: action, evidence: build(content) }]
      return { thread_action: 'continue', thread_title: 'Ruído da loss', thread_summary: 'Hipótese sobre a média da loss.', hypotheses, open_questions: [], memories: [] }
    })
  }
  /** The first line of the first part of another video the reflection was shown: "X1 … [0:40] Averaging …". */
  const firstOtherLine = (content: string) => {
    const section = content.slice(content.indexOf('Parts of OTHER videos'))
    const match = /\nX1 "Loss lecture" \[[^\]]+\] \(another video, similarity 0\.\d\d\):\n\[(\d{1,2}:\d{2})\] (.+?) point \d+\.\n/.exec(section)
    if (!match?.[1] || !match[2]) throw new Error('no part of another video in the reflection input')
    return { ref: `X1 ${match[1]}`, text: match[2] }
  }
  const lastReflection = () => String(t.model.structuredRequests.filter((r) => r.schemaName === 'thread_reflection').at(-1)?.input[0]?.content ?? '')
  const lastContext = () => String(t.model.requests.at(-1)?.input.at(-2)?.content ?? '')

  it('B: a part of video A can support a hypothesis raised in video B; the evidence keeps pointing at video A', async () => {
    const { a, b } = await studiedAThenB()
    reflectInB((content) => {
      const line = firstOtherLine(content)
      return [{ source: 'video_transcript', ref: line.ref, quote: line.text }]
    })
    await turn(b.id, CLAIM_B, AT)
    // The answer names the connection and cites a time of video A.
    t.model.next((request) => {
      const start = /\[S1\] \(part you watched, video "Loss lecture" (\d{1,2}:\d{2})–/.exec(String(request.input.at(-2)?.content ?? ''))?.[1] ?? '0:00'
      return [{ type: 'text_delta', delta: `Isso se conecta ao que você viu em outro vídeo, em [${start}].` }, completed()]
    })
    const supported = await turn(b.id, ASK_B, AT)

    expect(lastContext()).toMatch(/<prior_study[^>]*similarity is not evidence[^>]*>\n- \[S1\] \(part you watched, video "Loss lecture" \d:\d\d–\d:\d\d, \d{4}-\d\d-\d\d, similarity 0\.\d\d\) Averaging the loss/)
    expect(lastReflection()).toContain('Parts of OTHER videos the user studied earlier')
    expect(ofType(supported, 'hypothesis.saved')).toMatchObject([{ change: 'supported' }])
    const [h] = await hypotheses()
    expect((await events(h?.id ?? '')).at(-1)).toMatchObject({
      kind: 'supported',
      evidence: [{ source: 'video_transcript', independent: true, videoId: a.videoId }],
    })

    const [answer] = ofType(supported, 'answer.done')
    const metadata = answer?.message.metadata
    // The time of video A is no longer a link into video B, and the connection is shown.
    expect(answer?.message.text).toMatch(/^Isso se conecta ao que você viu em outro vídeo, em \d:\d\d em “Loss lecture”\.$/)
    expect(metadata?.references).toEqual([])
    expect(metadata?.connections).toMatchObject([{ kind: 'passage', videoId: a.videoId, sourceId: 'LOSSLECT001', title: 'Loss lecture', used: true }])
    expect(metadata?.retrieval).toMatchObject({
      selected: expect.arrayContaining([expect.objectContaining({ kind: 'transcript', scope: 'cross_video', videoId: a.videoId })]),
      evidence: { otherVideos: [expect.objectContaining({ videoId: a.videoId })] },
    })
    const { rows } = await t.db.query<{ name: string }>(`SELECT name FROM telemetry_events WHERE name LIKE 'retrieval.%video'`)
    expect(new Set(rows.map((r) => r.name))).toEqual(new Set(['retrieval.current_video', 'retrieval.cross_video']))
  })

  it('B: a quote that part of video A does not contain changes nothing', async () => {
    const { b } = await studiedAThenB()
    reflectInB((content) => [{ source: 'video_transcript', ref: firstOtherLine(content).ref, quote: 'Averaging the loss over many batches removes every bias from the model' }], 'support', 0.9)
    await turn(b.id, CLAIM_B, AT)
    expect(ofType(await turn(b.id, ASK_B, AT), 'hypothesis.saved')).toHaveLength(0)
    const [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: null })
  })

  it('A: what the companion said in video A is context in video B, never evidence', async () => {
    const history0 = await studySession('HISTORY0001', 'Barbarossa', history)
    const said = 'averaging the loss over many batches makes the evaluation estimate less noisy, as the companion explained'
    await t.app.lens.memory.saveMemory({
      userId: history0.userId,
      scope: 'video',
      scopeId: history0.videoId,
      memoryType: 'insight',
      content: said,
      importance: 0.8,
      sourceVideoId: history0.videoId,
      sourceSessionId: history0.id,
      sourceTimestampMs: 60_000,
    })
    const b = await studySession('LECTURE0001', 'Auth lecture')
    reflectInB(() => [
      { source: 'video_memory', ref: 'M1', quote: said },
      { source: 'assistant_statement', ref: null, quote: said },
    ], 'support', 0.95)
    await turn(b.id, CLAIM_B, AT)
    const answered = await turn(b.id, ASK_B, AT)

    expect(lastContext()).toContain(`(insight, video "Barbarossa" at 1:00, from the companion's explanation,`)
    expect(lastReflection()).toContain('Memories in play:\n(none)')
    expect(ofType(answered, 'hypothesis.saved')).toHaveLength(0)
    const [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: null })
  })

  it('C: two videos that disagree stay two sources, each with its own video', async () => {
    const { a, b } = await studiedAThenB()
    reflectInB((content) => {
      const line = firstOtherLine(content)
      return [{ source: 'video_transcript', ref: line.ref, quote: line.text }]
    })
    await turn(b.id, CLAIM_B, AT)
    await turn(b.id, ASK_B, AT)
    // Video C says otherwise, in similar words.
    const contrary = Array.from({ length: 60 }, (_, i) => ({
      startMs: i * 4_000,
      endMs: i * 4_000 + 3_800,
      text: `Averaging the loss over many overlapping batches does not make the estimate less noisy at all point ${i}.`,
    }))
    const c = await studySession('CONTRARY001', 'Contrary lecture', contrary)
    t.model.onRelation(() => verdict('challenges'))
    t.model.onStructured((request) =>
      request.schemaName === 'thread_reflection'
        ? {
            thread_action: 'continue',
            thread_title: 'Ruído da loss',
            thread_summary: 'Outro vídeo discorda.',
            hypotheses: [
              {
                action: 'challenge',
                ref: 'H1',
                statement: HYPOTHESIS_B,
                confidence: null,
                note: 'o vídeo C discorda',
                evidence: [{ source: 'video_transcript', ref: '1:00', quote: 'Averaging the loss over many overlapping batches does not make the estimate less noisy at all' }],
              },
            ],
            open_questions: [],
            memories: [],
          }
        : {},
    )
    const challenged = await turn(c.id, 'averaging the loss over many batches makes the estimate less noisy?', 60_000)
    expect(ofType(challenged, 'hypothesis.saved')).toMatchObject([{ change: 'challenged' }])
    const [h] = await hypotheses()
    const trail = await events(h?.id ?? '')
    expect(trail.map((e) => [e.kind, e.evidence.map((ev) => (ev as { videoId?: string }).videoId)])).toEqual([
      ['created', []],
      ['supported', [a.videoId]],
      ['challenged', [c.videoId]],
    ])
    expect(b.videoId).not.toBe(c.videoId)
  })

  it('D: an open hypothesis of video A stays open when it comes up in video B', async () => {
    const a = await studySession('LOSSLECT001', 'Loss lecture', lossLecture())
    const conjecture = 'The causal mask exists only to save memory in attention.'
    scriptReflections({ hypotheses: [{ action: 'create', ref: null, statement: conjecture, confidence: null, note: 'user claim', evidence: [] }] })
    await turn(a.id, 'acho que the causal mask exists only to save memory in attention', 200_000)
    const b = await studySession('LECTURE0001', 'Auth lecture')
    // The companion agrees; the reflection only has its words.
    t.model.next([{ type: 'text_delta', delta: 'Sim, é isso mesmo.' }, completed()])
    scriptReflections({ hypotheses: [{ action: 'support', ref: 'H1', statement: conjecture, confidence: 0.9, note: 'o companion concorda', evidence: [{ source: 'assistant_statement', ref: null, quote: 'Sim, é isso mesmo.' }] }] })
    const asked = await turn(b.id, 'the causal mask exists only to save memory in attention, certo?', AT)

    expect(lastContext()).toMatch(/\[H1\] \(open from another video, "Loss lecture" at 3:20 in that video\) The causal mask exists only to save memory/)
    expect(ofType(asked, 'hypothesis.saved')).toHaveLength(0)
    const [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: null, videoId: a.videoId })
    expect((await events(h?.id ?? '')).map((e) => e.kind)).toEqual(['created'])
  })

  it('E: the same memory recalled in several sessions adds no confidence', async () => {
    const a = await studySession('HISTORY0001', 'Barbarossa', history)
    const said = 'averaging the loss over many batches makes the evaluation estimate less noisy, as explained before'
    const saved = await t.app.lens.memory.saveMemory({ userId: a.userId, scope: 'video', scopeId: a.videoId, memoryType: 'insight', content: said, importance: 0.8, sourceVideoId: a.videoId })
    let b = await studySession('LECTURE0001', 'Auth lecture')
    reflectInB(() => [{ source: 'video_memory', ref: 'M1', quote: said }, { source: 'assistant_statement', ref: null, quote: said }], 'support', 0.95)
    await turn(b.id, CLAIM_B, AT)
    for (let i = 0; i < 2; i++) {
      expect(ofType(await turn(b.id, ASK_B, AT), 'hypothesis.saved')).toHaveLength(0)
      expect(lastContext()).toContain(said)
      await inject('POST', `/v1/sessions/${b.id}/complete`)
      b = (await inject('POST', '/v1/sessions', { videoId: b.videoId })).json() as StudySession
    }
    const [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: null })
    expect((await events(h?.id ?? '')).map((e) => e.kind)).toEqual(['created'])
    const memories = (await inject('GET', `/v1/memories?videoId=${a.videoId}`)).json() as { id: string; importance: number }[]
    expect(memories.find((m) => m.id === saved.id)?.importance).toBeCloseTo(0.8)
  })

  it('F: a close but irrelevant memory of another video is dropped by the selection, with its reason', async () => {
    const a = await studySession('HISTORY0001', 'Barbarossa', history)
    await t.app.lens.memory.saveMemory({
      userId: a.userId,
      scope: 'video',
      scopeId: a.videoId,
      memoryType: 'insight',
      content: 'authorization roles in the attention mask decide which future tokens each head can access',
      importance: 0.8,
      sourceVideoId: a.videoId,
    })
    const b = await studySession('LECTURE0001', 'Auth lecture')
    const asked = await turn(b.id, 'authorization decides access using roles and permissions for each user?', 60_000)
    expect(lastContext()).not.toContain('<prior_study')
    const [answer] = ofType(asked, 'answer.done')
    const retrieval = answer?.message.metadata.retrieval as { discarded: { kind: string; scope?: string; reason?: string }[] }
    expect(retrieval.discarded).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'memory', scope: 'cross_video', reason: 'low_score' })]))
    expect(answer?.message.metadata.connections).toBeUndefined()
  })

  it('continuity: an open question of video A answered in video B is resolved there', async () => {
    const a = await studySession('LOSSLECT001', 'Loss lecture', lossLecture())
    const question = 'Why does averaging the loss over many batches reduce the noise?'
    scriptReflections({ open_questions: [{ action: 'open', ref: null, question, resolution: null }] })
    await turn(a.id, 'anota essa dúvida: why does averaging the loss over many batches reduce the noise?', 60_000)
    const answering = Array.from({ length: 60 }, (_, i) => ({
      startMs: i * 4_000,
      endMs: i * 4_000 + 3_800,
      text: `Each batch loss is lucky or unlucky, and averaging many batches cancels that luck point ${i}.`,
    }))
    const b = await studySession('ANSWERS0001', 'Batches lecture', answering)
    scriptReflections({ open_questions: [{ action: 'resolve', ref: 'Q1', question, resolution: 'A média de muitos batches cancela a sorte de cada um.' }] })
    await turn(b.id, 'why does averaging the loss over many batches reduce the noise?', 60_000)

    expect(lastContext()).toMatch(/\[Q1\] \(from another video, "Loss lecture"\) Why does averaging the loss/)
    const questions = (await inject('GET', '/v1/open-questions')).json() as { question: string; status: string; videoId: string }[]
    expect(questions).toMatchObject([{ question, status: 'resolved', videoId: a.videoId }])
  })
})

describe('evidence relation (Etapa 3.3, ADR-021)', () => {
  const HYPOTHESIS = 'Authorization decides what a logged-in user may access, not authentication.'
  const create = { hypotheses: [{ action: 'create', ref: null, statement: HYPOTHESIS, confidence: null, note: 'user claim', evidence: [] }] }
  const propose = (action: 'support' | 'challenge', evidence: object[]) => ({
    hypotheses: [{ action, ref: 'H1', statement: HYPOTHESIS, confidence: 0.9, note: action, evidence }],
  })
  const relationRequests = () => t.model.structuredRequests.filter((r) => r.schemaName === 'evidence_relation')
  const checks = async () =>
    (await t.db.query<{ relation: string; justified: boolean; evidence_text: string; video_id: string | null }>('SELECT * FROM hypothesis_evidence_checks ORDER BY created_at')).rows

  async function claimed() {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    await turn(session.id, 'acho que authorization decides what a logged-in user may access, not authentication')
    return session
  }

  it('A: verified evidence that supports changes the hypothesis, and the relation is recorded with it', async () => {
    scriptReflections(create, propose('support', [TRANSCRIPT_EVIDENCE]))
    const session = await claimed()
    const supported = await turn(session.id, 'o vídeo confirma?')
    expect(ofType(supported, 'hypothesis.saved')).toMatchObject([{ change: 'supported' }])
    const [h] = await hypotheses()
    expect((await events(h?.id ?? '')).at(-1)).toMatchObject({
      kind: 'supported',
      evidence: [{ source: 'video_transcript', independent: true, relation: 'supports', relationRationale: 'O trecho decide isso.' }],
    })

    // The check saw only the hypothesis and the video's own words: not the conversation, not the answer.
    const [request] = relationRequests()
    const content = String(request?.input[0]?.content ?? '')
    expect(content).toContain(`HYPOTHESIS (status: open):\n${HYPOTHESIS}`)
    // Exactly the line the quote came from, as the video says it.
    expect(content).toContain(
      'EVIDENCE (video transcript, video "Auth lecture", at 2:28; its source was verified):\n"""\n[2:28] Authorization decides access using roles and permissions, which is what RBAC models for each user point 37.\n"""',
    )
    expect(content).not.toContain('Resposta curta')
    expect(content).not.toContain('o vídeo confirma')
    expect(request?.input).toHaveLength(1)

    // The turn's trace carries the verdict.
    const [answer] = ofType(supported, 'answer.done')
    const messages = (await inject('GET', `/v1/sessions/${session.id}/messages`)).json() as { id: string; metadata: { reflection?: object } }[]
    expect(messages.find((m) => m.id === answer?.message.id)?.metadata.reflection).toMatchObject({
      evidenceChecks: [{ action: 'support', relation: 'supports', justified: true, cached: false, source: 'video_transcript', ref: '2:28' }],
    })
  })

  it('B: a real line that is only related changes nothing, and the check is kept', async () => {
    t.model.onRelation(() => verdict('related'))
    scriptReflections(create, propose('support', [TRANSCRIPT_EVIDENCE]))
    const session = await claimed()
    expect(ofType(await turn(session.id, 'o vídeo confirma?'), 'hypothesis.saved')).toHaveLength(0)
    const [h] = await hypotheses()
    expect(h).toMatchObject({ status: 'open', confidence: null })
    expect((await events(h?.id ?? '')).map((e) => e.kind)).toEqual(['created'])
    expect(await checks()).toMatchObject([{ relation: 'related', justified: false }])
  })

  it('C: a line that contradicts it can challenge it, but never support it', async () => {
    t.model.onRelation(() => verdict('challenges'))
    scriptReflections(create, propose('support', [TRANSCRIPT_EVIDENCE]), propose('challenge', [TRANSCRIPT_EVIDENCE]))
    const session = await claimed()
    // The reflection proposed support; the evidence says otherwise: nothing changes.
    expect(ofType(await turn(session.id, 'o vídeo confirma?'), 'hypothesis.saved')).toHaveLength(0)
    const challenged = await turn(session.id, 'o vídeo discorda?')
    expect(ofType(challenged, 'hypothesis.saved')).toMatchObject([{ change: 'challenged', hypothesis: { status: 'challenged' } }])
    // The same evidence was judged once, for both proposals.
    expect(relationRequests()).toHaveLength(1)
  })

  it('D: a line that is not enough to decide changes nothing', async () => {
    t.model.onRelation(() => verdict('insufficient'))
    scriptReflections(create, propose('support', [TRANSCRIPT_EVIDENCE]))
    const session = await claimed()
    expect(ofType(await turn(session.id, 'o vídeo confirma?'), 'hypothesis.saved')).toHaveLength(0)
    expect(await checks()).toMatchObject([{ relation: 'insufficient', justified: false }])
  })

  it('E: an invented quote dies at ADR-017, before any relation check', async () => {
    scriptReflections(create, propose('support', [{ source: 'video_transcript', ref: '2:28', quote: 'Authorization alone replaces authentication in every modern system' }]))
    const session = await claimed()
    expect(ofType(await turn(session.id, 'o vídeo confirma?'), 'hypothesis.saved')).toHaveLength(0)
    expect(relationRequests()).toHaveLength(0)
    expect(await checks()).toEqual([])
  })

  it('G: a companion memory saying exactly the same is still not evidence, and is never checked', async () => {
    const session = await studySession('LECTURE0001', 'Auth lecture')
    const said = await t.app.lens.memory.saveMemory({ userId: session.userId, scope: 'video', scopeId: session.videoId, memoryType: 'insight', content: HYPOTHESIS, importance: 0.9 })
    scriptReflections(create, propose('support', [{ source: 'video_memory', ref: 'M1', quote: said.content }, { source: 'assistant_statement', ref: null, quote: said.content }]))
    await turn(session.id, 'acho que authorization decides what a logged-in user may access, not authentication')
    expect(ofType(await turn(session.id, HYPOTHESIS), 'hypothesis.saved')).toHaveLength(0)
    expect(relationRequests()).toHaveLength(0)
  })

  it('judges the same evidence once: a verdict never flips because the evidence came up again', async () => {
    t.model.onRelation(() => verdict('related'))
    scriptReflections(create, propose('support', [TRANSCRIPT_EVIDENCE]), propose('support', [TRANSCRIPT_EVIDENCE]))
    const session = await claimed()
    await turn(session.id, 'o vídeo confirma?')
    // Even if a new check would now say otherwise, the earlier verdict on this evidence stands.
    t.model.onRelation(() => verdict('supports'))
    const again = await turn(session.id, 'e agora, confirma?')
    expect(ofType(again, 'hypothesis.saved')).toHaveLength(0)
    expect(relationRequests()).toHaveLength(1)
    const [answer] = ofType(again, 'answer.done')
    const messages = (await inject('GET', `/v1/sessions/${session.id}/messages`)).json() as { id: string; metadata: { reflection?: object } }[]
    expect(messages.find((m) => m.id === answer?.message.id)?.metadata.reflection).toMatchObject({ evidenceChecks: [{ relation: 'related', cached: true, justified: false }] })
  })

  it('fails closed: when the check cannot run, nothing changes and nothing is cached', async () => {
    t.model.onRelation(() => ({ relation: 'maybe' }))
    scriptReflections(create, propose('support', [TRANSCRIPT_EVIDENCE]), propose('support', [TRANSCRIPT_EVIDENCE]))
    const session = await claimed()
    expect(ofType(await turn(session.id, 'o vídeo confirma?'), 'hypothesis.saved')).toHaveLength(0)
    expect(await checks()).toEqual([])
    t.model.onRelation(() => verdict('supports'))
    expect(ofType(await turn(session.id, 'e agora?'), 'hypothesis.saved')).toMatchObject([{ change: 'supported' }])
  })

  it('does not let a proposal below the confidence floor through', async () => {
    t.model.onRelation(() => verdict('supports', RELATION_POLICY.minConfidence - 0.01))
    scriptReflections(create, propose('support', [TRANSCRIPT_EVIDENCE]))
    const session = await claimed()
    const result = await turn(session.id, 'o vídeo confirma?')
    expect(ofType(result, 'hypothesis.saved')).toHaveLength(RELATION_POLICY.minConfidence > 0 ? 0 : 1)
  })

  describe('across videos', () => {
    const lossLecture = (): RawSegment[] =>
      Array.from({ length: 60 }, (_, i) => ({
        startMs: i * 4_000,
        endMs: i * 4_000 + 3_800,
        text: `Averaging the loss over many batches makes the evaluation estimate much less noisy point ${i}.`,
      }))
    const batches = (): RawSegment[] =>
      Array.from({ length: 60 }, (_, i) => ({ startMs: i * 4_000, endMs: i * 4_000 + 3_800, text: `Each batch loss is lucky or unlucky, so the loss moves a lot point ${i}.` }))
    const LOSS = 'Averaging the loss over many batches makes the evaluation estimate less noisy.'

    it('F: of two sources from different videos, only the one that supports changes the hypothesis', async () => {
      const a = await studySession('LOSSLECT001', 'Loss lecture', lossLecture())
      await turn(a.id, 'o que ele está explicando agora?', 236_000)
      const b = await studySession('ANSWERS0001', 'Batches lecture', batches())
      // The part of the other video supports; the current video's line is only related.
      t.model.onRelation((request) => verdict(String(request.input[0]?.content).includes('"Loss lecture"') ? 'supports' : 'related'))
      let calls = 0
      t.model.onStructured((request) => {
        if (request.schemaName !== 'thread_reflection') return {}
        calls++
        const content = String(request.input[0]?.content ?? '')
        const other = /\nX1 "Loss lecture" \[[^\]]+\] \(another video, similarity 0\.\d\d\):\n\[(\d{1,2}:\d{2})\] (.+?) point \d+\.\n/.exec(content)
        const hypotheses =
          calls === 1
            ? [{ action: 'create', ref: null, statement: LOSS, confidence: null, note: 'user claim', evidence: [] }]
            : [
                {
                  action: 'support',
                  ref: 'H1',
                  statement: LOSS,
                  confidence: 0.9,
                  note: 'support',
                  evidence: [
                    { source: 'video_transcript', ref: '0:40', quote: 'Each batch loss is lucky or unlucky, so the loss moves a lot' },
                    { source: 'video_transcript', ref: `X1 ${other?.[1] ?? '0:00'}`, quote: other?.[2] ?? '' },
                  ],
                },
              ]
        return { thread_action: 'continue', thread_title: 'Ruído da loss', thread_summary: 'Média da loss.', hypotheses, open_questions: [], memories: [] }
      })
      await turn(b.id, 'acho que averaging the loss over many batches makes the evaluation estimate less noisy', 60_000)
      const supported = await turn(b.id, 'averaging the loss over many batches makes the evaluation estimate less noisy, isso vale?', 60_000)

      expect(ofType(supported, 'hypothesis.saved')).toMatchObject([{ change: 'supported' }])
      const [h] = await hypotheses()
      const last = (await events(h?.id ?? '')).at(-1) as unknown as { evidence: { videoId?: string; relation?: string }[] }
      expect(last.evidence).toEqual([expect.objectContaining({ videoId: a.videoId, relation: 'supports' })])
      expect((await checks()).map((c) => [c.video_id, c.relation, c.justified])).toEqual([
        [b.videoId, 'related', false],
        [a.videoId, 'supports', true],
      ])
    })

    it('shows that an open question of another study was resolved here, even when the answer did not say so', async () => {
      const a = await studySession('LOSSLECT001', 'Loss lecture', lossLecture())
      const question = 'Why does averaging the loss over many batches reduce the noise?'
      scriptReflections({ open_questions: [{ action: 'open', ref: null, question, resolution: null }] })
      await turn(a.id, 'anota essa dúvida: why does averaging the loss over many batches reduce the noise?', 60_000)
      const b = await studySession('ANSWERS0001', 'Batches lecture', batches())
      const resolution = 'Cada batch tem sorte ou azar; a média cancela isso.'
      scriptReflections({ open_questions: [{ action: 'resolve', ref: 'Q1', question, resolution }] })
      const resolved = await turn(b.id, 'why does averaging the loss over many batches reduce the noise?', 60_000)

      const [question0] = (await inject('GET', '/v1/open-questions')).json() as { id: string }[]
      const expected = {
        kind: 'open_question',
        itemId: question0?.id,
        videoId: a.videoId,
        sourceId: 'LOSSLECT001',
        title: 'Loss lecture',
        used: false,
        usedInReflection: true,
        outcome: 'question_resolved',
        text: question,
        resolution,
      }
      const [update] = ofType(resolved, 'connections.updated')
      expect(update?.connections).toEqual(expect.arrayContaining([expect.objectContaining(expected)]))
      const [answer] = ofType(resolved, 'answer.done')
      expect(update?.messageId).toBe(answer?.message.id)
      const messages = (await inject('GET', `/v1/sessions/${b.id}/messages`)).json() as { id: string; metadata: { connections?: object[] } }[]
      expect(messages.find((m) => m.id === answer?.message.id)?.metadata.connections).toEqual(expect.arrayContaining([expect.objectContaining(expected)]))
    })
  })
})
