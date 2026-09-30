import { extractTimestampRefs, resolveMode, turnContract, type TurnContract } from '@lens/domain'
import type {
  Hypothesis,
  Message,
  MessageAction,
  MessageMetadata,
  OpenQuestion,
  Settings,
  StudyConnection,
  StudySession,
  TelemetryEvent,
  Thread,
  TurnEvent,
  TurnRequestSchema,
  Video,
} from '@lens/schemas'
import type { FastifyBaseLogger } from 'fastify'
import type { z } from 'zod'
import type { CompanionModel, ModelRequest, StructuredModel } from '../../ai/companion-model'
import type { EmbeddingProvider } from '../../ai/embeddings'
import { estimateCostUsd, MAX_OUTPUT_TOKENS_BY_MODE, REASONING_BY_MODE, type AiConfig, type TokenUsage } from '../../config/ai'
import type { Db } from '../../db/pool'
import { AppError } from '../../lib/errors'
import { placeAssistantMarker } from '../markers/repository'
import { applyMemoryReflection, embedThread, type MemoryChanges } from '../memory/apply-reflection'
import { hypothesesByIds } from '../memory/hypotheses'
import { openQuestionsByIds } from '../memory/open-questions'
import { transcriptLookup } from '../memory/evidence'
import type { PriorStudyItem } from '../memory/prior-study'
import { judgeRelation, type RelationInput } from '../memory/relation'
import type { MemoryStore } from '../memory/store'
import {
  deleteFailedReplies,
  finishMessage,
  getSession,
  getThread,
  insertMessage,
  lastAssistantMessage,
  mergeMessageMetadata,
  setSessionMode,
  updatePosition,
} from '../sessions/repository'
import { recordEvents } from '../telemetry/repository'
import { crossConnections, markUsed, namesVideo, shortTitle, unlinkForeignTimestamps } from './connections'
import { mentionedMoments, unlinkUnshownShortRefs } from './references'
import { conversationContinuity, gatherContext, historyToModelMessages, otherVideoPassages, retrievedPassages, type GatheredContext } from './context'
import { groundVideoAttributions, transcriptVocabulary, type GroundingContext } from './grounding'
import { evidenceMemories } from './selection'
import { stripKnownLabels } from './labels'
import { buildContextMessage, COMPANION_INSTRUCTIONS } from './prompt'
import { gatherStudySignals, renderStudySignals } from './signals'
import { applyReflection, reflectOnTurn } from './reflection'
import {
  actionsDoneNote,
  CREATE_MARKER_TOOL,
  fallbackTextForActions,
  interpretDiagram,
  interpretMarker,
  interpretReopen,
  interpretSeek,
  OFFER_REOPEN_TOOL,
  RENDER_DIAGRAM_TOOL,
  SEEK_VIDEO_TOOL,
  gateSeek,
  mayKeep,
  type ToolCall,
  type ToolSource,
  type ToolTrace,
} from './tools'
import type { SessionReflections } from './reflection-queue'

export interface TurnDeps {
  db: Db
  embeddings: EmbeddingProvider | null
  model: CompanionModel
  /** Post-turn reflection; skipped when null. */
  structured: StructuredModel | null
  memory: MemoryStore
  /** One reflection at a time per session, in turn order (dogfood RC). */
  reflections: SessionReflections
  ai: AiConfig
  log: FastifyBaseLogger
}

export interface TurnInput {
  userId: string
  session: StudySession
  video: Video
  request: z.output<typeof TurnRequestSchema>
  settings: Settings
  /** Set when retrying: the original user message, already validated. */
  retryOf: Message | null
}

/** §49 "answer length" sets verbosity and the output budget; depth only shapes the prompt. */
/** At most this many earlier messages are caught up by one reflection. */
const MAX_CATCH_UP = 8

const VERBOSITY: Record<Settings['study']['answerLength'], ModelRequest['verbosity']> = {
  short: 'low',
  medium: 'medium',
  long: 'high',
}
const OUTPUT_BUDGET: Record<Settings['study']['answerLength'], number> = { short: 1, medium: 1.3, long: 1.8 }

/**
 * One companion turn (spec §13.2): persist the question, retrieve context, stream the
 * answer, execute narrow tools, persist the answer with its metadata, record latency.
 */
