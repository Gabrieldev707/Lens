/**
 * The model sees hypotheses, open questions, prior study and memories as H1/Q1/S1/M1 so it
 * can refer to them precisely. Those labels are internal: text shown to the user names the
 * thing, never the label (Etapa 2 finding: "a discussão está em torno de H1").
 */
const LABEL_TEXT: Record<string, string> = {
  H: 'sua hipótese',
  Q: 'sua pergunta aberta',
  S: 'um estudo anterior',
  M: 'uma memória',
}

const LABEL_NOUNS = String.raw`hip[óo]teses?|perguntas?(?: abertas?)?|mem[óo]rias?|estudos?(?: anteriores?)?|hypothes[ie]s|questions?|memor(?:y|ies)|stud(?:y|ies)`

/** Possessive forms, so articles still read right: "a sua hipótese", "no seu estudo anterior". */
const LIVE_LABEL_TEXT: Record<'pt-BR' | 'en', Record<string, string>> = {
  'pt-BR': { H: 'sua hipótese', Q: 'sua pergunta aberta', S: 'seu estudo anterior', M: 'sua memória' },
  en: { H: 'your hypothesis', Q: 'your open question', S: 'your earlier study', M: 'your memory' },
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether `offset` starts a sentence: start of text or line, or after . ! ? (markdown ignored). */
function startsSentence(text: string, offset: number): boolean {
  const before = text.slice(0, offset).replace(/[ \t*_"“(]+$/u, '')
  return before === '' || /[.!?\n]$/.test(before) || /(?:^|\n)\s*(?:[-*+]|\d+\.)$/.test(before)
}

/**
 * The live answer's version (Etapa 2 revalidation: "Sua hipótese (H1)…", "sua hipótese H1:").
 * Only the labels the model was actually shown in this turn are internal; anything else that
 * looks like one ("Q1 de 2024", "chip M1", "bucket S3") is ordinary text and stays. Only the
 * label and its own brackets change; the rest of the answer is left byte for byte.
 */
export function stripKnownLabels(text: string, known: ReadonlySet<string>, language: 'pt-BR' | 'en' = 'pt-BR'): string {
  if (known.size === 0) return text
  // Labels are matched case-sensitively ("H1", never "h1"); the words around them are not.
  const label = String.raw`(?<![\p{L}\d])(${[...known].map(escapeRegExp).join('|')})(?![\p{L}\d])`
  const names = LIVE_LABEL_TEXT[language]
  const article = language === 'en' ? String.raw`((?<!\p{L})[Tt]he[ \t]+)?` : '()'
  return (
    text
      // "Sua hipótese (H1) é…": an aside, dropped with the space before it.
      .replace(new RegExp(String.raw`[ \t]*[([][ \t]*${label}[ \t]*[)\]]`, 'gu'), '')
      // "sua hipótese H1": the noun already says it.
      .replace(new RegExp(String.raw`(?<!\p{L})((?:${LABEL_NOUNS}))[ \t]+${label}`, 'giu'), (match: string, noun: string, found: string) =>
        known.has(found) ? noun : match,
      )
      // A bare label: say what it is ("the H1" would read "the your hypothesis").
      .replace(new RegExp(article + label, 'gu'), (match: string, _the: string | undefined, found: string, offset: number, whole: string) => {
        const name = names[found.charAt(0)] ?? ''
        return startsSentence(whole, offset) ? name.charAt(0).toUpperCase() + name.slice(1) : name
      })
  )
}

export function stripInternalLabels(text: string): string {
  return (
    text
      // "(H1)" or "[Q2]" as an aside: drop it.
      .replace(/[([]\s*[HQSM]\d{1,2}\s*[)\]]/g, '')
      // "hipótese H1", "pergunta Q1": keep the noun, drop the label.
      .replace(/\b(hip[óo]teses?|perguntas?(?: abertas?)?|mem[óo]rias?|estudos?(?: anteriores?)?|hypothes[ie]s|questions?|memor(?:y|ies)|stud(?:y|ies))\s+[HQSM]\d{1,2}\b/giu, '$1')
      // A bare label: say what it is.
      .replace(/\b([HQSM])\d{1,2}\b/g, (_, prefix: string) => LABEL_TEXT[prefix] ?? '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+([.,;:!?])/g, '$1')
      .trim()
  )
}
