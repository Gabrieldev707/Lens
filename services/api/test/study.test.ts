import { ResumeBundleSchema, SessionSummarySchema, TimelineMarkerSchema, type StudySession } from '@lens/schemas'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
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

const inject = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: clientHeaders, ...(payload ? { payload } : {}) })

async function studySession(sourceId = 'LECTURE0001'): Promise<{ videoId: string; session: StudySession }> {
  t.youtube.add(sourceId, {
    title: 'Auth lecture',
    durationMs: 360_000,
    description: '0:00 Authentication\n2:00 Authorization\n4:00 Kerberos',
    tracks: [{ track: { languageCode: 'en', kind: 'manual', name: 'English' }, segments: syntheticLecture() }],
  })
  const video = (await inject('POST', '/v1/videos', { url: `https://youtu.be/${sourceId}` })).json()
  await t.app.lens.ingestion.idle()
  const session = (await inject('POST', '/v1/sessions', { videoId: video.id })).json() as StudySession
  return { videoId: video.id as string, session }
}

const turn = async (sessionId: string, text: string, positionMs = 150_000) =>
  parseSse((await inject('POST', `/v1/sessions/${sessionId}/turns`, { text, positionMs })).body)

/** Reflection double: returns the given thread decision for every turn. */
function reflectWith(action: 'continue' | 'new' | 'resolve', title: string, summary: string) {
  t.model.onStructured((request) =>
    request.schemaName === 'thread_reflection'
      ? { thread_action: action, thread_title: title, thread_summary: summary }
      : {},
  )
}

describe('timeline markers (spec §30)', () => {
  it('creates, lists, edits and deletes markers; titles come from what was said', async () => {
    const { videoId, session } = await studySession()
    const created = await inject('POST', `/v1/sessions/${session.id}/markers`, { timestampMs: 150_000, type: 'important' })
    expect(created.statusCode).toBe(201)
    const marker = TimelineMarkerSchema.parse(created.json())
    expect(marker).toMatchObject({ type: 'important', createdBy: 'user', timestampMs: 150_000 })
    expect(marker.title).toMatch(/^Authorization decides access/)

    await inject('POST', `/v1/sessions/${session.id}/markers`, { timestampMs: 30_000, type: 'note', title: 'Minha nota', content: 'detalhe' })
    const list = (await inject('GET', `/v1/videos/${videoId}/markers`)).json()
    expect(list.map((m: { timestampMs: number }) => m.timestampMs)).toEqual([30_000, 150_000])

    const edited = await inject('PATCH', `/v1/markers/${marker.id}`, { type: 'concept', title: 'Authorization' })
    expect(edited.json()).toMatchObject({ type: 'concept', title: 'Authorization' })
    expect((await inject('DELETE', `/v1/markers/${marker.id}`)).statusCode).toBe(204)
    expect((await inject('DELETE', `/v1/markers/${marker.id}`)).statusCode).toBe(404)
  })

  it('"salva como insight" captures the last exchange and saves it as video memory (§40)', async () => {
    const { session } = await studySession()
    t.model.next([{ type: 'text_delta', delta: 'Autorização acontece fora do modelo. O modelo não é a autoridade final.' }, completed()])
    await turn(session.id, 'onde a policy deveria ser aplicada?')
    const insight = (await inject('POST', `/v1/sessions/${session.id}/markers`, { timestampMs: 150_000, type: 'insight' })).json()
    expect(insight.title).toBe('Autorização acontece fora do modelo.')
    expect(insight.content).toContain('Pergunta: onde a policy deveria ser aplicada?')

    const { rows } = await t.db.query<{ scope: string; memory_type: string; embedded: boolean }>(
      'SELECT scope, memory_type, embedding IS NOT NULL AS embedded FROM memories',
    )
    expect(rows).toEqual([{ scope: 'video', memory_type: 'insight', embedded: true }])
  })

  it('lets the companion create a marker through its narrow tool', async () => {
    const { videoId, session } = await studySession()
    t.model.next([
      { type: 'text_delta', delta: 'Marcado.' },
      { type: 'tool_call', callId: 'm1', name: 'create_marker', arguments: JSON.stringify({ type: 'concept', title: 'RBAC', time: null }) },
      completed(),
    ])
    const events = await turn(session.id, 'marca isso como conceito, é RBAC')
    expect(ofType(events, 'action')[0]?.action).toMatchObject({ type: 'marker', markerType: 'concept', title: 'RBAC', ms: 150_000 })
    const markers = (await inject('GET', `/v1/videos/${videoId}/markers`)).json()
    expect(markers).toEqual([expect.objectContaining({ createdBy: 'assistant', title: 'RBAC' })])
  })
})

