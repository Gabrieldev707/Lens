import { formatTimestamp, normalizeUtterance, TIMESTAMP_REF_PATTERN, parseTimestamp } from '@lens/domain'
import type { Hypothesis, MessageAction, OpenQuestion, StudyConnection } from '@lens/schemas'
import type { Queryable } from '../../db/pool'
import type { PriorStudyItem } from '../memory/prior-study'

/**
 * Connections to other videos (Etapa 3.2). What the context selection brought from another
 * video's study is recorded on the answer with what the app needs to reopen it; the user sees it
 * only when the answer actually drew on it.
 */
export interface Connection extends Omit<StudyConnection, 'used' | 'usedInReflection' | 'outcome' | 'text' | 'resolution'> {
  /** What the context carried: the passage, memory, statement or question (not stored with the answer). */
  text: string
}

/** The items of other videos a turn's context carried, with the YouTube id to reopen each. */
export async function crossConnections(
  db: Queryable,
  context: { priorStudy: readonly PriorStudyItem[]; hypotheses: readonly Hypothesis[]; openQuestions: readonly OpenQuestion[] },
  videoId: string,
): Promise<Connection[]> {
  const other = (id: string | null): id is string => id !== null && id !== videoId
  const items = context.priorStudy.filter((p) => p.scope === 'cross_video' && other(p.videoId))
  const hypotheses = context.hypotheses.filter((h) => other(h.videoId))
  const questions = context.openQuestions.filter((q) => other(q.videoId))
  const ids = [...new Set([...items.map((p) => p.videoId), ...hypotheses.map((h) => h.videoId), ...questions.map((q) => q.videoId)])].filter(other)
  if (ids.length === 0) return []
  const { rows } = await db.query<{ id: string; title: string; source_id: string }>('SELECT id, title, source_id FROM videos WHERE id = ANY($1)', [ids])
  const videos = new Map(rows.map((row) => [row.id, row]))
  const connections: Connection[] = []
  const push = (videoId: string, fields: Omit<Connection, 'videoId' | 'sourceId' | 'title'>) => {
    const video = videos.get(videoId)
    if (video) connections.push({ videoId, sourceId: video.source_id, title: video.title, ...fields })
  }
  for (const p of items) {
    if (p.videoId) push(p.videoId, { kind: p.kind, itemId: p.id, startMs: p.startMs, endMs: p.endMs, label: p.label, text: p.text })
  }
  for (const h of hypotheses) if (h.videoId) push(h.videoId, { kind: 'hypothesis', itemId: h.id, startMs: h.timestampMs, endMs: null, label: 'hypothesis', text: h.statement })
  for (const q of questions) if (q.videoId) push(q.videoId, { kind: 'open_question', itemId: q.id, startMs: q.timestampMs, endMs: null, label: 'open_question', text: q.question })
  return connections
}

const STOPWORDS = new Set(['the', 'and', 'from', 'with', 'into', 'your', 'what', 'this', 'that', 'lets', 'part', 'video', 'lecture', 'intro'])

/**
 * Words that name a video and no other: in its title, not in the current video's title, and
 * either long (7+ letters: "makemore", "scratch") or an acronym ("GPT").
 */
export function titleNames(title: string, currentTitle: string): string[] {
  const current = new Set(normalizeUtterance(currentTitle).split(' '))
  const acronyms = new Set((title.match(/\b[A-Z]{2,}\d*\b/g) ?? []).map((a) => a.toLowerCase()))
  return [...new Set(normalizeUtterance(title).split(' '))].filter(
    (word) => !current.has(word) && !STOPWORDS.has(word) && (word.length >= 7 || acronyms.has(word)),
  )
}

/** Whether a text names that video (a distinctive title word, or its title as the app writes it). */
export function namesVideo(text: string, title: string, currentTitle: string): boolean {
  if (text.includes(`“${shortTitle(title)}”`)) return true
  const said = new Set(normalizeUtterance(text).split(' '))
  return titleNames(title, currentTitle).some((word) => said.has(word))
}

const TITLE_MAX = 48

export function shortTitle(title: string): string {
  if (title.length <= TITLE_MAX) return title
  const cut = title.slice(0, TITLE_MAX)
  const space = cut.lastIndexOf(' ')
  return `${cut.slice(0, space > TITLE_MAX * 0.6 ? space : TITLE_MAX).replace(/[\s:,;–-]+$/u, '')}…`
}

const SLACK_MS = 2_000
const IN_VIDEO = { 'pt-BR': 'em', en: 'in' } as const

/**
 * "[1:48:30]" links into the current video, so a time of another video written that way would
 * seek the wrong one. Times that belong to a connection, and to nothing the current video's
 * context showed, are rewritten as plain text naming their video ("1:48:30 em “makemore”").
 * Returns which connections were cited this way.
 */
export function unlinkForeignTimestamps(
  text: string,
  connections: readonly Connection[],
  current: { spans: readonly { startMs: number; endMs: number }[] },
  language: 'pt-BR' | 'en',
): { text: string; cited: Set<number> } {
  const cited = new Set<number>()
  if (connections.length === 0) return { text, cited }
  const ours = (ms: number) => current.spans.some((s) => ms >= s.startMs - SLACK_MS && ms <= s.endMs + SLACK_MS)
  const theirs = (ms: number) =>
    connections.findIndex((c) =>
      c.startMs === null ? false : c.endMs !== null ? ms >= c.startMs - SLACK_MS && ms <= c.endMs + SLACK_MS : Math.abs(ms - c.startMs) <= SLACK_MS,
    )
  const pattern = new RegExp(TIMESTAMP_REF_PATTERN.source, 'g')
  const rewritten = text.replace(pattern, (match: string, start: string, end: string | undefined) => {
    const ms = parseTimestamp(start)
    if (ms === null || ours(ms)) return match
    const index = theirs(ms)
    const connection = connections[index]
    if (!connection) return match
    cited.add(index)
    const stamp = end ? `${formatTimestamp(ms)}–${end}` : formatTimestamp(ms)
    return `${stamp} ${IN_VIDEO[language]} “${shortTitle(connection.title)}”`
  })
  return { text: rewritten, cited }
}

const OTHER_STUDY = /\b(?:outr[oa]s? (?:v[íi]deos?|aulas?|estudos?)|(?:v[íi]deo|aula|estudo|sess[ãa]o) anterior|voc[êe] (?:viu|estudou) (?:antes|anteriormente)|another (?:video|lecture|study)|(?:earlier|previous) (?:video|lecture|study|session)|you (?:saw|studied) (?:before|earlier))\b/iu

/**
 * Which connections the answer drew on: it offered to reopen that video, cited one of its times,
 * named the video, or (with a single connection) spoke of "another video / earlier study".
 */
export function markUsed(
  text: string,
  connections: readonly Connection[],
  evidence: { cited: ReadonlySet<number>; actions: readonly MessageAction[]; currentTitle: string },
): StudyConnection[] {
  const reopened = new Set(evidence.actions.flatMap((a) => (a.type === 'open_video' ? [a.videoId] : [])))
  const generic = OTHER_STUDY.test(text)
  return connections.map(({ text: _content, ...connection }, i) => ({
    ...connection,
    used:
      reopened.has(connection.videoId) ||
      evidence.cited.has(i) ||
      namesVideo(text, connection.title, evidence.currentTitle) ||
      (generic && new Set(connections.map((c) => c.videoId)).size === 1),
  }))
}