export async function runTurn(
  deps: TurnDeps,
  input: TurnInput,
  emit: (event: TurnEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const started = performance.now()
  const { session, video, request } = input
  const previous = input.retryOf ? null : await lastAssistantMessage(deps.db, session.id)
  const resolved = resolveMode({
    explicit: request.mode ?? input.retryOf?.mode ?? undefined,
    text: request.text,
    previous: previous ? { mode: previous.mode, text: previous.text } : null,
  })
  const { mode, deictic, recall } = resolved

  // The question is saved before any model call, so a failure never loses it (§65).
  let userMessage: Message
  if (input.retryOf) {
    await deleteFailedReplies(deps.db, input.retryOf.id)
    userMessage = input.retryOf
  } else {
    userMessage = await insertMessage(deps.db, {
      sessionId: session.id,
      threadId: session.activeThreadId,
      role: 'user',
      text: request.text,
      videoTimestampMs: request.positionMs,
      inputMode: request.inputMode,
      mode,
      ...(request.image ? { metadata: { image: request.image } } : {}),
    })
  }
  const positionMs = userMessage.videoTimestampMs ?? request.positionMs
  await Promise.all([
    updatePosition(deps.db, input.userId, session.id, positionMs),
    setSessionMode(deps.db, session.id, mode),
  ])
  emit({ type: 'turn.started', userMessage, mode, deictic })

  const context = await gatherContext(deps, {
    userId: input.userId,
    sessionId: session.id,
    videoId: video.id,
    activeThreadId: session.activeThreadId,
    positionMs,
    text: userMessage.text,
    deictic,
    recall,
    currentMessageId: userMessage.id,
    // Spec §27: "inspect recent playback interval" — drift can span several minutes.
    windowBeforeMs: mode === 'recap' ? 300_000 : 120_000,
    // The previous turn's reflection may still be running: its state is not in the database yet (dogfood RC).
    reflectionPending: deps.reflections.pending(session.id),
  })
  const studySignals = mode === 'next_step' ? renderStudySignals(await gatherStudySignals(deps.db, input.userId, video.id)) : null
  const retrievalMs = Math.round(context.timings.totalMs)
  emit({
    type: 'context.ready',
    retrievalMs,
    window: { fromMs: context.window.fromMs, toMs: context.window.toMs },
    related: context.related.map((hit) => ({ startMs: hit.startMs, endMs: hit.endMs, watched: hit.watched })),
    chapter: context.chapter?.title ?? null,
  })

  // The user can turn memory off (spec §49 "memory enabled"): nothing is read or written.
  const memoryEnabled = input.settings.ai.memoryEnabled
  const assistant = await insertMessage(deps.db, {
    sessionId: session.id,
    threadId: session.activeThreadId,
    role: 'assistant',
    text: '',
    videoTimestampMs: positionMs,
    mode,
    status: 'streaming',
    replyToId: userMessage.id,
  })

  const modelRequest: ModelRequest = {
    model: deps.ai.models.companion,
    instructions: COMPANION_INSTRUCTIONS,
    input: [
      ...historyToModelMessages(context.history),
      {
        role: 'developer',
        content: buildContextMessage({
          video,
          positionMs,
          mode,
          chapter: context.chapter,
          window: context.window,
          related: context.related,
          ...(memoryEnabled
            ? {
                memories: context.memories,
                hypotheses: context.hypotheses,
                openQuestions: context.openQuestions,
                priorStudy: context.priorStudy,
                recallSearched: context.recallSearched,
              }
            : { memories: [] }),
          thread: context.thread,
          settings: input.settings,
          studySignals,
        }),
      },
      {
        role: 'user',
        content: userMessage.metadata.image
          ? `${userMessage.text}\n\nA imagem anexada foi enviada pelo usuário; descreva o que ela mostra sem atribuí-la ao vídeo.`
          : userMessage.text,
        ...(userMessage.metadata.image ? { image: userMessage.metadata.image } : {}),
      },
    ],
    tools: [
      SEEK_VIDEO_TOOL,
      CREATE_MARKER_TOOL,
      ...(input.settings.ai.visualExplanations ? [RENDER_DIAGRAM_TOOL] : []),
      ...(memoryEnabled && context.priorStudy.some((p) => p.scope === 'cross_video') ? [OFFER_REOPEN_TOOL] : []),
    ],
    reasoningEffort: REASONING_BY_MODE[mode],
    verbosity: VERBOSITY[input.settings.study.answerLength],
    maxOutputTokens: Math.round(MAX_OUTPUT_TOKENS_BY_MODE[mode] * OUTPUT_BUDGET[input.settings.study.answerLength]),
    promptCacheKey: `lens:${session.id}`,
  }

  // What the user finally sees (and what is stored) passes through presentation: internal
  // labels named, unfounded attributions to the video reworded. The streamed deltas are
  // replaced by this text in `answer.done`.
  const language = input.settings.general.language
  const labels = memoryEnabled ? shownLabels(context) : new Set<string>()
  // What came from other videos' study (Etapa 3.2): times of those videos must not become links
  // into this one, and sentences about them are held to their own transcripts.
  const connections = memoryEnabled ? await crossConnections(deps.db, context, video.id) : []
  const currentSpans = [
    { startMs: context.window.fromMs, endMs: context.window.toMs },
    ...context.related.map((hit) => ({ startMs: hit.startMs, endMs: hit.endMs })),
    ...context.memories.flatMap((m) => (m.sourceVideoId === video.id && m.sourceTimestampMs !== null ? [{ startMs: m.sourceTimestampMs, endMs: m.sourceTimestampMs }] : [])),
    ...[...context.hypotheses, ...context.openQuestions].flatMap((item) =>
      item.videoId === video.id && item.timestampMs !== null ? [{ startMs: item.timestampMs, endMs: item.timestampMs }] : [],
    ),
  ]
  const otherVideos = [...new Map(connections.map((c) => [c.videoId, c])).values()].map((c) => ({
    label: `“${shortTitle(c.title)}”`,
    names: (sentence: string) => namesVideo(sentence, c.title, video.title),
    transcriptBetween: transcriptLookup(deps.db, c.videoId),
    transcriptVocabulary: transcriptVocabulary(deps.db, c.videoId),
    seenTranscript: connections.filter((other) => other.videoId === c.videoId).map((other) => other.text).join(' '),
  }))
  const cited = new Set<number>()
  const grounding: GroundingContext = {
    language,
    speaker: video.channelName,
    transcriptBetween: transcriptLookup(deps.db, video.id),
    transcriptVocabulary: transcriptVocabulary(deps.db, video.id),
    seenTranscript: [...context.window.segments.map((s) => s.text), ...context.related.map((hit) => hit.text)].join(' '),
    userTexts: [...context.history.filter((m) => m.role === 'user').map((m) => m.text), userMessage.text],
    otherVideos,
  }
  // What the turn showed or the user mentioned: a short reference in a long video must match one (Etapa 3.3).
  const shownMoments = [
    ...currentSpans,
    ...(context.chapter ? [{ startMs: context.chapter.startMs, endMs: context.chapter.endMs ?? context.chapter.startMs }] : []),
    ...mentionedMoments(grounding.userTexts),
    ...context.history.flatMap((m) => (m.metadata.references ?? []).map((r) => ({ startMs: r.startMs, endMs: r.endMs ?? r.startMs }))),
  ]
  const unlinkedShort: string[] = []
  const present = async (raw: string): Promise<string> => {
    const unlinked = unlinkForeignTimestamps(stripKnownLabels(raw, labels, language), connections, { spans: currentSpans }, language)
    for (const index of unlinked.cited) cited.add(index)
    const short = unlinkUnshownShortRefs(unlinked.text, video, shownMoments)
    unlinkedShort.push(...short.unlinked)
    if (short.unlinked.length > 0) deps.log.info({ references: short.unlinked }, 'short time reference in a long video matches nothing shown; left as text')
    const named = short.text
    try {
      const grounded = await groundVideoAttributions(named, grounding)
      const refuted = grounded.checks.filter((check) => check.verdict === 'refuted')
      if (refuted.length > 0) deps.log.info({ attributions: refuted }, 'attribution to the video not found in the transcript; reworded')
      return grounded.text
    } catch (error) {
      deps.log.warn({ err: error }, 'attribution grounding failed; answer kept with labels named')
      return named
    }
  }

  let text = ''
  let ttftMs: number | null = null
  let usage: TokenUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }
  let truncated = false
  const actions: MessageAction[] = []

  // What the user asked for decides whether an action alone answers them (pre-dogfood), and which
  // proposed actions may run (dogfood RC, ADR-022): the model proposes, the user's words authorize.
  const contract = turnContract(userMessage.text)
  const tools: ToolTrace[] = []
  let moved = false
  const consume = async (request: ModelRequest, source: ToolSource) => {
    for await (const event of deps.model.stream(request, signal)) {
      if (event.type === 'text_delta') {
        ttftMs ??= Math.round(performance.now() - started)
        text += event.delta
        emit({ type: 'answer.delta', messageId: assistant.id, delta: event.delta })
      } else if (event.type === 'tool_call') {
        const { action, trace } = await executeTool(deps, input, event, { positionMs, assistantId: assistant.id, priorStudy: context.priorStudy, source, contract, moved })
        tools.push(trace)
        if (action) {
          if (action.type === 'seek' && action.auto) moved = true
          actions.push(action)
          emit({ type: 'action', messageId: assistant.id, action })
        }
        if (!trace.toolExecuted) deps.log.info({ tool: event.name, reason: trace.reason, shownAs: trace.shownAs, detail: trace.detail }, 'proposed tool call not executed')
      } else {
        // A turn can take a second request (below): its tokens are part of the turn's cost.
        usage = addUsage(usage, event.usage)
        truncated = event.truncated
      }
    }
  }

  let continued = false
  // Stage timing (Etapa 3.1): everything before this point delays the first token.
  const requestSentMs = Math.round(performance.now() - started)
  try {
    await consume(modelRequest, 'answer')
    // No words came back. A model that calls a tool hands the turn back, waiting for the tool's
    // result; its proposals may also have been invalid or not authorized. When the user is owed
    // words, or nothing at all was done, it is asked once more, text only, told what was done
    // (pre-dogfood; §65 graceful degradation). Nothing it proposes then is executed.
    const refused = tools.filter((trace) => !trace.toolExecuted && !trace.shownAs).length
    if (text.trim() === '' && tools.length > 0 && (actions.length === 0 || contract.answer)) {
      continued = true
      deps.log.info({ actions: actions.map((a) => a.type), refused }, 'no words in the answer; asking for them, text only')
      await consume({ ...modelRequest, tools: [], input: [...modelRequest.input, { role: 'developer', content: actionsDoneNote(actions, refused) }] }, 'continuation')
      if (text.trim() === '') throw new AppError('ai_request_failed', actions.length > 0 ? 'O modelo fez a ação, mas não respondeu. Tente de novo.' : 'O modelo não retornou uma resposta. Tente de novo.')
    }
    // Only an action was asked for: saying what was done is the whole reply.
    if (text.trim() === '' && actions.length > 0) {
      text = fallbackTextForActions(actions)
      emit({ type: 'answer.delta', messageId: assistant.id, delta: text })
    }
    if (text.trim() === '') throw new AppError('ai_request_failed', 'O modelo não retornou uma resposta. Tente de novo.')
  } catch (error) {
    const cancelled = signal.aborted
    const appError = error instanceof AppError ? error : null
    const code = cancelled ? 'cancelled' : (appError?.code ?? 'ai_request_failed')
    const message = cancelled ? 'Resposta interrompida.' : (appError?.message ?? 'O modelo não respondeu. Tente de novo.')
    // Provider refusals are expected failures, but their details (status, code, parameter) must
    // reach the local log: they are how a misconfigured model id shows up.
    if (!cancelled) deps.log[appError ? 'warn' : 'error']({ err: error }, 'companion turn failed')
    await finishMessage(deps.db, assistant.id, {
      text: text.trim() === '' ? text : await present(text),
      status: cancelled ? 'cancelled' : 'error',
      metadata: { actions, error: { code, message } },
    })
    emit({ type: 'error', code, message, retryable: !cancelled && (appError?.retryable ?? true), userMessageId: userMessage.id })
    await recordTimings(deps, input, [{ name: cancelled ? 'companion.turn_cancelled' : 'companion.turn_failed', props: { mode, code } }])
    return
  }

  text = await present(text)
  const totalMs = Math.round(performance.now() - started)
  const references = uniqueReferences(text, video.durationMs)
  // What the reflection may cite: the chosen parts of the video, and only memories whose
  // provenance could ever count as evidence (ADR-017). Traced with the context selection.
  const pool = memoryEnabled ? evidenceMemories(context.memories) : { usable: [], discarded: [] }
  const metadata: MessageMetadata = {
    references,
    actions,
    retrieval: {
      ...context.trace,
      evidence: {
        passages: context.related.map((hit) => ({ startMs: hit.startMs, endMs: hit.endMs, similarity: Math.round(hit.similarity * 1000) / 1000 })),
        memories: pool.usable.map((memory) => memory.id),
        discarded: pool.discarded,
        otherVideos: context.priorStudy
          .filter((p) => p.kind === 'passage' && p.scope === 'cross_video')
          .map((p) => ({ videoId: p.videoId, startMs: p.startMs, endMs: p.endMs, similarity: Math.round(p.similarity * 1000) / 1000 })),
      },
    },
    model: deps.ai.models.companion,
    usage,
    costUsd: estimateCostUsd(deps.ai.models.companion, usage, deps.ai.pricing),
    latency: { retrievalMs, ttftMs, totalMs },
    // What the user's words asked for, and whether the answer had to be asked for after an action.
    contract: { ...contract, ...(continued ? { continued: true } : {}) },
    // Every tool call the model proposed, and whether it ran (dogfood RC): toolProposed, toolExecuted, reason.
    ...(tools.length > 0 ? { tools } : {}),
    ...(truncated ? { truncated: true } : {}),
    ...(connections.length > 0 ? { connections: markUsed(text, connections, { cited, actions, currentTitle: video.title }) } : {}),
    ...(unlinkedShort.length > 0 ? { unlinkedReferences: unlinkedShort } : {}),
  }
  const finalMessage = await finishMessage(deps.db, assistant.id, { text, status: 'complete', metadata })
  // The reflection takes its place in the session's queue before the user sees the answer (dogfood
  // RC): a follow-up sent right away is answered at once, but its own reflection comes after this one.
  const ticket = deps.structured ? deps.reflections.enqueue(session.id) : null
  emit({ type: 'answer.done', message: finalMessage })

  // Off the critical path (ADR-005): the user already has the answer. Not tied to the
  // request's abort signal, so the thread stays consistent even if the client leaves.
  const structured = deps.structured
  if (structured && ticket) await ticket.run(async () => {
    const reflectStarted = performance.now()
    try {
      // Every earlier reflection of this session has settled: the database is the authority now.
      // The thread may have changed (renamed, or a new one) since this turn gathered its context,
      // and what is in play is read again: a question resolved meanwhile is not resolved twice.
      const threadNow = await activeThread(deps.db, input.userId, session.id)
      const inPlay = memoryEnabled
        ? { ...(await inPlayNow(deps.db, input.userId, { session, userMessage, context })), memories: pool.usable }
        : { hypotheses: [], openQuestions: [], memories: [] }
      // Exchanges no reflection processed yet (an earlier one failed) are caught up here, so
      // a failure delays the thread summary instead of losing part of the conversation.
      const pending = await deps.db.query<{ id: string }>(
        `SELECT id FROM messages WHERE session_id = $1 AND reflected_at IS NULL AND status = 'complete' AND id <> ALL($2::uuid[])`,
        [session.id, [userMessage.id, finalMessage.id]],
      )
      const pendingIds = new Set(pending.rows.map((row) => row.id))
      const unreflected = context.history.filter((m) => pendingIds.has(m.id)).slice(-MAX_CATCH_UP)
      const earlier = unreflected.length > 4 ? unreflected : context.history.slice(-4)
      const recent = [...earlier, userMessage, finalMessage]
      const retrieved = await retrievedPassages(deps.db, video.id, context.related)
      // Parts of other videos go to the reflection labeled with their video; a quote from one is
      // verified against that video (ADR-017, Etapa 3.2).
      const others = memoryEnabled ? await otherVideoPassages(deps.db, context.priorStudy) : []
      const { reflection, usage: reflectionUsage } = await reflectOnTurn(
        { model: structured, ai: deps.ai },
        { session, videoTitle: video.title, chapter: context.chapter, thread: threadNow, recent, transcript: context.window.segments, retrieved, otherVideos: others, ...inPlay },
      )
      const reflectionMs = performance.now() - reflectStarted
      const persistStarted = performance.now()
      const linked = [...new Set([...unreflected.map((m) => m.id), userMessage.id, finalMessage.id])]
      const thread = await applyReflection(deps.db, session, threadNow, reflection, linked)
      emit({ type: 'thread.updated', thread })
      await embedThread(deps, thread).catch((error: unknown) => deps.log.warn({ err: error }, 'thread embedding failed'))

      const telemetry: TelemetryEvent[] = []
      let relationMs = 0
      if (memoryEnabled) {
        const userTexts = recent.filter((m) => m.role === 'user').map((m) => m.text)
        // The relation check (Etapa 3.3) runs here, after the answer: the user never waits for it.
        const relation = { judge: (check: RelationInput) => judgeRelation({ model: structured, ai: deps.ai }, check), model: deps.ai.models.relation }
        const changes = await applyMemoryReflection({ ...deps, relation }, { session, positionMs, threadId: thread.id, userText: userMessage.text }, reflection, { ...inPlay, userTexts, otherVideos: others })
        for (const { hypothesis, change } of changes.hypotheses) emit({ type: 'hypothesis.saved', hypothesis, change })
        for (const { question, change } of changes.questions) emit({ type: 'question.saved', question, change })
        for (const { memory, merged } of changes.memories) emit({ type: 'memory.saved', memory, merged })
        for (const check of changes.checks) {
          relationMs += check.ms ?? 0
          if (check.cached || !check.usage) continue
          telemetry.push({
            name: 'companion.evidence_relation',
            durationMs: check.ms ?? 0,
            props: {
              model: check.model,
              relation: check.relation,
              justified: check.justified,
              inputTokens: check.usage.inputTokens,
              cachedInputTokens: check.usage.cachedInputTokens,
              outputTokens: check.usage.outputTokens,
              ...(check.usage.reasoningTokens === undefined ? {} : { reasoningTokens: check.usage.reasoningTokens }),
            },
          })
        }
        // What the reflection did with other studies, and every relation verdict, join the answer's trace.
        const connections = await reflectionConnections(deps.db, finalMessage.metadata.connections ?? [], changes, video.id)
        const patch: Record<string, unknown> = {}
        // What the reflection proposed for hypotheses and what each check said: "nothing changed" is auditable.
        const proposals = reflection.hypotheses.map((h) => ({ action: h.action, ref: h.ref, evidence: h.evidence.map((e) => ({ source: e.source, ref: e.ref })) }))
        if (proposals.length > 0 || changes.checks.length > 0 || changes.questionDecisions.length > 0) {
          patch.reflection = {
            proposals,
            evidenceChecks: changes.checks.map(traceCheck),
            // Every question the reflection wanted to open, and whether it was new, a duplicate or reopened.
            ...(changes.questionDecisions.length > 0 ? { questions: changes.questionDecisions } : {}),
          }
        }
        if (connections) patch.connections = connections
        if (Object.keys(patch).length > 0) await mergeMessageMetadata(deps.db, finalMessage.id, patch)
        if (connections) emit({ type: 'connections.updated', messageId: finalMessage.id, connections })
      }
      // Its tokens are part of the turn's cost (spec §33): recorded with its duration.
      await recordTimings(deps, input, [
        {
          name: 'companion.reflection',
          durationMs: reflectionMs,
          props: {
            model: deps.ai.models.reflection,
            inputTokens: reflectionUsage.inputTokens,
            cachedInputTokens: reflectionUsage.cachedInputTokens,
            outputTokens: reflectionUsage.outputTokens,
            ...(reflectionUsage.reasoningTokens === undefined ? {} : { reasoningTokens: reflectionUsage.reasoningTokens }),
          },
        },
        ...telemetry,
        { name: 'memory.persistence', durationMs: performance.now() - persistStarted - relationMs },
      ])
    } catch (error) {
      deps.log.warn({ err: error }, 'reflection failed; thread left unchanged')
      emit({ type: 'thread.stale' })
    }
  })

  emit({ type: 'turn.completed', messageId: finalMessage.id, latency: { retrievalMs, ttftMs, totalMs } })

  const timings: TelemetryEvent[] = [
    { name: 'companion.retrieval', durationMs: retrievalMs, props: { mode, deictic, related: context.related.length } },
    { name: 'companion.turn_completed', durationMs: totalMs, props: { mode, inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, outputTokens: usage.outputTokens } },
  ]
  if (ttftMs !== null) timings.push({ name: 'companion.first_token', durationMs: ttftMs, props: { mode } })
  if (context.timings.embeddingMs !== null) timings.push({ name: 'retrieval.query_embedding', durationMs: context.timings.embeddingMs })
  if (context.timings.vectorMs !== null) timings.push({ name: 'retrieval.vector_query', durationMs: context.timings.vectorMs })
  if (context.timings.currentVideoMs !== null) timings.push({ name: 'retrieval.current_video', durationMs: context.timings.currentVideoMs })
  if (context.timings.crossVideoMs !== null) {
    timings.push({
      name: 'retrieval.cross_video',
      durationMs: context.timings.crossVideoMs,
      props: { selected: context.trace.selected.filter((item) => item.scope === 'cross_video').length },
    })
  }
  if (context.timings.selectionMs !== null) timings.push({ name: 'retrieval.selection', durationMs: context.timings.selectionMs })
  timings.push({ name: 'companion.request_sent', durationMs: requestSentMs, props: { mode } })
  timings.push({ name: 'retrieval.local', durationMs: context.timings.localMs })
  await recordTimings(deps, input, timings)
}

