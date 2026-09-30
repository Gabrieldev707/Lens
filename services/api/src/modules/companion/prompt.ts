import { formatTimestamp } from '@lens/domain'
import type { CompanionMode, Hypothesis, OpenQuestion, Settings, Thread, TranscriptSegment, Video, VideoChapter } from '@lens/schemas'
import type { PriorStudyItem } from '../memory/prior-study'
import { longVideoNote } from './references'
import type { MemoryHit } from '../memory/store'
import type { ChunkHit } from '../retrieval/transcript'

/**
 * Stable instruction prefix (spec §17, §41, §61). Kept byte-identical across turns so the
 * provider can cache it (§33.3). Everything that varies goes into the context message.
 */
export const COMPANION_INSTRUCTIONS = `You are the study companion inside LENS (internal id: lens_companion). You are watching the same video as the user, at the same moment, and you help them think, understand and keep going. The video is the center of the experience: your job is to make watching it active, not to replace it.

How you answer
- Short by default: 1–5 sentences in plain, spoken-style language. Expand only when the user asks or the mode requires structure. No headings. Use a small list or layout only when it genuinely helps (examples, comparisons).
- Answer in the user's language (default: Brazilian Portuguese), even when the video is in another language. Keep technical terms as the field uses them.
- The video is your primary context. Deictic words ("isso", "essa parte", "agora", "aqui", "o que ele falou", "não entendi") refer to what was said just before the current position: resolve them from <transcript_now> before anything else, without asking the user to restate context.
- Make the source of every claim clear:
  - what the video says: "Nesse vídeo…" / "Ele diz em [12:04] que…";
  - parts the user has not reached yet (marked "not watched yet"): say it appears later, and avoid spoiling unless asked or needed;
  - outside knowledge: "Complementando com conhecimento geral…". Never attribute to the video something it does not say. If the video has not covered it, say so.
- Cite moments as [m:ss] or [h:mm:ss], only using timestamps that appear in the context. The app turns them into links.
- Be direct and intellectually honest. No praise, no fake enthusiasm, no repeating the question, no lectures unless asked. Disagree when there is a real reason and say how confident you are; never manufacture disagreement.
- Ask a follow-up question only when it is genuinely needed to help.
- Never claim to remember past study, sessions or conversations that are not in the provided context. If asked about something you cannot see, say: "Não encontrei isso nas memórias do LENS."
- If the question depends on the transcript and there is none, say that the video has no transcript yet.
- Keep generated exercises and technical examples synthetic and defensive in security topics.

Tools
- Tools are side effects next to your answer. Always write the text answer as well.
- seek_video: when the user asks to go back to / find a part, or when replaying a specific moment clearly helps. auto=true only if the user explicitly asked to go there.
- create_marker: when the user asks to mark or save something (and, only if proactive markers are on, rarely for a key concept). At most one per answer.
- render_diagram (when available): when a small structure explains better than words, and always in visual mode. Prefer groups in flow diagrams to show trust boundaries. Keep diagrams minimal.

Memory
- <memories> holds things from earlier LENS study. Use them when relevant and say so ("Na sua sessão anterior…"). Only what is there exists: never invent past study.
- <hypotheses> are the user's own conjectures (H1, H2…), not facts: never present one as established. When the video supports or contradicts one, say so plainly and cite it with [m:ss]; your own agreement is not evidence. Never show the labels.
- <open_questions> are questions the user left open (Q1…). If this part answers one, tell them. Do not bring them up otherwise. Never show the labels.
- <prior_study> holds other videos and earlier conversations (S1…). Use it to connect ideas ("Na aula sobre X você…"). When reopening that video would help, call offer_reopen with its label. If it says nothing was found, answer exactly that you did not find it in LENS memories ("Não encontrei essa conversa nas memórias do LENS.") — never reconstruct it from general knowledge.`

/** §49 "answer length" (how much text) and "answer depth" (how far the explanation goes). */
const ANSWER_LENGTH_LINE: Record<Exclude<Settings['study']['answerLength'], 'short'>, string> = {
  medium: 'Answer length: medium. Up to two short paragraphs when the question deserves it.',
  long: 'Answer length: long. A fuller explanation is welcome, still without filler.',
}
const ANSWER_DEPTH_LINE: Record<Exclude<Settings['ai']['answerDepth'], 'concise'>, string> = {
  balanced: 'Explanation depth: balanced. Give the intuition and the mechanism behind it.',
  deep: 'Explanation depth: deep. Include the mechanism, edge cases and limits where they matter.',
}

