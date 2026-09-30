import type { Queryable } from '../../db/pool'
import { citedSpan, citedTimestamps, coverage, QUOTE_MATCH, quotable, words } from '../memory/evidence'

/**
 * Grounding of what the live answer says the video said (Etapa 2 revalidation: the answer
 * presented an invented quote as "O que Karpathy diz em [40:05]"). ADR-017 already keeps
 * such a claim out of memory; this keeps it from being shown as fact. An explicit
 * attribution to the video that carries a timestamp or a quote is checked against the
 * transcript with the same measure ADR-017 uses for evidence. A refuted attribution is
 * reworded as an interpretation, or its sentence is dropped. Nothing else in the answer changes.
 */
export interface GroundingContext {
  language: 'pt-BR' | 'en'
  /** Channel or speaker name ("Andrej Karpathy"): "Karpathy diz" attributes to the video. */
  speaker: string | null
  /** Transcript text between two timestamps, window padding included (ADR-017 lookup). */
  transcriptBetween: (fromMs: number, toMs: number) => Promise<string>
  /** Every word the video's transcript uses, to tell whether a claim can be compared with it. */
  transcriptVocabulary: () => Promise<ReadonlySet<string>>
  /** The transcript the model was shown this turn, for a quote cited without a timestamp. */
  seenTranscript: string
  /** What the user wrote in this exchange: the answer repeating it is not the video. */
  userTexts: readonly string[]
  /**
   * Other videos the answer may speak about (Etapa 3.2): a sentence that names one is checked
   * against that video's transcript, never against the current one's.
   */
  otherVideos?: readonly OtherVideoSource[]
}

export interface OtherVideoSource {
  /** How the answer names the video once its times are unlinked ("“makemore”"): not a quote. */
  label: string
  names: (sentence: string) => boolean
  transcriptBetween: (fromMs: number, toMs: number) => Promise<string>
  transcriptVocabulary: () => Promise<ReadonlySet<string>>
  /** What the model was shown of that video this turn. */
  seenTranscript: string
}

export type AttributionVerdict = 'verified' | 'refuted' | 'unverifiable'

export interface AttributionCheck {
  sentence: string
  verdict: AttributionVerdict
  reason: string
  /** What the sentence became: unchanged, reworded, or null when dropped. */
  result: string | null
}

const WORD = String.raw`[\p{L}\d]`
const bounded = (alternatives: string) => String.raw`(?<!${WORD})(?:${alternatives})(?!${WORD})`