/**
 * One proposed tool call (spec §60, dogfood RC): validated, then put through the execution gate
 * (ADR-022) before anything runs. Invalid or unknown calls never run; a text-only request never
 * runs anything; the video moves and the timeline changes only when the user's words asked for it.
 */
async function executeTool(
  deps: TurnDeps,
  input: TurnInput,
  call: ToolCall,
  at: { positionMs: number; assistantId: string; priorStudy: readonly PriorStudyItem[]; source: ToolSource; contract: TurnContract; moved: boolean },
): Promise<{ action: MessageAction | null; trace: ToolTrace }> {
  const refused = (effect: ToolTrace['effect'], reason: NonNullable<ToolTrace['reason']>, detail?: string) => ({
    action: null,
    trace: { toolProposed: call.name, effect, toolExecuted: false, reason, ...(detail ? { detail } : {}) },
  })
  if (at.source === 'continuation') return refused(null, 'text_only_continuation')
  const context = { durationMs: input.video.durationMs, positionMs: at.positionMs }
  if (call.name === SEEK_VIDEO_TOOL.name) {
    const parsed = interpretSeek(call, context)
    if (!parsed.ok || parsed.action.type !== 'seek') return refused(null, 'invalid_call', parsed.ok ? undefined : parsed.error)
    return gateSeek(parsed.action, at.contract, at.moved)
  }
  if (call.name === OFFER_REOPEN_TOOL.name) {
    const parsed = interpretReopen(call, at.priorStudy)
    return parsed.ok ? { action: parsed.action, trace: { toolProposed: call.name, effect: 'suggestion', toolExecuted: true } } : refused(null, 'invalid_call', parsed.error)
  }
  if (call.name === RENDER_DIAGRAM_TOOL.name) {
    const parsed = interpretDiagram(call)
    return parsed.ok ? { action: parsed.action, trace: { toolProposed: call.name, effect: 'read_only', toolExecuted: true } } : refused(null, 'invalid_call', parsed.error)
  }
  if (call.name === CREATE_MARKER_TOOL.name) {
    const parsed = interpretMarker(call, context)
    if (!parsed.ok) return refused(null, 'invalid_call', parsed.error)
    if (!mayKeep(at.contract, input.settings.study.proactiveSuggestions)) return refused('user_state_write', 'not_user_authorized')
    const marker = await placeAssistantMarker(deps.db, {
      sessionId: input.session.id,
      videoId: input.video.id,
      userId: input.userId,
      threadId: input.session.activeThreadId,
      messageId: at.assistantId,
      timestampMs: parsed.marker.ms,
      type: parsed.marker.type,
      title: parsed.marker.title,
      content: null,
      createdBy: 'assistant',
    })
    return {
      action: { type: 'marker', markerId: marker.id, markerType: marker.type, title: marker.title, ms: marker.timestampMs },
      trace: { toolProposed: call.name, effect: 'user_state_write', toolExecuted: true, ms: marker.timestampMs },
    }
  }
  return refused(null, 'invalid_call', `unknown tool ${call.name}`)
}

