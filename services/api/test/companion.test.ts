import { StudySessionSchema } from '@lens/schemas'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { loadAiConfig } from '../src/config/ai'
import { AppError } from '../src/lib/errors'
import { COMPANION_INSTRUCTIONS } from '../src/modules/companion/prompt'
import { runTurn } from '../src/modules/companion/turn'
import { getSettings } from '../src/modules/settings/repository'
import { getSession, listMessages } from '../src/modules/sessions/repository'
import { getVideo } from '../src/modules/videos/repository'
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

const inject = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: clientHeaders, ...(payload ? { payload } : {}) })

async function studySession() {
  t.youtube.add('LECTURE0001', {
    title: 'Auth lecture',
    durationMs: 360_000,
    description: '0:00 Authentication\n2:00 Authorization\n4:00 Kerberos',
    tracks: [{ track: { languageCode: 'en', kind: 'manual', name: 'English' }, segments: syntheticLecture() }],
  })
  const video = (await inject('POST', '/v1/videos', { url: 'https://youtu.be/LECTURE0001' })).json()
  await t.app.lens.ingestion.idle()
  const session = StudySessionSchema.parse((await inject('POST', '/v1/sessions', { videoId: video.id })).json())
  return { videoId: video.id as string, session }
}

async function turn(sessionId: string, payload: object) {
  const res = await inject('POST', `/v1/sessions/${sessionId}/turns`, payload)
  return { res, events: parseSse(res.body) }
}

describe('sessions', () => {
  it('opens one session per video and reuses it', async () => {
    const { videoId, session } = await studySession()
    const again = await inject('POST', '/v1/sessions', { videoId })
    expect(again.statusCode).toBe(200)
    expect(again.json().id).toBe(session.id)
  })

  it('never lets a stale position write win (offline sync, §64)', async () => {
    const { session } = await studySession()
    const now = Date.now()
    await inject('PATCH', `/v1/sessions/${session.id}/position`, { positionMs: 90_000, observedAt: new Date(now).toISOString() })
    const stale = await inject('PATCH', `/v1/sessions/${session.id}/position`, {
      positionMs: 10_000,
      observedAt: new Date(now - 60_000).toISOString(),
    })
    expect(stale.json().currentPositionMs).toBe(90_000)
  })
})

