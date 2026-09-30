import { coverage } from '../memory/evidence'

/**
 * Deriving an insight's title from the last answer, instantly and without a model call
 * (spec §6.4 "salva como insight"). Etapa 2 showed the naive first sentence fails: it kept
 * markdown and, after a debate, was the user's own (wrong) claim restated by the companion.
 */

/** Plain text from the companion's light markdown. */
export function plainText(markdown: string): string {
  return markdown
    .split('\n')
    .filter((line) => !/^\s*\|/.test(line) && !/^\s*[-|: ]+\s*$/.test(line)) // tables
    .map((line) =>
      line
        .replace(/^\s{0,3}#{1,6}\s+/, '') // headings
        .replace(/^\s*[-*•]\s+/, '') // bullets
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // links
        .replace(/(\*\*|__|\*|_|`)/g, ''),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** A short label opening a line ("O ponto fraco que desafio: …") and the rest of it. */
const LABELED = /^([^:\n]{2,48}):\s+(.+)$/
/** Parts of an answer that carry the takeaway, by the labels LENS's own modes ask for. */
const TAKEAWAY_LABEL = /desafi|ponto fraco|obje[çc]|conclus|resumo|resumindo|na pr[aá]tica|em suma|takeaway|a ideia|principal/i
/** Parts that restate the user or hedge, never the insight. */
const SKIP_LABEL = /alega[çc][aã]o|sua (tese|afirma)|concordo|confian[çc]a|evid[eê]ncia/i

const MIN_SENTENCE = 20
const RESTATES = 0.6

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= MIN_SENTENCE)
}

export function insightTitle(answer: string, question: string | null): string | null {
  const restates = (sentence: string) =>
    question !== null && (coverage(sentence, question) >= RESTATES || coverage(question, sentence) >= RESTATES)
  const lines = plainText(answer)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)

  const preferred: string[] = []
  const others: string[] = []
  for (const line of lines) {
    const labeled = LABELED.exec(line)
    const label = labeled?.[1] ?? ''
    const body = labeled?.[2] ?? line
    if (labeled && SKIP_LABEL.test(label)) continue
    const candidates = sentences(body).filter((s) => !restates(s))
    if (labeled && TAKEAWAY_LABEL.test(label)) preferred.push(...candidates)
    else others.push(...candidates)
  }
  return preferred[0] ?? others[0] ?? null
}