/** The session's active thread as the database has it now. */
async function activeThread(db: Db, userId: string, sessionId: string): Promise<Thread | null> {
  const current = await getSession(db, userId, sessionId)
  return current?.activeThreadId ? getThread(db, current.activeThreadId) : null
}

/**
 * What a reflection has in play, read when it runs (dogfood RC): the hypotheses and questions the
 * turn was shown, with the status they have now (a retired hypothesis or a question resolved in the
 * meantime drops out). A follow-up's conversation also gains what the previous reflection created
 * after this turn gathered its context — persisted state, never a guess.
 */
async function inPlayNow(
  db: Db,
  userId: string,
  turn: { session: StudySession; userMessage: Message; context: GatheredContext },
): Promise<{ hypotheses: Hypothesis[]; openQuestions: OpenQuestion[] }> {
  const { context } = turn
  const since = context.continuity
    ? await conversationContinuity(db, { userId, sessionId: turn.session.id, text: turn.userMessage.text, history: context.history })
    : null
  const [hypotheses, openQuestions] = await Promise.all([
    hypothesesByIds(db, userId, [...context.hypotheses, ...(since?.hypotheses ?? [])].map((h) => h.id)),
    openQuestionsByIds(db, userId, [...context.openQuestions, ...(since?.openQuestions ?? [])].map((q) => q.id)),
  ])
  return { hypotheses, openQuestions }
}