describe('companion turn (spec §13)', () => {
  it('streams an answer grounded in the transcript at the current timestamp', async () => {
    const { session } = await studySession()
    t.model.next([
      { type: 'text_delta', delta: 'Nesse trecho [2:24] ele diz que ' },
      { type: 'text_delta', delta: 'authorization decide o acesso por roles.' },
      completed(),
    ])
    const { res, events } = await turn(session.id, { text: 'não entendi isso', positionMs: 150_000 })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/event-stream/)
    expect(events.map((e) => e.type)).toEqual([
      'turn.started',
      'context.ready',
      'answer.delta',
      'answer.delta',
      'answer.done',
      // This test's scripted reflection returns nothing usable: the thread is flagged stale.
      'thread.stale',
      'turn.completed',
    ])

    const [started] = ofType(events, 'turn.started')
    expect(started?.userMessage).toMatchObject({ role: 'user', videoTimestampMs: 150_000 })
    expect(started).toMatchObject({ mode: 'direct', deictic: true })

    const request = t.model.requests[0]
    expect(request?.instructions).toBe(COMPANION_INSTRUCTIONS)
    expect(request?.reasoningEffort).toBe('none')
    expect(request?.verbosity).toBe('low')
    const context = request?.input.at(-2)?.content ?? ''
    expect(context).toContain('Current position: 2:30.')
    expect(context).toContain('Current chapter: "Authorization"')
    expect(context).toContain('[2:28] Authorization decides access')
    expect(context).toContain('── current position 2:30')
    expect(request?.input.at(-1)).toEqual({ role: 'user', content: 'não entendi isso' })

    const done = ofType(events, 'answer.done')[0]?.message
    expect(done).toMatchObject({ role: 'assistant', status: 'complete', mode: 'direct' })
    expect(done?.text).toBe('Nesse trecho [2:24] ele diz que authorization decide o acesso por roles.')
    expect(done?.metadata.references).toEqual([{ type: 'video_timestamp', startMs: 144_000 }])
    expect(done?.metadata.usage).toEqual({ inputTokens: 1000, cachedInputTokens: 400, outputTokens: 12 })
    expect(done?.metadata.costUsd).toBeGreaterThan(0)

    const stored = await getSession(t.db, session.userId, session.id)
    expect(stored?.currentPositionMs).toBe(150_000)
  })

  it('carries recent turns as conversation history (no need to restate context, §3.3)', async () => {
    const { session } = await studySession()
    await turn(session.id, { text: 'o que é RBAC?', positionMs: 150_000 })
    await turn(session.id, { text: 'me dá um exemplo', positionMs: 160_000 })
    const second = t.model.requests[1]
    expect(second?.input.slice(0, 2)).toEqual([
      { role: 'user', content: '(at 2:30) o que é RBAC?' },
      { role: 'assistant', content: 'Resposta curta.' },
    ])
    expect(second?.reasoningEffort).toBe('low')
    expect(second?.input.at(-2)?.content).toContain('Mode: example.')
  })

  it('honors an explicit mode from the action bar', async () => {
    const { session } = await studySession()
    const { events } = await turn(session.id, { text: 'acho que authorization é mais importante', positionMs: 150_000, mode: 'challenge' })
    expect(events[0]).toMatchObject({ mode: 'challenge' })
    expect(t.model.requests[0]?.reasoningEffort).toBe('medium')
  })

  it('flags a failed reflection and catches its exchanges up in the next one (Etapa 2 finding)', async () => {
    const { session } = await studySession()
    let calls = 0
    t.model.onStructured((request) => {
      if (request.schemaName !== 'thread_reflection') return {}
      calls++
      // The thread exists first (as in a real session), then three reflections fail.
      if (calls >= 2 && calls <= 4) throw new Error('reflection ran out of tokens')
      return { thread_action: 'continue', thread_title: 'RBAC', thread_summary: `Resumo ${calls}.`, hypotheses: [], open_questions: [], memories: [] }
    })
    const texts = ['primeira: o que é RBAC?', 'segunda: e roles?', 'terceira: e permissions?', 'quarta: e o KDC?', 'quinta: e o TGT?']
    const results = []
    for (const text of texts) results.push((await turn(session.id, { text, positionMs: 150_000 })).events)

    expect(ofType(results[0] ?? [], 'thread.updated')).toHaveLength(1)
    for (const events of results.slice(1, 4)) expect(ofType(events, 'thread.stale')).toHaveLength(1)
    expect(ofType(results[4] ?? [], 'thread.updated')).toHaveLength(1)
    // The fifth reflection saw the second exchange, beyond the usual last-two-exchanges window,
    // even though every message was already linked to the thread when it was created.
    const last = t.model.structuredRequests.filter((r) => r.schemaName === 'thread_reflection').at(-1)
    expect(last?.input[0]?.content).toContain('segunda: e roles?')
    const { rows } = await t.db.query<{ pending: number }>(
      'SELECT count(*)::int AS pending FROM messages WHERE session_id = $1 AND reflected_at IS NULL',
      [session.id],
    )
    expect(rows[0]?.pending).toBe(0)
    // A successful reflection records its own tokens: they are part of the turn's cost.
    const { rows: reflected } = await t.db.query<{ props: Record<string, unknown> }>(
      "SELECT props FROM telemetry_events WHERE name = 'companion.reflection' ORDER BY created_at DESC LIMIT 1",
    )
    expect(reflected[0]?.props).toMatchObject({ model: 'test-chat-model', inputTokens: 500, outputTokens: 80 })
  })

  it('asks once more, for text only, when the model produced nothing but an invalid tool call (§65)', async () => {
    const { session } = await studySession()
    t.model.next([{ type: 'tool_call', callId: 'c1', name: 'seek_video', arguments: '{not json' }, completed()])
    t.model.next([{ type: 'text_delta', delta: 'Resposta em texto.' }, completed()])
    const { events } = await turn(session.id, { text: 'me mostra onde ele explica', positionMs: 150_000 })
    expect(ofType(events, 'answer.done')[0]?.message.text).toBe('Resposta em texto.')
    expect(ofType(events, 'error')).toHaveLength(0)
    expect(t.model.requests).toHaveLength(2)
    expect(t.model.requests[1]?.tools).toEqual([])
  })

  it('keeps answer length and depth as separate settings (§49)', async () => {
    const { session } = await studySession()
    await turn(session.id, { text: 'o que é RBAC?', positionMs: 150_000 })
    const byDefault = t.model.requests[0]
    expect(byDefault?.verbosity).toBe('low')
    expect(byDefault?.maxOutputTokens).toBe(700)
    expect(byDefault?.input.at(-2)?.content).not.toMatch(/Answer length|Explanation depth|Proactive markers/)

    await inject('PATCH', '/v1/settings', { study: { answerLength: 'long', proactiveSuggestions: true }, ai: { answerDepth: 'deep' } })
    await turn(session.id, { text: 'e o ABAC?', positionMs: 150_000 })
    const tuned = t.model.requests[1]
    expect(tuned?.verbosity).toBe('high')
    expect(tuned?.maxOutputTokens).toBe(Math.round(700 * 1.8))
    const context = tuned?.input.at(-2)?.content ?? ''
    expect(context).toContain('Answer length: long.')
    expect(context).toContain('Explanation depth: deep.')
    expect(context).toContain('Proactive markers are on')
  })

  it('adds related parts of the video, marking what was not watched yet (§41)', async () => {
    const { session } = await studySession()
    await turn(session.id, { text: 'como funciona o ticket granting ticket do kerberos com o KDC?', positionMs: 60_000 })
    const context = t.model.requests[0]?.input.at(-2)?.content ?? ''
    expect(context).toMatch(/<transcript_related[\s\S]*\(not watched yet\) Kerberos issues a ticket/)
  })

  it('searches a question with its own subject as asked, even with "isso" in it (Etapa 3.1)', async () => {
    const { session } = await studySession()
    // At 5:30 the last 45 s are about Kerberos; the question is about authentication.
    const { events } = await turn(session.id, { text: 'O que isso tem a ver com authentication, passwords e login factors?', positionMs: 330_000 })
    const [ready] = ofType(events, 'context.ready')
    expect(ready?.related.length).toBeGreaterThan(0)
    expect(ready?.related.every((part) => part.endMs <= 120_000)).toBe(true)
    const [done] = ofType(events, 'answer.done')
    expect(done?.message.metadata.retrieval).toMatchObject({ query: 'question' })

    // A pure pointer has no subject of its own: its meaning is what was just said.
    const { events: pointer } = await turn(session.id, { text: 'o que ele quis dizer com isso?', positionMs: 330_000 })
    expect(ofType(pointer, 'answer.done')[0]?.message.metadata.retrieval).toMatchObject({ query: 'referent' })
  })

  it('keeps a range reference as written, pointing at its start (Etapa 3.1)', async () => {
    const { session } = await studySession()
    t.model.next([{ type: 'text_delta', delta: 'Authorization decide o acesso por roles [2:24–2:40], não authentication.' }, completed()])
    const { events } = await turn(session.id, { text: 'o que decide o acesso?', positionMs: 150_000 })
    const done = ofType(events, 'answer.done')[0]?.message
    expect(done?.text).toBe('Authorization decide o acesso por roles [2:24–2:40], não authentication.')
    expect(done?.metadata.references).toEqual([{ type: 'video_timestamp', startMs: 144_000, endMs: 160_000 }])
  })

  it('records what retrieval found, what it kept and why it dropped the rest (Etapa 3.1)', async () => {
    const { session } = await studySession()
    const { events } = await turn(session.id, { text: 'como o kerberos emite o ticket granting ticket a partir do KDC?', positionMs: 60_000 })
    const retrieval = ofType(events, 'answer.done')[0]?.message.metadata.retrieval as {
      selected: { kind: string }[]
      discarded: { reason: string }[]
      retrieved: number
    }
    const kept = retrieval.selected.filter((item) => item.kind === 'transcript')
    expect(kept.length).toBeGreaterThan(0)
    expect(kept.length).toBeLessThanOrEqual(3)
    // Many near-identical Kerberos parts: only a few strong ones are sent, the rest is traced.
    expect(retrieval.discarded.length).toBeGreaterThan(0)
    expect(retrieval.discarded.every((item) => ['low_score', 'redundant', 'context_budget'].includes(item.reason))).toBe(true)
    expect(retrieval.retrieved).toBe(retrieval.selected.length + retrieval.discarded.length)
    const { rows } = await t.db.query<{ name: string }>("SELECT name FROM telemetry_events WHERE name IN ('retrieval.selection', 'companion.request_sent')")
    expect(new Set(rows.map((r) => r.name))).toEqual(new Set(['retrieval.selection', 'companion.request_sent']))
  })

  it('turns a seek_video tool call into an action, with fallback text when the model sent none', async () => {
    const { session } = await studySession()
    t.model.next([
      { type: 'tool_call', callId: 'c1', name: 'seek_video', arguments: JSON.stringify({ time: '1:05', reason: 'início de authorization', auto: true }) },
      { type: 'tool_call', callId: 'c2', name: 'seek_video', arguments: '{"time":"99:99","reason":"x","auto":true}' },
      { type: 'tool_call', callId: 'c3', name: 'delete_everything', arguments: '{}' },
      completed(),
    ])
    const { events } = await turn(session.id, { text: 'volta pra parte que ele define authorization', positionMs: 200_000 })
    const actions = ofType(events, 'action')
    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({ action: { type: 'seek', ms: 65_000, auto: true } })
    const done = ofType(events, 'answer.done')[0]?.message
    expect(done?.text).toBe('Voltando para [1:05].')
    expect(done?.metadata.actions).toHaveLength(1)
  })

  describe('an action never replaces an answer that is owed (pre-dogfood)', () => {
    const seek = (time: string, auto = false) => ({ type: 'tool_call' as const, callId: `s-${time}`, name: 'seek_video', arguments: JSON.stringify({ time, reason: 'onde ele explica', auto }) })
    const mark = (title: string, time: string | null = null) => ({ type: 'tool_call' as const, callId: `m-${title}`, name: 'create_marker', arguments: JSON.stringify({ type: 'concept', title, time }) })

    it('only an action was asked for: the action, and saying what was done, is the whole reply', async () => {
      const { session } = await studySession()
      t.model.next([mark('Authorization'), completed()])
      const { events } = await turn(session.id, { text: 'marca esse momento como conceito', positionMs: 150_000 })
      const done = ofType(events, 'answer.done')[0]?.message
      expect(done?.text).toBe('Marquei [2:30]: Authorization.')
      expect(done?.metadata).toMatchObject({ contract: { keep: true, answer: false } })
      expect(t.model.requests).toHaveLength(1)
    })

    it('only words: one request, no action', async () => {
      const { session } = await studySession()
      const { events } = await turn(session.id, { text: 'o que ele quis dizer com roles?', positionMs: 150_000 })
      const done = ofType(events, 'answer.done')[0]?.message
      expect(done?.text).toBe('Resposta curta.')
      expect(done?.metadata.actions).toEqual([])
      expect(done?.metadata).toMatchObject({ contract: { navigate: false, keep: false, locate: false, answer: true } })
      expect(t.model.requests).toHaveLength(1)
    })

    it('words and an action in the same reply: both kept, no second request', async () => {
      const { session } = await studySession()
      t.model.next([{ type: 'text_delta', delta: 'Roles agrupam permissões [2:24].' }, seek('2:24'), completed()])
      const { events } = await turn(session.id, { text: 'o que são roles?', positionMs: 150_000 })
      const done = ofType(events, 'answer.done')[0]?.message
      expect(done?.text).toBe('Roles agrupam permissões [2:24].')
      expect(done?.metadata.actions).toMatchObject([{ type: 'seek', ms: 144_000 }])
      expect(t.model.requests).toHaveLength(1)
    })

    it('a question answered only with actions: asked once more, text only, told what was done', async () => {
      const { session } = await studySession()
      // What happened 4 times in 12 in the 3.3 validation: the model acted and handed the turn back.
      t.model.next([seek('1:05'), mark('Authorization', '1:05'), completed(40)])
      t.model.next([{ type: 'text_delta', delta: 'Porque authorization vem depois da identidade.' }, completed(30)])
      const { events } = await turn(session.id, { text: 'Então é por isso que authorization vem depois de authentication?', positionMs: 150_000 })
      const done = ofType(events, 'answer.done')[0]?.message
      expect(done?.text).toBe('Porque authorization vem depois da identidade.')
      // The replay is offered; the marker nobody asked for is not placed (dogfood RC).
      expect(done?.metadata.actions?.map((a) => a.type)).toEqual(['seek'])
      expect(done?.metadata).toMatchObject({ contract: { answer: true, continued: true } })
      // Both requests are part of the turn's cost.
      expect(done?.metadata.usage).toMatchObject({ inputTokens: 2_000, outputTokens: 70 })
      expect(t.model.requests).toHaveLength(2)
      const second = t.model.requests[1]
      expect(second?.tools).toEqual([])
      const note = second?.input.at(-1)
      expect(note?.role).toBe('developer')
      expect(note?.content).toContain('suggested replaying from [1:05]')
      expect(note?.content).toContain('Your other tool calls were not carried out')
      const { rows } = await t.db.query('SELECT 1 FROM timeline_markers WHERE session_id = $1', [session.id])
      expect(rows).toHaveLength(0)
    })

    it('several actions and nothing else asked: every action said, no second request', async () => {
      const { session } = await studySession()
      t.model.next([mark('Roles'), seek('2:24', true), completed()])
      const { events } = await turn(session.id, { text: 'marca isso e volta pro começo da parte de roles', positionMs: 150_000 })
      expect(ofType(events, 'answer.done')[0]?.message.text).toBe('Marquei [2:30]: Roles. Voltando para [2:24].')
      expect(t.model.requests).toHaveLength(1)
    })

    it('"where does he explain it": pointing at the moment answers it', async () => {
      const { session } = await studySession()
      t.model.next([seek('2:00'), completed()])
      const { events } = await turn(session.id, { text: 'onde ele explica authorization?', positionMs: 300_000 })
      expect(ofType(events, 'answer.done')[0]?.message.text).toBe('Vale rever a partir de [2:00].')
      expect(t.model.requests).toHaveLength(1)
    })

    it('an action and "e me explica": the words are asked for', async () => {
      const { session } = await studySession()
      t.model.next([mark('Kerberos'), completed()])
      t.model.next([{ type: 'text_delta', delta: 'O TGT evita mandar a senha aos serviços.' }, completed()])
      const { events } = await turn(session.id, { text: 'marca isso e me explica por que o TGT existe', positionMs: 300_000 })
      expect(ofType(events, 'answer.done')[0]?.message.text).toBe('O TGT evita mandar a senha aos serviços.')
      expect(t.model.requests).toHaveLength(2)
    })

    it('streaming with a tool call in the middle: the action arrives between the words, one request', async () => {
      const { session } = await studySession()
      t.model.next([{ type: 'text_delta', delta: 'Veja aqui: ' }, seek('2:24'), { type: 'text_delta', delta: 'roles vêm de RBAC.' }, completed()])
      const { events } = await turn(session.id, { text: 'de onde vêm os roles?', positionMs: 150_000 })
      const order = events.filter((e) => e.type === 'answer.delta' || e.type === 'action').map((e) => e.type)
      expect(order).toEqual(['answer.delta', 'action', 'answer.delta'])
      expect(ofType(events, 'answer.done')[0]?.message.text).toBe('Veja aqui: roles vêm de RBAC.')
      expect(t.model.requests).toHaveLength(1)
    })

    it('an action followed by an error: the action stays, the failure is said, a retry does not act twice', async () => {
      const { session } = await studySession()
      t.model.next([mark('Authorization'), { type: 'throw', error: new AppError('ai_request_failed', 'O modelo não respondeu.') }])
      const failed = await turn(session.id, { text: 'marca isso e me explica o que é authorization', positionMs: 150_000 })
      const error = ofType(failed.events, 'error')[0]
      expect(error).toMatchObject({ code: 'ai_request_failed', retryable: true })
      expect(ofType(failed.events, 'answer.done')).toHaveLength(0)
      const [reply] = (await listMessages(t.db, session.id)).filter((m) => m.role === 'assistant')
      // No "Marquei…" pretending the turn succeeded: the reply is an error that keeps what was done.
      expect(reply).toMatchObject({ status: 'error', text: '' })
      expect(reply?.metadata.actions).toMatchObject([{ type: 'marker', title: 'Authorization' }])

      t.model.next([mark('Authorization'), { type: 'text_delta', delta: 'Authorization decide o acesso.' }, completed()])
      const retried = await turn(session.id, { text: 'marca isso e me explica o que é authorization', positionMs: 150_000, retryOfMessageId: error?.userMessageId })
      const done = ofType(retried.events, 'answer.done')[0]?.message
      expect(done?.text).toBe('Authorization decide o acesso.')
      const { rows } = await t.db.query<{ message_id: string | null }>('SELECT message_id FROM timeline_markers WHERE session_id = $1', [session.id])
      expect(rows).toEqual([{ message_id: done?.id }])
    })

    it('words owed and the second request also fails: an error, never the action text in place of the answer', async () => {
      const { session } = await studySession()
      t.model.next([seek('1:05'), completed()])
      t.model.next([{ type: 'throw', error: new AppError('ai_request_failed', 'O modelo não respondeu.') }])
      const { events } = await turn(session.id, { text: 'por que authorization vem depois?', positionMs: 150_000 })
      expect(ofType(events, 'error')[0]).toMatchObject({ code: 'ai_request_failed', retryable: true })
      expect(ofType(events, 'answer.delta').map((e) => e.delta).join('')).not.toContain('Vale rever')
    })
  })

  describe('the model proposes, the user authorizes (dogfood RC, ADR-022)', () => {
    const seek = (time: string, auto: boolean) => ({ type: 'tool_call' as const, callId: `s-${time}-${auto}`, name: 'seek_video', arguments: JSON.stringify({ time, reason: 'o trecho', auto }) })
    const mark = (title: string) => ({ type: 'tool_call' as const, callId: `m-${title}`, name: 'create_marker', arguments: JSON.stringify({ type: 'concept', title, time: null }) })
    const said = (text: string) => ({ type: 'text_delta' as const, delta: text })
    type Traced = { toolProposed: string; effect: string | null; toolExecuted: boolean; reason?: string; shownAs?: string }
    const toolsOf = (events: Awaited<ReturnType<typeof turn>>['events']) => (ofType(events, 'answer.done')[0]?.message.metadata as { tools?: Traced[] }).tools ?? []
    const moves = (events: Awaited<ReturnType<typeof turn>>['events']) => ofType(events, 'action').filter((e) => e.action.type === 'seek' && e.action.auto)
    const markers = async (sessionId: string) => (await t.db.query('SELECT 1 FROM timeline_markers WHERE session_id = $1', [sessionId])).rows.length

    it('A. "vai para 2:24": the video moves there, even when the model only suggested it', async () => {
      const { session } = await studySession()
      t.model.next([said('Indo para roles.'), seek('2:24', false), completed()])
      const { events } = await turn(session.id, { text: 'vai para 2:24', positionMs: 30_000 })
      expect(moves(events)).toMatchObject([{ action: { ms: 144_000, auto: true } }])
      expect(toolsOf(events)).toEqual([{ toolProposed: 'seek_video', effect: 'player_control', toolExecuted: true, ms: 144_000 }])
    })

    it('B. "onde ele explica authorization?": a reference, never a move', async () => {
      const { session } = await studySession()
      t.model.next([said('Ele explica em [2:00].'), seek('2:00', true), completed()])
      const { events } = await turn(session.id, { text: 'onde ele explica authorization?', positionMs: 300_000 })
      expect(moves(events)).toHaveLength(0)
      expect(ofType(events, 'action')).toMatchObject([{ action: { type: 'seek', ms: 120_000, auto: false } }])
      expect(toolsOf(events)).toEqual([{ toolProposed: 'seek_video', effect: 'player_control', toolExecuted: false, reason: 'not_user_authorized', shownAs: 'suggestion', ms: 120_000 }])
      const done = ofType(events, 'answer.done')[0]?.message
      expect(done?.text).toBe('Ele explica em [2:00].')
      expect(done?.metadata.references).toEqual([{ type: 'video_timestamp', startMs: 120_000 }])
    })

    it('C. "não entendi essa parte": no seek, whatever the model set', async () => {
      const { session } = await studySession()
      t.model.next([said('Roles agrupam permissões.'), seek('2:24', true), completed()])
      const { events } = await turn(session.id, { text: 'não entendi essa parte', positionMs: 150_000 })
      expect(moves(events)).toHaveLength(0)
      expect(toolsOf(events)[0]).toMatchObject({ toolExecuted: false, reason: 'not_user_authorized' })
    })

    it('D. "marca isso": the marker is placed', async () => {
      const { session } = await studySession()
      t.model.next([mark('Roles'), completed()])
      const { events } = await turn(session.id, { text: 'marca isso', positionMs: 150_000 })
      expect(await markers(session.id)).toBe(1)
      expect(toolsOf(events)).toEqual([{ toolProposed: 'create_marker', effect: 'user_state_write', toolExecuted: true, ms: 150_000 }])
    })

    it('E. "isso parece errado": no marker, and the answer is untouched', async () => {
      const { session } = await studySession()
      t.model.next([said('Parece, mas o vídeo diz que roles vêm antes.'), mark('Roles contestados'), completed()])
      const { events } = await turn(session.id, { text: 'isso parece errado', positionMs: 150_000 })
      expect(await markers(session.id)).toBe(0)
      expect(ofType(events, 'action')).toHaveLength(0)
      expect(ofType(events, 'answer.done')[0]?.message.text).toBe('Parece, mas o vídeo diz que roles vêm antes.')
      expect(toolsOf(events)).toEqual([{ toolProposed: 'create_marker', effect: 'user_state_write', toolExecuted: false, reason: 'not_user_authorized' }])
    })

    it('a marker nobody asked for is placed only with proactive markers turned on in Settings', async () => {
      const { session } = await studySession()
      await inject('PATCH', '/v1/settings', { study: { proactiveSuggestions: true } })
      t.model.next([said('Conceito-chave.'), mark('RBAC'), completed()])
      await turn(session.id, { text: 'isso parece errado', positionMs: 150_000 })
      expect(await markers(session.id)).toBe(1)
    })

    it('F. "volta e me explica": the video moves and the words come', async () => {
      const { session } = await studySession()
      t.model.next([seek('2:24', false), completed()])
      t.model.next([said('Aqui ele define roles como grupos de permissões.'), completed()])
      const { events } = await turn(session.id, { text: 'volta e me explica', positionMs: 180_000 })
      expect(moves(events)).toMatchObject([{ action: { ms: 144_000, auto: true } }])
      const done = ofType(events, 'answer.done')[0]?.message
      expect(done?.text).toBe('Aqui ele define roles como grupos de permissões.')
      expect(done?.metadata).toMatchObject({ contract: { navigate: true, answer: true, continued: true } })
    })

    it('a navigation request moves the video once; any other proposed moment is a suggestion', async () => {
      const { session } = await studySession()
      t.model.next([said('Voltando.'), seek('2:24', true), seek('1:05', true), completed()])
      const { events } = await turn(session.id, { text: 'volta pro começo da parte de roles', positionMs: 200_000 })
      expect(moves(events)).toMatchObject([{ action: { ms: 144_000 } }])
      expect(toolsOf(events)[1]).toMatchObject({ toolExecuted: false, reason: 'one_move_per_turn', shownAs: 'suggestion' })
    })

    it('G. what the reflection cites never moves the player: after the answer, no action', async () => {
      const { session } = await studySession()
      t.model.onStructured((request) =>
        request.schemaName === 'thread_reflection'
          ? {
              thread_action: 'continue',
              thread_title: 'Roles',
              thread_summary: 'Roles e permissões.',
              hypotheses: [{ action: 'create', ref: null, statement: 'Roles agrupam permissões por função no sistema.', confidence: null, note: '', evidence: [{ source: 'video_transcript', ref: '2:28', quote: 'Authorization decides access using roles' }] }],
              open_questions: [],
              memories: [],
            }
          : {},
      )
      const { events } = await turn(session.id, { text: 'acho que roles agrupam permissões por função', positionMs: 150_000 })
      const doneAt = events.findIndex((e) => e.type === 'answer.done')
      expect(ofType(events, 'hypothesis.saved')).toHaveLength(1)
      expect(events.slice(doneAt).some((e) => e.type === 'action')).toBe(false)
      // Structured calls (reflection, relation, summary) carry no tools at all.
      expect(t.model.structuredRequests.every((r) => !('tools' in r))).toBe(true)
    })

    it('H. the text-only request after a tool call cannot act again', async () => {
      const { session } = await studySession()
      t.model.next([seek('2:24', false), completed()])
      t.model.next([said('Roles agrupam permissões.'), mark('Roles'), seek('1:05', true), completed()])
      const { events } = await turn(session.id, { text: 'o que são roles?', positionMs: 150_000 })
      expect(await markers(session.id)).toBe(0)
      expect(moves(events)).toHaveLength(0)
      expect(ofType(events, 'action')).toHaveLength(1)
      expect(toolsOf(events).slice(1)).toEqual([
        { toolProposed: 'create_marker', effect: null, toolExecuted: false, reason: 'text_only_continuation' },
        { toolProposed: 'seek_video', effect: null, toolExecuted: false, reason: 'text_only_continuation' },
      ])
      expect(ofType(events, 'answer.done')[0]?.message.text).toBe('Roles agrupam permissões.')
    })

    it('I. only a refused tool call and no words: the answer still comes, nothing runs', async () => {
      const { session } = await studySession()
      t.model.next([mark('Errado'), completed()])
      t.model.next([said('O vídeo diz outra coisa em [2:28].'), completed()])
      const { events } = await turn(session.id, { text: 'isso parece errado', positionMs: 150_000 })
      expect(ofType(events, 'error')).toHaveLength(0)
      expect(ofType(events, 'answer.done')[0]?.message.text).toBe('O vídeo diz outra coisa em [2:28].')
      expect(await markers(session.id)).toBe(0)
      expect(t.model.requests[1]?.input.at(-1)?.content).toContain('not carried out')
    })
  })

  it('keeps the question when the model fails, and retries without duplicating it (§65)', async () => {
    const { session } = await studySession()
    t.model.next([{ type: 'text_delta', delta: 'Parcial' }, { type: 'throw', error: new AppError('ai_request_failed', 'O modelo não respondeu.') }])
    const failed = await turn(session.id, { text: 'por que isso importa?', positionMs: 150_000 })
    const error = ofType(failed.events, 'error')[0]
    expect(error).toMatchObject({ type: 'error', code: 'ai_request_failed', retryable: true })

    let messages = await listMessages(t.db, session.id)
    expect(messages.map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'error'],
    ])

    const retried = await turn(session.id, { text: 'por que isso importa?', positionMs: 150_000, retryOfMessageId: error?.userMessageId })
    expect(retried.events.some((e) => e.type === 'answer.done')).toBe(true)
    messages = await listMessages(t.db, session.id)
    expect(messages.map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'complete'],
    ])
  })

  it('records latency telemetry for each turn (§32, §55)', async () => {
    const { session } = await studySession()
    await turn(session.id, { text: 'o que ele quis dizer?', positionMs: 150_000 })
    const { rows } = await t.db.query<{ name: string }>('SELECT name FROM telemetry_events ORDER BY name')
    expect(rows.map((r) => r.name)).toEqual(
      expect.arrayContaining(['companion.first_token', 'companion.retrieval', 'companion.turn_completed', 'retrieval.local']),
    )
  })

  it('lists the conversation', async () => {
    const { session } = await studySession()
    await turn(session.id, { text: 'o que é RBAC?', positionMs: 150_000 })
    const res = await inject('GET', `/v1/sessions/${session.id}/messages`)
    expect(res.json().map((m: { role: string }) => m.role)).toEqual(['user', 'assistant'])
  })

  it('rejects unknown retry targets before opening the stream', async () => {
    const { session } = await studySession()
    const res = await inject('POST', `/v1/sessions/${session.id}/turns`, {
      text: 'x',
      positionMs: 0,
      retryOfMessageId: '00000000-0000-4000-8000-00000000abcd',
    })
    expect(res.statusCode).toBe(404)
    expect(res.headers['content-type']).toMatch(/application\/json/)
  })

  it('cancels mid-stream, keeping the partial answer as cancelled', async () => {
    const { session } = await studySession()
    t.model.next([{ type: 'text_delta', delta: 'Começando' }, { type: 'wait', ms: 200 }, { type: 'text_delta', delta: ' tarde' }, completed()])
    const abort = new AbortController()
    const events: { type: string }[] = []
    const video = await getVideo(t.db, session.videoId)
    if (!video) throw new Error('video missing')
    await runTurn(
      { db: t.db, embeddings: t.embeddings, model: t.model, structured: null, memory: t.app.lens.memory, reflections: t.app.lens.reflections, ai: loadAiConfig(t.env), log: t.app.log },
      {
        userId: session.userId,
        session,
        video,
        request: { text: 'explica', positionMs: 150_000, inputMode: 'text' },
        settings: await getSettings(t.db, session.userId),
        retryOf: null,
      },
      (event) => {
        events.push(event)
        // Cancel while the model is mid-answer (not on a timer that can fire before it starts).
        if (event.type === 'answer.delta') abort.abort()
      },
      abort.signal,
    )
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'cancelled', retryable: false })
    const messages = await listMessages(t.db, session.id)
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', status: 'cancelled', text: 'Começando' })
  })
})

describe('without an API key', () => {
  let noKey: TestContext
  beforeAll(async () => {
    noKey = await createTestContext({ model: null })
  })
  afterAll(async () => {
    await noKey.close()
  })

  it('answers 503 ai_not_configured as JSON, not a broken stream', async () => {
    await noKey.reset()
    noKey.youtube.add('NOKEYVIDEO1', {})
    const video = (await noKey.app.inject({ method: 'POST', url: '/v1/videos', headers: clientHeaders, payload: { url: 'https://youtu.be/NOKEYVIDEO1' } })).json()
    await noKey.app.lens.ingestion.idle()
    const session = (await noKey.app.inject({ method: 'POST', url: '/v1/sessions', headers: clientHeaders, payload: { videoId: video.id } })).json()
    const res = await noKey.app.inject({
      method: 'POST',
      url: `/v1/sessions/${session.id}/turns`,
      headers: clientHeaders,
      payload: { text: 'oi', positionMs: 0 },
    })
    expect(res.statusCode).toBe(503)
    expect(res.json().error.code).toBe('ai_not_configured')
  })
})