describe('reasoning thread (spec §14) via post-turn reflection', () => {
  it('creates, continues and switches threads, and feeds the active one back into context', async () => {
    const { session } = await studySession()

    reflectWith('continue', 'Authorization vs reasoning', 'Discutindo se a falha é de authorization ou de reasoning.')
    const first = await turn(session.id, 'essa falha é de authorization ou de reasoning?')
    const created = ofType(first, 'thread.updated')[0]?.thread
    expect(created).toMatchObject({ title: 'Authorization vs reasoning', status: 'active' })
    expect(first.map((e) => e.type).slice(-3)).toEqual(['answer.done', 'thread.updated', 'turn.completed'])

    reflectWith('continue', 'Authorization vs reasoning', 'O usuário acha que é authorization; falta ver policy enforcement.')
    const second = await turn(session.id, 'acho que é authorization')
    expect(ofType(second, 'thread.updated')[0]?.thread.id).toBe(created?.id)
    const context = t.model.requests[1]?.input.at(-2)?.content ?? ''
    expect(context).toContain('<active_thread title="Authorization vs reasoning" status="active">')

    reflectWith('new', 'Kerberos tickets', 'Começou a entender o papel do TGT.')
    const third = await turn(session.id, 'mudando de assunto: o que é um TGT?')
    const next = ofType(third, 'thread.updated')[0]?.thread
    expect(next?.id).not.toBe(created?.id)

    const threads = (await inject('GET', `/v1/sessions/${session.id}/threads`)).json()
    expect(threads.map((th: { title: string; status: string }) => [th.title, th.status])).toEqual([
      ['Kerberos tickets', 'active'],
      ['Authorization vs reasoning', 'paused'],
    ])
    const { rows } = await t.db.query<{ linked: number }>(
      'SELECT count(*)::int AS linked FROM messages WHERE session_id = $1 AND thread_id = $2',
      [session.id, created?.id],
    )
    expect(rows[0]?.linked).toBe(4)
  })

  it('never blocks the answer when reflection fails', async () => {
    const { session } = await studySession()
    t.model.onStructured(() => ({ nonsense: true }))
    const events = await turn(session.id, 'o que é RBAC?')
    expect(events.map((e) => e.type)).toContain('answer.done')
    expect(ofType(events, 'thread.updated')).toHaveLength(0)
    expect(events.at(-1)?.type).toBe('turn.completed')
  })
})

describe('memory recall in context (spec §11, §42)', () => {
  it('brings relevant video and global memories into the companion context, and nothing else', async () => {
    const { session, videoId } = await studySession()
    await t.app.lens.memory.saveMemory({
      userId: session.userId,
      scope: 'video',
      scopeId: videoId,
      memoryType: 'insight',
      content: 'Kerberos ticket granting ticket evita enviar a senha para cada serviço.',
      sourceTimestampMs: 250_000,
    })
    await t.app.lens.memory.saveMemory({
      userId: session.userId,
      scope: 'global',
      scopeId: null,
      memoryType: 'hypothesis',
      content: 'Receita de bolo de cenoura com cobertura de chocolate.',
    })
    await turn(session.id, 'como o kerberos usa o ticket granting ticket?')
    const context = t.model.requests[0]?.input.at(-2)?.content ?? ''
    expect(context).toMatch(/<memories[\s\S]*\(insight, this video at 4:10, \d{4}-\d{2}-\d{2}\) Kerberos ticket granting ticket/)
    expect(context).not.toContain('bolo de cenoura')
  })
})

describe('resume exactly where the user stopped (spec §12.2)', () => {
  it('offers the latest unfinished session with its thread, last question and local transcript', async () => {
    const { session } = await studySession()
    expect((await inject('GET', '/v1/sessions/resume-candidate')).json()).toEqual({ bundle: null })

    reflectWith('continue', 'Authorization vs reasoning', 'A gente estava discutindo se a falha era de reasoning ou authorization.')
    await turn(session.id, 'essa falha é de reasoning ou authorization?', 150_000)

    const bundle = ResumeBundleSchema.parse((await inject('GET', '/v1/sessions/resume-candidate')).json().bundle)
    expect(bundle.session.currentPositionMs).toBe(150_000)
    expect(bundle.thread?.summary).toBe('A gente estava discutindo se a falha era de reasoning ou authorization.')
    expect(bundle.lastUserMessage?.text).toBe('essa falha é de reasoning ou authorization?')
    expect(bundle.localTranscript.at(-1)?.startMs).toBeLessThanOrEqual(152_000)
    expect(bundle.localTranscript[0]?.startMs).toBeGreaterThanOrEqual(108_000)
    expect(bundle.earlierStartMs).toBe(120_000) // start of the "Authorization" chapter
    expect(bundle.video.title).toBe('Auth lecture')
  })

  it('shows where each video stopped in the library', async () => {
    const { session } = await studySession()
    await inject('PATCH', `/v1/sessions/${session.id}/position`, { positionMs: 99_000 })
    const [item] = (await inject('GET', '/v1/videos')).json()
    expect(item.lastSession).toMatchObject({ id: session.id, currentPositionMs: 99_000, completedAt: null })
  })

  // The API clock (Node) and the database clock (the container) are different clocks: a session
  // created "just now" by the database may look newer than the first position the app reports.
  // Only positions compare with positions; the first one always wins (Etapa 3.3, item 10).
  it('keeps the first position even when its clock is behind the database clock', async () => {
    const { session } = await studySession()
    const behind = new Date(Date.now() - 5_000).toISOString()
    const first = (await inject('PATCH', `/v1/sessions/${session.id}/position`, { positionMs: 42_000, observedAt: behind })).json()
    expect(first.currentPositionMs).toBe(42_000)
    // Later positions are still ordered by when they were observed: an older one never wins.
    const older = new Date(Date.now() - 9_000).toISOString()
    const stale = (await inject('PATCH', `/v1/sessions/${session.id}/position`, { positionMs: 7_000, observedAt: older })).json()
    expect(stale.currentPositionMs).toBe(42_000)
  })
})

