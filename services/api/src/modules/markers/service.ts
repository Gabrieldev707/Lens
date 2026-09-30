import { formatTimestamp } from '@lens/domain'
import type { CreateMarkerRequest, StudySession, TimelineMarker } from '@lens/schemas'
import type { Queryable } from '../../db/pool'
import type { MemoryStore } from '../memory/store'
import { listMessages } from '../sessions/repository'
import { listSegments } from '../transcripts/repository'
import { insightTitle, plainText } from './insight-title'
import { insertMarker } from './repository'

const TITLE_MAX = 90

export function shorten(text: string, max = TITLE_MAX): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  return `${cut.slice(0, lastSpace > max * 0.6 ? lastSpace : max)}…`
}

/**
 * Creates a user marker. Without a title, one is derived instantly (no model call):
 * - insight: the last exchange of the session ("salva como insight", spec §6.4);
 * - otherwise: what was being said at that moment.
 * Insights are durable learning and also become video memory (spec §40).
 */
export async function createUserMarker(
  deps: { db: Queryable; memory: MemoryStore },
  userId: string,
  session: StudySession,
  request: CreateMarkerRequest,
): Promise<TimelineMarker> {
  let title = request.title ?? null
  let content = request.content ?? null

  if (request.type === 'insight' && (!title || !content)) {
    const recent = await listMessages(deps.db, session.id, { limit: 2, onlyComplete: true })
    const answer = recent.findLast((m) => m.role === 'assistant')
    const question = recent.findLast((m) => m.role === 'user')
    if (answer) {
      const derived = insightTitle(answer.text, question?.text ?? null)
      if (derived) title ??= shorten(derived)
      const plain = plainText(answer.text)
      content ??= question ? `Pergunta: ${question.text}\n\n${plain}` : plain
    }
  }
  if (!title) {
    const around = await listSegments(deps.db, session.videoId, {
      fromMs: Math.max(0, request.timestampMs - 6_000),
      toMs: request.timestampMs,
    })
    const spoken = around.map((s) => s.text).join(' ')
    title = spoken ? shorten(spoken) : `Momento em ${formatTimestamp(request.timestampMs)}`
  }

  const marker = await insertMarker(deps.db, {
    sessionId: session.id,
    videoId: session.videoId,
    userId,
    threadId: session.activeThreadId,
    timestampMs: request.timestampMs,
    type: request.type,
    title,
    content,
    createdBy: 'user',
  })

  if (marker.type === 'insight') {
    await deps.memory.saveMemory({
      userId,
      scope: 'video',
      scopeId: session.videoId,
      memoryType: 'insight',
      content: content ? `${title}\n${content}` : title,
      importance: 0.8,
      sourceSessionId: session.id,
      sourceVideoId: session.videoId,
      sourceTimestampMs: marker.timestampMs,
    })
  }
  return marker
}