const SOURCE = String.raw`v[íi]deos?|transcri[çc][ãa]o|transcript|aula|palestra|trecho|professora?|palestrante|apresentadora?|autora?|instrutora?|narradora?|lecturer|speaker|instructor|presenter|author|narrator`
const PRONOUN = String.raw`ele|ela|he|she`
const VERB = String.raw`diz|disse|dizia|dizendo|fala|falou|falava|falando|afirm\p{L}*|explic\p{L}*|mencion\p{L}*|mostr\p{L}*|coment\p{L}*|argument\p{L}*|cita|citou|citando|defin(?:e|iu|indo)|descrev\p{L}*|destac\p{L}*|ressalt\p{L}*|enfatiz\p{L}*|ilustr\p{L}*|conclu\p{L}*|sugere|sugeriu|says|said|saying|explain\p{L}*|mention\p{L}*|states|stated|shows|showed|notes|noted|argues|argued|describes|described|puts it|points out|pointed out`
const PREPOSITION = String.raw`segundo|conforme|de acordo com|nas palavras d[eoa]s?|according to`
const LOCATIVE = String.raw`n[oa]\s+(?:pr[óo]pri[oa]\s+)?(?:v[íi]deo|transcri[çc][ãa]o|aula|palestra)|in the (?:video|transcript|lecture)`
const STAMP = String.raw`\[?(?:\d{1,2}:)?\d{1,3}:\d{2}\]?(?:\s*(?:[-–—]|a|to|até)\s*\[?(?:\d{1,2}:)?\d{1,3}:\d{2}\]?)?`
const AT_STAMP = String.raw`(?:(?:em|no|na|at|in|de)\s+)?${STAMP}`
const QUOTE = /["“]([^"”]+)["”]/gu
const LINKED_STAMP = /\[(?:\d{1,2}:)?\d{1,3}:\d{2}/

/** "uma possível interpretação é que …": the claim stays, the video no longer vouches for it. */
const NEUTRAL_LEAD = { 'pt-BR': 'uma possível interpretação é que', en: 'one possible reading is that' } as const

/** A claim needs this share of its words in the video's own vocabulary to be comparable at all. */
const COMPARABLE_SHARE = 0.5
const MIN_CLAIM_WORDS = 3

function speakerNames(speaker: string | null): string[] {
  return (speaker ?? '')
    .split(/[^\p{L}\d]+/u)
    .filter((name) => name.length >= 4)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
}

function patterns(context: GroundingContext) {
  const speakers = speakerNames(context.speaker)
  const source = [SOURCE, ...speakers].join('|')
  const who = String.raw`(?:(?:o|a|the)\s+)?(?:pr[óo]pri[oa]\s+)?(?:${bounded(`${source}|${PRONOUN}`)})`
  return {
    /** "o vídeo … diz", "Karpathy explica", "ele fala em [43:30]" (a pronoun only right before its verb). */
    sourceSays: new RegExp(String.raw`${bounded(source)}[^.!?]{0,40}?${bounded(VERB)}|${bounded(PRONOUN)}\s+(?:\p{L}+\s+)?${bounded(VERB)}`, 'iu'),
    byPreposition: new RegExp(String.raw`${bounded(PREPOSITION)}\s+(?:(?:o|a|the)\s+)?${bounded(source)}`, 'iu'),
    locative: new RegExp(bounded(LOCATIVE), 'iu'),
    /** "Como o vídeo diz em [40:05], X" */
    leadingPreposition: new RegExp(
      String.raw`^(?<lead>(?:\p{L}+,\s+)?)(?:como|conforme|segundo|de acordo com|according to|as)\s+${who}(?:${STAMP}|[^,:]){0,60}?[,:]\s+(?<claim>.+)$`,
      'iu',
    ),
    /** "No vídeo, em [43:14], Karpathy explica que X", "O professor disse em 40:05 que X" */
    sourceThat: new RegExp(
      String.raw`^(?<lead>(?:\p{L}+,\s+)?)(?:${bounded(LOCATIVE)}(?:\s*,?\s*${AT_STAMP})?\s*,?\s*)?(?:${AT_STAMP}\s*,?\s*)?${who}(?:\s*,?\s*${AT_STAMP}\s*,?)?\s+(?:\p{L}+\s+)?${bounded(VERB)}(?:\s+\p{L}+mente)?(?:\s*,?\s*${AT_STAMP})?\s*,?\s+(?:que|that)\s+(?<claim>.+)$`,
      'iu',
    ),
    /** Everything that only says who spoke, removed before comparing what was said. */
    cues: new RegExp(
      [bounded(LOCATIVE), bounded(PREPOSITION), bounded(`${source}|${PRONOUN}`), bounded(VERB), STAMP, bounded('que|that|como|em|no|na|at|in')].join('|'),
      'giu',
    ),
  }
}

type Patterns = ReturnType<typeof patterns>

function isAttribution(sentence: string, p: Patterns): boolean {
  return p.locative.test(sentence) || p.sourceSays.test(sentence) || p.byPreposition.test(sentence)
}

async function check(sentence: string, context: GroundingContext, p: Patterns, vocabulary: () => Promise<ReadonlySet<string>>) {
  const quotes = [...sentence.matchAll(QUOTE)].map((m) => m[1] ?? '').filter(quotable)
  const stamps = citedTimestamps(sentence)
  let texts: string[]
  if (stamps.length > 0) {
    const span = citedSpan(sentence)
    const windows = span ? [span] : stamps.map((ms) => ({ fromMs: ms, toMs: ms }))
    texts = await Promise.all(windows.map((w) => context.transcriptBetween(w.fromMs, w.toMs)))
    if (texts.every((text) => words(text).size === 0)) return { verdict: 'refuted' as const, reason: 'no transcript at the cited moment' }
  } else {
    texts = [context.seenTranscript]
  }
  const said = (claim: string) => texts.some((text) => coverage(claim, text) >= QUOTE_MATCH)

  if (quotes.length > 0) {
    return quotes.every(said)
      ? { verdict: 'verified' as const, reason: 'quote found in the transcript' }
      : { verdict: 'refuted' as const, reason: 'quoted words are not in the transcript there' }
  }
  const claim = sentence.replace(QUOTE, ' $1 ').replace(p.cues, ' ')
  const claimWords = words(claim)
  if (claimWords.size < MIN_CLAIM_WORDS) return { verdict: 'unverifiable' as const, reason: 'no claim to check' }
  if (said(claim)) return { verdict: 'verified' as const, reason: 'paraphrase matches the transcript' }
  if (context.userTexts.some((text) => coverage(claim, text) >= QUOTE_MATCH)) {
    return { verdict: 'refuted' as const, reason: "repeats the user's words, not the transcript" }
  }
  const vocab = await vocabulary()
  const comparable = [...claimWords].filter((word) => vocab.has(word)).length / claimWords.size >= COMPARABLE_SHARE
  return comparable
    ? { verdict: 'refuted' as const, reason: 'not in the transcript there' }
    : { verdict: 'unverifiable' as const, reason: 'cannot be compared with the transcript (another language?)' }
}

/** The attribution reworded as an interpretation, or null when that cannot be done safely. */
function neutralize(body: string, context: GroundingContext, p: Patterns): string | null {
  const match = p.leadingPreposition.exec(body) ?? p.sourceThat.exec(body)
  const claim = match?.groups?.claim?.trim()
  // A bare quote has no conceptual part to keep once it is no longer the video's.
  if (!match || !claim || /^[*_]*["“]/u.test(claim)) return null
  const lead = match.groups?.lead ?? ''
  const neutral = NEUTRAL_LEAD[context.language]
  return `${lead}${lead ? neutral : neutral.charAt(0).toUpperCase() + neutral.slice(1)} ${claim}`
}

/** Sentence spans of one line; each span but the first keeps the whitespace before it. */
function sentenceSpans(line: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = []
  let start = 0
  for (const match of line.matchAll(/[.!?…]+["”'’*_)\]]*(?=\s|$)/gu)) {
    const end = match.index + match[0].length
    spans.push({ start, end })
    start = end
  }
  if (line.slice(start).trim() !== '') spans.push({ start, end: line.length })
  return spans
}

/** A list marker or a short label opening the line ("- ", "**Evidência:** "), kept as is. */
const LINE_PREFIX = /^(\s*(?:[-*+]\s+|\d+\.\s+)?(?:\*\*[^*\n]{1,40}\*\*:?\s+|[\p{L} ]{1,30}:\s+)?)/u

export async function groundVideoAttributions(text: string, context: GroundingContext): Promise<{ text: string; checks: AttributionCheck[] }> {
  const p = patterns(context)
  let vocabularyPromise: Promise<ReadonlySet<string>> | null = null
  const vocabulary = () => (vocabularyPromise ??= context.transcriptVocabulary())
  const others = (context.otherVideos ?? []).map((source) => {
    let promise: Promise<ReadonlySet<string>> | null = null
    return {
      source,
      context: { ...context, transcriptBetween: source.transcriptBetween, seenTranscript: source.seenTranscript },
      vocabulary: () => (promise ??= source.transcriptVocabulary()),
    }
  })
  const checks: AttributionCheck[] = []
  const lines = text.split('\n')
  let fenced = false
  let changed = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced
    if (fenced || /^\s*\|/.test(line)) continue

    const prefix = LINE_PREFIX.exec(line)?.[1] ?? ''
    const content = line.slice(prefix.length)
    let rebuilt = ''
    let lineChanged = false
    for (const span of sentenceSpans(content)) {
      const piece = content.slice(span.start, span.end)
      const body = piece.trim()
      // The name of another video, as the app writes it, is not a quote.
      const plain = others.reduce((text, o) => text.split(o.source.label).join(' '), body)
      const inScope = isAttribution(body, p) && (citedTimestamps(plain).length > 0 || [...plain.matchAll(QUOTE)].some((m) => quotable(m[1] ?? '')))
      if (!inScope) {
        rebuilt += piece
        continue
      }
      // A sentence about another studied video is held to that video's transcript. A bracketed
      // time is a link into the current video, so such a sentence stays with the current one.
      const other = LINKED_STAMP.test(body) ? undefined : others.find((o) => o.source.names(body))
      const { verdict, reason } = other ? await check(plain, other.context, p, other.vocabulary) : await check(plain, context, p, vocabulary)
      if (verdict !== 'refuted') {
        checks.push({ sentence: body, verdict, reason, result: body })
        rebuilt += piece
        continue
      }
      const result = neutralize(body, context, p)
      checks.push({ sentence: body, verdict, reason, result })
      lineChanged = true
      if (result !== null) rebuilt += piece.slice(0, piece.length - piece.trimStart().length) + result
    }
    if (!lineChanged) continue
    changed = true
    const rest = rebuilt.trim()
    // A line left with only its list marker or label goes away entirely.
    lines[i] = rest === '' ? '\u0000' : prefix + rest
  }

  if (!changed) return { text, checks }
  const joined = lines.filter((line) => line !== '\u0000').join('\n').replace(/\n{3,}/g, '\n\n').trim()
  // The whole answer was the unfounded attribution: say so rather than show nothing.
  return { text: joined === '' ? NOT_FOUND[context.language] : joined, checks }
}

const NOT_FOUND = {
  'pt-BR': 'Não encontrei isso na transcrição do vídeo.',
  en: "I could not find that in the video's transcript.",
} as const

/** The whole transcript's vocabulary, for the comparability check. */
export function transcriptVocabulary(db: Queryable, videoId: string): () => Promise<ReadonlySet<string>> {
  return async () => {
    const { rows } = await db.query<{ text: string | null }>(
      "SELECT string_agg(text, ' ') AS text FROM transcript_segments WHERE video_id = $1",
      [videoId],
    )
    return words(rows[0]?.text ?? '')
  }
}