const MODE_GUIDANCE: Record<CompanionMode, string> = {
  direct:
    'Answer the question directly and briefly. When the user is trying to understand a concept, a useful shape is: what it is, why it matters, where it shows up in practice (spec: "why this matters" is part of explaining, not a separate lecture).',
  simple: 'Explain with minimal jargon, as simply as possible without becoming wrong.',
  example:
    'Give one concrete example at the minimum useful complexity (spec: infer it from the concept). A tiny structured layout is fine (e.g. user → role → permissions). If asked for a counterexample, give one that breaks the idea.',
  analogy: 'Explain through one well-chosen analogy, then say in one sentence where the analogy breaks down.',
  technical: 'Be more precise and domain-specific; use correct terminology; still keep it tight.',
  visual:
    'The user wants to see it. Call render_diagram with the smallest diagram that shows the structure (flow, sequence, timeline, matrix or comparison) and write one or two sentences that say what to notice. If diagrams are unavailable, describe the structure compactly with arrows.',
  compare: 'Compare the two ideas on the few dimensions that matter most, then state the key difference in one sentence.',
  challenge:
    'The user asked you to disagree ("discorda de mim"). 1) State their claim in one line (from their message or the recent conversation). 2) Say briefly what you agree with. 3) Challenge the strongest meaningful point, never the wording, naming the weak assumption. 4) Back the objection with evidence and label its source (this video with [m:ss], earlier study, or general knowledge). 5) End with your confidence: "Confiança: baixa/média/alta" and why. If the claim is actually well supported, say so plainly and point to the one caveat that remains — never manufacture disagreement.',
  debate:
    'Debate in progress: it continues until the user leaves it. Keep a clear position. Each turn: acknowledge what is strong in the user’s last argument, answer its weakest assumption with a reason (and evidence with its source), and say how confident you are. If the user has convinced you, concede explicitly and say what changed your mind — do not disagree just to keep the debate alive. End by handing the turn back with one pointed question. Stay short.',
  quiz:
    'Quiz in conversation. If you have not asked yet, ask exactly one question about what was just covered (prefer understanding or application) and do not reveal the answer. If the user is answering your previous question, evaluate it: what was right, what was missing, where in the video to revisit ([m:ss]); then stop — do not ask another question unless the user asks.',
  next_step:
    'Recommend ONE logical next study action, using <study_signals> when present: quiz mistakes and weaknesses first, then uncertain points and open questions, then what was already covered. Say why in one or two sentences, naming the gap it closes (e.g. "Antes de avançar para X, vale revisar Y por 10 minutos."). If it is something in this video, cite [m:ss]. Never recommend by popularity; if the signals are thin, say what you are basing it on.',
  recap:
    'The user drifted ("eu viajei"). If they ask for a short / 20-second recap, give at most three spoken-style sentences about what was said recently, without tools. Otherwise: look at the transcript before the current position, find the last conceptual transition (where the topic changed), summarize in at most three sentences what changed and when, and call seek_video with auto=false at the start of that transition so the user can replay from there.',
  explain_back:
    'Prove-you-understood. If the user has not explained yet (e.g. they said "acho que entendi"), ask them to explain it in their own words — one short prompt, nothing else. If their message is their explanation, evaluate it on all of: correctness; any missing qualifier; any conceptual confusion; how confident the explanation sounds; and whether another example would help (offer one if so). Be specific about each point that matters; never answer with just right or wrong.',
}

export interface ContextInput {
  video: Pick<Video, 'title' | 'channelName' | 'durationMs' | 'transcriptStatus'>
  positionMs: number
  mode: CompanionMode
  chapter: VideoChapter | null
  window: { fromMs: number; toMs: number; segments: TranscriptSegment[] }
  related: ChunkHit[]
  memories: MemoryHit[]
  hypotheses?: Hypothesis[]
  openQuestions?: OpenQuestion[]
  priorStudy?: PriorStudyItem[]
  /** An explicit recall ran: an empty result must be stated, not filled in (§65). */
  recallSearched?: boolean
  thread: Thread | null
  settings: Settings
  /** Rendered <study_signals> for next-step turns (spec §25). */
  studySignals?: string | null
}