describe('session ending (spec §24)', () => {
  const summary = {
    videoFacts: [
      // Said at 2:28 in the synthetic lecture: kept, with its moment.
      { text: 'Authorization decide o acesso por roles e permissions.', ref: '2:28', quote: 'Authorization decides access using roles and permissions' },
      // Not what the transcript says there: dropped, however plausible.
      { text: 'Kerberos dispensa senhas.', ref: '2:28', quote: 'Kerberos removes the need for any password at all' },
    ],
    insights: ['Authorization precisa ficar fora do modelo.'],
    uncertainPoints: ['Delegação no Kerberos'],
    openQuestions: ['Onde aplicar policy enforcement?'],
    reviewNext: ['Rever a definição de RBAC [2:28].'],
    nextStep: 'Revisar trust boundaries por 10 minutos.',
  }

  it('summarizes into persistent video memory, replacing (not piling up) on regeneration', async () => {
    const { session } = await studySession()
    await turn(session.id, 'o que é RBAC?')
    t.model.onStructured((request) => (request.schemaName === 'session_summary' ? summary : {}))

    const first = SessionSummarySchema.parse((await inject('POST', `/v1/sessions/${session.id}/summary`)).json())
    expect(first.content.nextStep).toBe('Revisar trust boundaries por 10 minutos.')
    expect(first.content.videoFacts).toEqual([{ text: 'Authorization decide o acesso por roles e permissions.', sourceMs: 148_000 }])
    await inject('POST', `/v1/sessions/${session.id}/summary`)
    const { rows } = await t.db.query<{ content: string }>("SELECT content FROM memories WHERE memory_type = 'session_summary'")
    expect(rows).toHaveLength(1)
    expect(rows[0]?.content).toContain('Próximo passo: Revisar trust boundaries por 10 minutos.')
  })

  it("reports the user's hypotheses by their recorded status, never as facts of the video (Etapa 3.1)", async () => {
    const { session } = await studySession()
    const claim = 'Authorization is enforced inside the model itself, not outside it.'
    t.model.onStructured((request) => {
      if (request.schemaName === 'thread_reflection') {
        return {
          thread_action: 'continue',
          thread_title: 'Authorization',
          thread_summary: 'Onde fica a autorização.',
          hypotheses: [{ action: 'create', ref: null, statement: claim, confidence: null, note: 'user claim', evidence: [] }],
          open_questions: [],
          memories: [],
        }
      }
      if (request.schemaName !== 'session_summary') return {}
      // The summarizer is told the recorded status…
      expect(String(request.input[0]?.content)).toContain(`(open) ${claim}`)
      // …and still tries to present the open hypothesis as a fact and as an idea.
      return {
        ...summary,
        videoFacts: [{ text: claim, ref: '2:28', quote: 'authorization is enforced inside the model itself' }],
        insights: [claim, 'Authorization precisa ficar fora do modelo.'],
      }
    })
    await turn(session.id, 'acho que authorization is enforced inside the model itself, not outside it')

    const { content } = SessionSummarySchema.parse((await inject('POST', `/v1/sessions/${session.id}/summary`)).json())
    expect(content.hypotheses).toEqual({ open: [claim], supported: [], challenged: [], revised: [] })
    expect(content.videoFacts).toEqual([])
    expect(content.insights).toEqual(['Authorization precisa ficar fora do modelo.'])
    const { rows } = await t.db.query<{ content: string }>("SELECT content FROM memories WHERE memory_type = 'session_summary'")
    expect(rows[0]?.content).toContain(`Hipóteses em aberto: ${claim}`)
    expect(rows[0]?.content).not.toContain('Fatos do vídeo')
  })

  it('refuses to summarize an empty session', async () => {
    const { session } = await studySession()
    const res = await inject('POST', `/v1/sessions/${session.id}/summary`)
    expect(res.statusCode).toBe(409)
  })

  it('completing a session makes the next visit start a new one', async () => {
    const { videoId, session } = await studySession()
    const done = (await inject('POST', `/v1/sessions/${session.id}/complete`)).json()
    expect(done.completedAt).not.toBeNull()
    const next = await inject('POST', '/v1/sessions', { videoId })
    expect(next.statusCode).toBe(201)
    expect(next.json().id).not.toBe(session.id)
  })
})