/** What the trace keeps of a relation check (Etapa 3.3). */
function traceCheck(check: MemoryChanges['checks'][number]) {
  return {
    hypothesisId: check.hypothesisId,
    action: check.action,
    source: check.evidence.source,
    videoId: check.evidence.videoId ?? null,
    ref: check.evidence.ref,
    quote: check.evidence.quote,
    subject: check.subject,
    coverage: check.coverage,
    relation: check.relation,
    rationale: check.rationale,
    confidence: Math.round(check.confidence * 100) / 100,
    justified: check.justified,
    cached: check.cached,
  }
}

/**
 * connection_used_in_reflection (Etapa 3.3): an open question of another video resolved here, or
 * its hypothesis supported or challenged here, is a connection even when the answer never named
 * the other study. Returns the answer's updated list, or null when nothing like that happened.
 */
async function reflectionConnections(
  db: Db,
  current: readonly StudyConnection[],
  changes: MemoryChanges,
  videoId: string,
): Promise<StudyConnection[] | null> {
  const outcomes: { kind: 'open_question' | 'hypothesis'; itemId: string; videoId: string; startMs: number | null; text: string; outcome: NonNullable<StudyConnection['outcome']>; resolution?: string | null }[] = []
  for (const { question, change } of changes.questions) {
    if (change === 'resolved' && question.videoId && question.videoId !== videoId) {
      outcomes.push({ kind: 'open_question', itemId: question.id, videoId: question.videoId, startMs: question.timestampMs, text: question.question, outcome: 'question_resolved', resolution: question.resolution })
    }
  }
  for (const { hypothesis, change } of changes.hypotheses) {
    if ((change === 'supported' || change === 'challenged') && hypothesis.videoId && hypothesis.videoId !== videoId) {
      outcomes.push({ kind: 'hypothesis', itemId: hypothesis.id, videoId: hypothesis.videoId, startMs: hypothesis.timestampMs, text: hypothesis.statement, outcome: change === 'supported' ? 'hypothesis_supported' : 'hypothesis_challenged' })
    }
  }
  if (outcomes.length === 0) return null
  const { rows } = await db.query<{ id: string; title: string; source_id: string }>('SELECT id, title, source_id FROM videos WHERE id = ANY($1)', [
    [...new Set(outcomes.map((o) => o.videoId))],
  ])
  const videos = new Map(rows.map((row) => [row.id, row]))
  const next = current.map((c) => ({ ...c }))
  for (const o of outcomes) {
    const detail = { usedInReflection: true, outcome: o.outcome, text: o.text, ...(o.resolution !== undefined ? { resolution: o.resolution } : {}) }
    const existing = next.find((c) => c.itemId === o.itemId)
    if (existing) {
      Object.assign(existing, detail)
      continue
    }
    const video = videos.get(o.videoId)
    if (!video) continue
    next.push({ kind: o.kind, itemId: o.itemId, videoId: o.videoId, sourceId: video.source_id, title: video.title, startMs: o.startMs, endMs: null, label: o.kind, used: false, ...detail })
  }
  return next
}