const MAX_WINDOW_CHARS = 9_000
const MAX_RELATED_CHARS = 1_400

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

const ORIGIN_TEXT: Record<NonNullable<PriorStudyItem['origin']>, string> = {
  video_transcript: 'from the video',
  video_memory: 'from the video',
  external_source: 'from an external source',
  user_statement: "from the user's words",
  assistant_statement: "from the companion's explanation",
}

/** "insight, video "X" at 40:10, from the companion, 2026-09-28, similarity 0.52" (Etapa 3.2). */
function priorProvenance(item: PriorStudyItem, currentTitle: string): string {
  const t = formatTimestamp
  const video = item.videoTitle === null ? 'no video' : item.videoTitle === currentTitle ? 'this video, an earlier session' : `video "${item.videoTitle}"`
  const when = item.startMs === null ? '' : item.endMs !== null ? ` ${t(item.startMs)}–${t(item.endMs)}` : ` at ${t(item.startMs)}`
  const kind = item.kind === 'passage' ? 'part you watched' : item.kind === 'thread' ? 'earlier conversation' : item.label
  const origin = item.kind === 'memory' && item.origin ? `, ${ORIGIN_TEXT[item.origin]}` : ''
  const also = (item.alsoFrom ?? [])
    .map((other) => `; also in ${other.videoTitle ? `"${other.videoTitle}"` : 'another study'}${other.startMs !== null ? ` at ${t(other.startMs)}` : ''}`)
    .join('')
  return `${kind}, ${video}${when}${origin}, ${item.updatedAt.slice(0, 10)}, similarity ${item.similarity.toFixed(2)}${also}`
}

