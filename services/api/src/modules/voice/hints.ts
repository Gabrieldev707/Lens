/**
 * Transcription hints (spec §6.2): specialized terminology is passed to the transcriber as
 * `keywords`, and what the video just said as `prompt`, so "RBAC", "Kerberos" or a
 * historical name the video uses are recognized when the user says them.
 */

/** Terms the spec calls out explicitly (§6.2), plus close relatives. */
export const DOMAIN_KEYWORDS = [
  'RBAC',
  'ABAC',
  'Kerberos',
  'KDC',
  'TGT',
  'JWT',
  'OAuth',
  'SAML',
  'HNSW',
  'pgvector',
  'OWASP',
  'CVE',
  'LENS',
] as const

const MAX_KEYWORDS = 60

/**
 * Picks words that look like terminology from video text: acronyms, CamelCase or mixed
 * case, words with digits, and capitalized words that do not start a sentence.
 */
export function extractTerms(text: string): string[] {
  const terms: string[] = []
  const words = text.split(/\s+/)
  words.forEach((raw, i) => {
    const word = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    if (word.length < 2 || word.length > 32) return
    const previous = words[i - 1] ?? ''
    const sentenceStart = i === 0 || /[.!?:]$/.test(previous)
    const acronym = /^\p{Lu}{2,8}s?$/u.test(word)
    const mixedCase = /\p{Ll}\p{Lu}/u.test(word)
    const withDigits = /\p{L}/u.test(word) && /\d/.test(word)
    const properNoun = /^\p{Lu}\p{Ll}{2,}$/u.test(word) && !sentenceStart
    if (acronym || mixedCase || withDigits || properNoun) terms.push(word)
  })
  return terms
}

export function buildKeywords(sources: readonly string[]): string[] {
  const seen = new Set<string>()
  const keywords: string[] = []
  for (const term of [...DOMAIN_KEYWORDS, ...sources.flatMap(extractTerms)]) {
    const key = term.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    keywords.push(term)
    if (keywords.length >= MAX_KEYWORDS) break
  }
  return keywords
}

export function buildPrompt(videoTitle: string | null, recentTranscript: string): string {
  const recent = recentTranscript.length > 400 ? `…${recentTranscript.slice(-400)}` : recentTranscript
  const about = videoTitle ? ` enquanto assiste ao vídeo "${videoTitle}"` : ''
  return `Pergunta falada por um estudante${about}. ${recent ? `Trecho que o vídeo acabou de dizer: "${recent}"` : ''}`.trim()
}