/** The labels the context message showed the model this turn (see buildContextMessage). */
function shownLabels(context: GatheredContext): Set<string> {
  return new Set([
    ...context.hypotheses.map((_, i) => `H${i + 1}`),
    ...context.openQuestions.map((_, i) => `Q${i + 1}`),
    ...context.priorStudy.map((_, i) => `S${i + 1}`),
  ])
}

function uniqueReferences(text: string, durationMs: number | null) {
  const seen = new Set<number>()
  const references: { type: 'video_timestamp'; startMs: number; endMs?: number }[] = []
  for (const ref of extractTimestampRefs(text)) {
    if (seen.has(ref.ms) || (durationMs !== null && ref.ms > durationMs)) continue
    seen.add(ref.ms)
    // A range ("[43:14–43:23]") points at its start and keeps its end (Etapa 3.1).
    references.push({ type: 'video_timestamp', startMs: ref.ms, ...(ref.endMs === null ? {} : { endMs: ref.endMs }) })
  }
  return references
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const reasoning = a.reasoningTokens === undefined && b.reasoningTokens === undefined ? {} : { reasoningTokens: (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0) }
  return { inputTokens: a.inputTokens + b.inputTokens, cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens, outputTokens: a.outputTokens + b.outputTokens, ...reasoning }
}

async function recordTimings(deps: TurnDeps, input: TurnInput, events: TelemetryEvent[]): Promise<void> {
  const withIds = events.map((event) => ({ ...event, sessionId: input.session.id, videoId: input.video.id }))
  await recordEvents(deps.db, input.userId, withIds).catch((error: unknown) =>
    deps.log.warn({ err: error }, 'failed to record telemetry'),
  )
}