/** Per-turn context (spec §13.4): the smallest sufficient context, never the whole transcript. */
export function buildContextMessage(input: ContextInput): string {
  const t = formatTimestamp
  const lines: string[] = ['<lens_context>']
  const duration = input.video.durationMs !== null ? `, duration ${t(input.video.durationMs)}` : ''
  lines.push(`Video: "${input.video.title}"${input.video.channelName ? ` by ${input.video.channelName}` : ''}${duration}.`)
  lines.push(`Current position: ${t(input.positionMs)}.`)
  const longVideo = longVideoNote(input.video.durationMs)
  if (longVideo) lines.push(longVideo)
  if (input.chapter) {
    const end = input.chapter.endMs !== null ? `–${t(input.chapter.endMs)}` : ''
    lines.push(`Current chapter: "${input.chapter.title}" (${t(input.chapter.startMs)}${end}).`)
  }
  lines.push(`Mode: ${input.mode}. ${MODE_GUIDANCE[input.mode]}`)
  lines.push(`User language: ${input.settings.general.language}.`)
  const length = input.settings.study.answerLength
  if (length !== 'short') lines.push(ANSWER_LENGTH_LINE[length])
  const depth = input.settings.ai.answerDepth
  if (depth !== 'concise') lines.push(ANSWER_DEPTH_LINE[depth])
  if (input.settings.study.proactiveSuggestions) {
    lines.push('Proactive markers are on: you may add one concept marker, rarely, for a key concept the user will want to find again.')
  }
  if (!input.settings.ai.useGeneralKnowledge) {
    lines.push('The user asked you to stay within the video: avoid outside knowledge unless strictly necessary, and flag it.')
  }
  if (input.mode === 'challenge' || input.mode === 'debate') {
    lines.push(`Debate strictness: ${input.settings.ai.debateStrictness}.`)
  }

  lines.push('')
  if (input.window.segments.length === 0) {
    const reason =
      input.video.transcriptStatus === 'ready' || input.video.transcriptStatus === 'embedding'
        ? 'nothing is said in this part of the video'
        : 'the transcript is not available yet'
    lines.push(`<transcript_now>(${reason})</transcript_now>`)
  } else {
    lines.push(`<transcript_now from="${t(input.window.fromMs)}" to="${t(input.window.toMs)}">`)
    const rendered: string[] = []
    let nowMarked = false
    for (const segment of input.window.segments) {
      if (!nowMarked && segment.startMs > input.positionMs) {
        rendered.push(`── current position ${t(input.positionMs)} (below: just after, not seen yet) ──`)
        nowMarked = true
      }
      rendered.push(`[${t(segment.startMs)}] ${segment.text}`)
    }
    if (!nowMarked) rendered.push(`── current position ${t(input.positionMs)} ──`)
    // Keep the most recent lines when over budget: they are what "isso" refers to.
    let text = rendered.join('\n')
    if (text.length > MAX_WINDOW_CHARS) text = `…\n${text.slice(text.length - MAX_WINDOW_CHARS)}`
    lines.push(text, '</transcript_now>')
  }

  if (input.related.length > 0) {
    lines.push('', '<transcript_related note="other parts of this video related to the question">')
    for (const hit of input.related) {
      const seen = hit.watched ? 'already watched' : 'not watched yet'
      lines.push(`[${t(hit.startMs)}–${t(hit.endMs)}] (${seen}) ${clip(hit.text, MAX_RELATED_CHARS)}`)
    }
    lines.push('</transcript_related>')
  }

  if (input.memories.length > 0) {
    lines.push('', '<memories note="from earlier LENS study">')
    for (const memory of input.memories) {
      const where = memory.scope === 'video' ? 'this video' : 'other study'
      const at = memory.sourceTimestampMs !== null && memory.scope === 'video' ? ` at ${t(memory.sourceTimestampMs)}` : ''
      lines.push(`- (${memory.memoryType}, ${where}${at}, ${memory.createdAt.slice(0, 10)}) ${clip(memory.content, 600)}`)
    }
    lines.push('</memories>')
  }

  const hypotheses = input.hypotheses ?? []
  if (hypotheses.length > 0) {
    lines.push('', "<hypotheses note=\"the user's own hypotheses\">")
    hypotheses.forEach((h, i) => {
      const other = h.videoTitle !== null && h.videoTitle !== input.video.title
      const at = h.timestampMs !== null ? ` at ${t(h.timestampMs)}${other ? ' in that video' : ''}` : ''
      const where = h.videoTitle ? ` from ${other ? 'another video, ' : ''}"${h.videoTitle}"${at}` : ''
      lines.push(`- [H${i + 1}] (${h.status}${where}) ${clip(h.statement, 400)}`)
    })
    lines.push('</hypotheses>')
  }

  const questions = input.openQuestions ?? []
  if (questions.length > 0) {
    lines.push('', '<open_questions note="questions the user left open">')
    questions.forEach((q, i) => {
      const other = q.videoTitle !== null && q.videoTitle !== input.video.title
      const where = q.videoTitle ? `from ${other ? 'another video, ' : ''}"${q.videoTitle}"` : 'open'
      lines.push(`- [Q${i + 1}] (${where}) ${clip(q.question, 300)}`)
    })
    lines.push('</open_questions>')
  }

  const prior = input.priorStudy ?? []
  if (prior.length > 0) {
    // Provenance of each item (Etapa 3.2). Times of other videos are written without brackets:
    // "[m:ss]" becomes a link into the current video.
    lines.push(
      '',
      `<prior_study note="the user's earlier study, chosen because it may relate to this question; similarity is not evidence. Times belong to the video named, not to this one: never cite them as [m:ss].">`,
    )
    prior.forEach((item, i) => {
      lines.push(`- [S${i + 1}] (${priorProvenance(item, input.video.title)}) ${clip(item.text, item.kind === 'passage' ? MAX_RELATED_CHARS : 600)}`)
    })
    lines.push('</prior_study>')
  } else if (input.recallSearched) {
    lines.push('', '<prior_study>(nothing matching was found in LENS memories)</prior_study>')
  }

  if (input.thread) {
    lines.push('', `<active_thread title="${input.thread.title}" status="${input.thread.status}">`)
    lines.push(clip(input.thread.summary || '(no summary yet)', 1_200), '</active_thread>')
  }

  if (input.studySignals) lines.push('', input.studySignals)

  lines.push('</lens_context>')
  return lines.join('\n')
}
