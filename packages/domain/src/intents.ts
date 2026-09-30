/**
 * Natural-language intents (spec §3.3, §6.4, §17.2). Shared by the desktop (voice commands
 * run instantly, no round trip) and the API (companion mode routing).
 */

import { COMPANION_MODES, type CompanionMode, type MarkerType } from '@lens/schemas'

export type { CompanionMode, MarkerType }

export type LocalCommand =
  | { kind: 'pause' }
  | { kind: 'play' }
  | { kind: 'seek_relative'; deltaMs: number }
  | { kind: 'replay'; deltaMs: number }
  | { kind: 'mark'; markerType: MarkerType }
  | { kind: 'save_insight' }
  /** The structured quiz (§22), not a single question in the chat. */
  | { kind: 'start_quiz' }

export type ParsedIntent =
  | { type: 'command'; command: LocalCommand; confidence: number }
  | { type: 'companion'; mode: CompanionMode; deictic: boolean; recall: boolean; confidence: number }

/** Lowercase, accent-free, punctuation-free, single-spaced. */
export function normalizeUtterance(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const NUMBER_WORDS: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, cinco: 5, dez: 10, quinze: 15, vinte: 20, trinta: 30,
  quarenta: 40, cinquenta: 50, sessenta: 60, noventa: 90, one: 1, two: 2, five: 5, ten: 10,
  fifteen: 15, twenty: 20, thirty: 30, sixty: 60,
}

function amountToMs(amount: string | undefined, unit: string | undefined, fallbackSeconds: number): number {
  const value = amount === undefined ? fallbackSeconds : (NUMBER_WORDS[amount] ?? Number(amount))
  if (!Number.isFinite(value) || value <= 0) return fallbackSeconds * 1000
  const minutes = unit !== undefined && /^(min|minuto|minutos|minute|minutes)$/.test(unit)
  return Math.min(value * (minutes ? 60 : 1), 3600) * 1000
}

const AMOUNT = String.raw`(\d{1,4}|${Object.keys(NUMBER_WORDS).join('|')})`
const UNIT = String.raw`(s|seg|segundo|segundos|second|seconds|min|minuto|minutos|minute|minutes)`

interface CommandRule {
  pattern: RegExp
  build: (match: RegExpExecArray) => LocalCommand
}

/** Anchored: a command only fires when the whole utterance is the command (spec §6.4). */
const COMMAND_RULES: CommandRule[] = [
  { pattern: /^(pausa|pause|pausar|para|para o video|stop)( ai| o video| por favor)?$/, build: () => ({ kind: 'pause' }) },
  {
    pattern: /^(continua|continuar|pode continuar|play|toca|volta a tocar|segue|resume|continue)( o video| por favor)?$/,
    build: () => ({ kind: 'play' }),
  },
  {
    pattern: new RegExp(String.raw`^(?:volta|voltar|retrocede|go back|rewind|back)(?: uns| mais)? ${AMOUNT} ?${UNIT}?$`),
    build: (m) => ({ kind: 'seek_relative', deltaMs: -amountToMs(m[1], m[2], 10) }),
  },
  {
    pattern: /^(volta|voltar|volta um pouco|volta um pouquinho|go back|rewind)$/,
    build: () => ({ kind: 'seek_relative', deltaMs: -10_000 }),
  },
  {
    pattern: new RegExp(String.raw`^(?:avanca|avancar|pula|skip|forward|go forward)(?: uns| mais)? ${AMOUNT} ?${UNIT}?$`),
    build: (m) => ({ kind: 'seek_relative', deltaMs: amountToMs(m[1], m[2], 10) }),
  },
  {
    pattern: /^(repete|repete essa parte|repete isso|repete ai|repeat|repeat that|de novo)$/,
    build: () => ({ kind: 'replay', deltaMs: -15_000 }),
  },
  { pattern: /^(marca isso|marca esse momento|marca aqui|marcar|mark this|mark)$/, build: () => ({ kind: 'mark', markerType: 'important' }) },
  { pattern: /^(isso e importante|isso e muito importante|important|this is important)$/, build: () => ({ kind: 'mark', markerType: 'important' }) },
  { pattern: /^(marca como conceito|isso e um conceito)$/, build: () => ({ kind: 'mark', markerType: 'concept' }) },
  { pattern: /^(anota isso|anota|nota)$/, build: () => ({ kind: 'mark', markerType: 'note' }) },
  { pattern: /^(salva como insight|salva isso como insight|salva o insight|guarda esse insight|save insight|save as insight)$/, build: () => ({ kind: 'save_insight' }) },
  {
    // "Me testa (sobre o que eu acabei de estudar)" asks for a quiz, not for one chat question.
    pattern:
      /^(?:me testa|me teste|me testa ai|faz um quiz|me faz um quiz|quiz|quiz rapido|um quiz|test me|quiz me)(?: (?:sobre|com) (?:isso|esse trecho|essa parte|esse video|o video|o que (?:eu )?(?:acabei de |ja )?(?:estudar|estudei|vi|assisti|ver|assistir)))?(?: agora| por favor)?$/,
    build: () => ({ kind: 'start_quiz' }),
  },
]

interface ModeRule {
  mode: CompanionMode
  pattern: RegExp
}

/** Unanchored, in priority order: the first matching rule wins. */
const MODE_RULES: ModeRule[] = [
  { mode: 'recap', pattern: /\b(viajei|eu viajei|me perdi|nao prestei atencao|perdi os ultimos|me coloca de volta|volta(r)? pro contexto|i drifted|i zoned out|lost track)\b/ },
  { mode: 'explain_back', pattern: /\b(acho que entendi|entendi acho|deixa eu explicar|vou explicar com minhas palavras|i think i get it)\b/ },
  { mode: 'challenge', pattern: /\b(discorda de mim|discorde de mim|me desafia|me contesta|critica (meu|minha|isso)|onde (eu )?estou errado|challenge me|disagree with me)\b/ },
  { mode: 'debate', pattern: /\b(vamos debater|bora debater|debate|debater)\b/ },
  { mode: 'quiz', pattern: /\b(faz uma pergunta|me faz uma pergunta|me testa|me teste|me pergunta|quiz|test me)\b/ },
  { mode: 'next_step', pattern: /\b(proximo passo|o que estudo depois|o que estudar agora|what should i study next|next step)\b/ },
  { mode: 'visual', pattern: /\b(mostra visualmente|me mostra visualmente|desenha|diagrama|visualmente|esquema visual|draw|diagram|visually)\b/ },
  { mode: 'example', pattern: /\b(exemplo|exemplos|contraexemplo|situacao real|caso real|example|counterexample)\b/ },
  { mode: 'analogy', pattern: /\b(analogia|metafora|analogy|metaphor)\b/ },
  { mode: 'compare', pattern: /\b(compara|comparar|diferenca entre|qual a diferenca|versus|vs|compare|difference between)\b/ },
  { mode: 'simple', pattern: /\b(mais simples|explica simples|sem jargao|de forma simples|pra leigo|simpler|eli5|in simple terms)\b/ },
  { mode: 'technical', pattern: /\b(mais tecnico|tecnicamente|em detalhe|mais preciso|more technical|technically)\b/ },
]

/** Explicit references to earlier study (spec §42 "Tu lembra daquela aula de Kerberos?"). */
const RECALL =
  /\b(lembra|lembrar|recorda|daquela aula|daquele video|daquele vídeo|outra aula|outro video|no outro video|aula anterior|video anterior|ja estudei|ja vi isso|a gente (ja )?(discutiu|conversou|falou|viu)|nos (ja )?(discutimos|conversamos|falamos)|da ultima vez|na sessao passada|remember|we discussed|last time)\b/

/** Phrases that point at "what is on screen / just said" (spec §13.5). */
const DEICTIC =
  /\b(isso|isto|essa parte|esse trecho|essa ideia|esse ponto|aqui|agora|ai|ele falou|ele disse|ela falou|ela disse|ele quis dizer|ela quis dizer|o que ele|o que ela|nao entendi|como assim|por que isso|pra que isso|this|that part|just said|right now|what he said|what she said|what does he mean)\b/

/**
 * What only points at the video or carries no topic ("o que ele quis dizer com isso?"). Removed
 * to find whether a question has a subject of its own (Etapa 3.1).
 */
const POINTING =
  /\b(isso|isto|aquilo|aquele|aquela|essa parte|esse trecho|essa ideia|esse ponto|essa|esse|esta|este|aqui|agora|ai|la|ele|ela|eles|elas|o que|quis dizer|quer dizer|acabou de|nao entendi|entendi|entender|como assim|por que|porque|pra que|para que|this|that|these|those|here|now|he|she|they|just|what|why|mean|means|meant)\b/g

const STOPWORDS = new Set([
  'que', 'com', 'para', 'pra', 'por', 'pelo', 'pela', 'pelos', 'pelas', 'num', 'numa', 'dele', 'dela', 'nele', 'nela', 'dos', 'das', 'nos', 'nas',
  'uma', 'uns', 'umas', 'mais', 'menos', 'sobre', 'entre', 'tem', 'ter',
  'ver', 'foi', 'era', 'ser', 'esta', 'estava', 'sao', 'vai', 'faz', 'fez', 'fazer', 'falou', 'falar', 'fala', 'disse', 'dizer', 'diz',
  'explicou', 'explica', 'mostrou', 'mostra', 'coisa', 'parte', 'trecho', 'ponto', 'ideia', 'sentido', 'significa', 'serve', 'mesmo',
  'voce', 'mim', 'meu', 'minha', 'isso', 'the', 'and', 'with', 'for', 'does', 'did', 'was', 'are', 'about', 'said', 'say', 'says',
  // Dialogue about the video or the conversation, not a subject: "você concorda comigo?",
  // "o vídeo confirma?", "então estou certo?" point at what was just said.
  'video', 'aula', 'professor', 'confirma', 'confirmar', 'confirmou', 'concorda', 'concordo', 'concordar', 'discorda', 'discordo',
  'discordar', 'comigo', 'contigo', 'acha', 'acho', 'achar', 'certo', 'certa', 'errado', 'errada', 'verdade', 'sim', 'nao', 'entao',
  'estou', 'esta', 'bom', 'beleza', 'okay', 'exemplo', 'explique', 'explicar', 'resume', 'resumir', 'agree', 'disagree', 'right',
  'true', 'think', 'correct', 'example', 'explain',
])

/**
 * Words that give a question a subject of its own, once pointers ("isso", "ele disse") and
 * filler are removed. "O que isso tem a ver com reduzir o ruído da loss?" keeps
 * [reduzir, ruido, loss]; "O que ele quis dizer com isso?" keeps nothing.
 */
export function topicalWords(text: string): string[] {
  return normalizeUtterance(text)
    .replace(POINTING, ' ')
    .split(' ')
    .filter((word) => word.length >= 3 && !STOPWORDS.has(word))
}

/**
 * The text to search by meaning (Etapa 3.1). The user's question keeps its intent: a question
 * with a subject of its own is searched as asked, whatever deictic words it has. Only a
 * question that is nothing but a pointer ("o que ele quis dizer com isso?") is searched by
 * its referent, what was just said; the referent is never glued onto a real question.
 */
export function semanticQuery(text: string, referent: string | null): { text: string; source: 'question' | 'referent' } {
  if (topicalWords(text).length >= 2 || !referent?.trim()) return { text, source: 'question' }
  return { text: referent, source: 'referent' }
}

/**
 * What a turn asks for, from the user's own words (pre-dogfood stabilization; dogfood RC). Two
 * things are decided from it, never from the model:
 * - whether words are owed: a tool call is a side effect next to the answer, never a substitute
 *   for it — "marca isso" is done by the marker, "o que ele quis dizer?" needs an answer;
 * - what the companion may do (ADR-022): the model may propose any action, but the video moves
 *   only when the user asked to move it, and something is kept only when the user asked to keep it.
 */
export interface TurnContract {
  /** Asked to move the video: "volta pra 43:20", "pula essa parte", "volta um pouco", "me mostra onde ele falou isso". */
  navigate: boolean
  /** Asked to keep something: mark, note, save ("marca isso", "anota essa dúvida pra depois: …"). */
  keep: boolean
  /** Asked where something is ("onde ele explica isso?"): a reference answers it; the video does not move. */
  locate: boolean
  /** Words are owed: an explanation, an opinion, a reply to a claim. */
  answer: boolean
}

/** Lowercase and accent-free, punctuation kept (a colon introduces what to keep, a comma a new clause). */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

const LEAD = String.raw`^(?:(?:por favor|pfv|ei|lens|entao|agora|so|ok|okay|please)[\s,]+)*(?:(?:voce |tu )?(?:pode|podes|poderia|consegue) |(?:eu )?quero |(?:i )?want to |can you )?(?:me )?`
/** Keeping something: what follows is the thing to keep, not a request (after a colon, its content). */
const KEEP_REQUEST = new RegExp(String.raw`${LEAD}(?:anota|anote|anotar|salva|salve|salvar|guarda|guarde|guardar|registra|registre|registrar|note down|save|keep|bookmark)\b`)
const MARK_REQUEST = new RegExp(String.raw`${LEAD}(?:marca|marque|marcar|mark)\b`)
/** Going to a moment: a navigation verb whose destination is a moment of the video. */
const GO_REQUEST = new RegExp(
  String.raw`${LEAD}(?:volta|volte|voltar|vai|va|ir|pula|pule|pular|leva|leve|levar|avanca|avance|go|jump|skip|take me)\b(?:\s+\S+){0,4}?\s+(?:\d{1,2}:\d{2}|momento|parte|trecho|comeco|inicio|final|fim|minuto|segundo|capitulo|onde|moment|part|beginning|start|end|where)\b`,
)
/** Moving the video with no destination named: "volta", "volta um pouco", "avança", "go back". Not "volta a ser…". */
const GO_BARE = new RegExp(
  String.raw`${LEAD}(?:volta|volte|voltar|retrocede|retroceda|pula|pule|pular|avanca|avance|avancar|rewind|go back|skip ahead)\b(?!\s+a\s+(?:ser|ficar|dar|acontecer|aparecer|fazer|ter)\b)`,
)
/** "Show me where": the user asks to be taken there. */
const SHOW_WHERE = new RegExp(String.raw`${LEAD}(?:mostra|mostre|mostrar|show)\s+(?:me\s+)?(?:onde|o momento|a parte|o trecho|where)\b`)
/** Where something is, asked as a question: "onde ele explica isso?", "em que momento ele fala de softmax?". */
const LOCATE_REQUEST = new RegExp(
  String.raw`${LEAD}(?:(?:diz|diga|fala|tell) (?:me )?)?(?:onde|em que (?:momento|parte|minuto|trecho|ponto)|em qual (?:momento|parte|minuto|trecho)|where|at what point|which part)\b`,
)
/** A clause that asks for words: "me explica por quê", "por que ele faz isso?". */
const WORDS_CLAUSE =
  /^(?:(?:tambem|depois|agora|ja|also)\s+)?(?:me\s+)?(?:explica|explique|explicar|diz|diga|conta|conte|responde|responda|comenta|comente|tell|explain)\b|^(?:por que|porque|pq|pra que|para que|o que|como|qual|quais|why|what|how|which)\b/
/** Where one request ends and the next begins: "marca isso | e me explica por quê". */
const CLAUSE_BREAK = /\s+(?:e|mas|and)\s+|[,;]\s+|[.?!]\s+/

/** Whether a clause that asks for no action asks for words: an explanation, a question, a mode. */
function asksForWords(clause: string): boolean {
  if (WORDS_CLAUSE.test(clause)) return true
  const parsed = parseIntent(clause)
  return parsed.type === 'companion' && parsed.mode !== 'direct'
}

export function turnContract(text: string): TurnContract {
  const parsed = parseIntent(text)
  if (parsed.type === 'command') {
    const kind = parsed.command.kind
    return { navigate: kind === 'pause' || kind === 'play' || kind === 'seek_relative' || kind === 'replay', keep: kind === 'mark' || kind === 'save_insight', locate: false, answer: false }
  }
  const folded = fold(text)
  // "Anota essa dúvida pra depois: por que…?" — the question is what to keep, not a request to
  // answer it now. A colon followed by a space starts the content ("[1:48]" is not one).
  const request = KEEP_REQUEST.test(folded) ? (folded.split(/:\s/)[0] ?? folded) : folded
  const contract = { navigate: false, keep: false, locate: false, answer: false }
  let acts = false
  const rest: string[] = []
  for (const clause of request.split(CLAUSE_BREAK).map((c) => c.trim()).filter(Boolean)) {
    if (KEEP_REQUEST.test(clause) || MARK_REQUEST.test(clause)) contract.keep = acts = true
    else if (GO_REQUEST.test(clause) || GO_BARE.test(clause) || SHOW_WHERE.test(clause)) contract.navigate = acts = true
    else if (LOCATE_REQUEST.test(clause)) contract.locate = acts = true
    else rest.push(clause)
  }
  // Nothing but words asked for: words are owed. Next to an action or a "where", only a clause of
  // its own that asks for words (an explanation, a question, a mode) owes them.
  contract.answer = acts ? rest.some(asksForWords) : true
  return contract
}

/**
 * Words a short follow-up is made of when it brings no subject of its own ("mas nesse caso?",
 * "isso muda alguma coisa?", "e se fosse o contrário?"). What is left, if anything, is a subject.
 */
const FOLLOW_UP_WORDS = new Set([
  'mas', 'nesse', 'neste', 'nessa', 'nesta', 'nisso', 'disso', 'desse', 'dessa', 'caso', 'casos', 'assim', 'muda', 'mudar',
  'mudaria', 'alguma', 'algum', 'acontece', 'aconteceria', 'funciona', 'funcionaria', 'seria', 'fosse', 'contrario', 'sempre',
  'tambem', 'ainda', 'pode', 'poderia', 'importa', 'diferenca', 'qual', 'quais', 'onde', 'como', 'quando', 'tipo', 'jeito',
  'forma', 'daria', 'vale', 'mesma', 'outro', 'outra', 'serio', 'melhor', 'direito', 'devagar', 'but', 'case', 'then',
  'change', 'changes', 'matter', 'matters', 'happens', 'would', 'else', 'instead', 'still', 'how', 'really',
])
/** Longer than this, an utterance is not a short follow-up, whatever its words. */
export const FOLLOW_UP_MAX_WORDS = 8

/**
 * A short follow-up with no subject of its own ("por quê?", "como assim?", "e isso?", "mas nesse
 * caso?"): its subject is the conversation's last exchanges, which embeddings of its few words
 * cannot find (pre-dogfood stabilization). A clear change of subject is never one.
 */
export function isShortFollowUp(text: string): boolean {
  const words = normalizeUtterance(text).split(' ').filter(Boolean)
  if (words.length === 0 || words.length > FOLLOW_UP_MAX_WORDS) return false
  return topicalWords(text).every((word) => FOLLOW_UP_WORDS.has(word))
}

/**
 * The user deliberately brings back a doubt considered settled ("ainda não entendi…", "continuo
 * com essa dúvida", "reabre essa pergunta"). Only then may a question like one already resolved be
 * asked again as a question of its own; otherwise it is the same question (pre-dogfood).
 */
const REOPEN =
  /\b(ainda nao entendi|nao entendi ainda|continuo sem entender|continuo nao entendendo|(ainda|de novo) (tenho|to com|estou com|fiquei com) (essa |a |uma |aquela )?(duvida|pergunta)|continuo com (essa |a |aquela )?duvida|voltei a (ter |ficar com )?(essa |a )?duvida|a duvida voltou|(ainda|continua) nao (ficou|esta) claro|nao ficou claro|reabr(e|ir|a|indo)|de novo (essa|aquela|a mesma) duvida|mesma duvida de novo|still (dont|do not) (get|understand)|still confused|reopen)\b/

export function reopensQuestion(text: string): boolean {
  return REOPEN.test(normalizeUtterance(text))
}

/**
 * Classifies an utterance. Commands are recognized only when they make up the whole
 * utterance; anything longer goes to the companion with the detected mode.
 */
export function parseIntent(text: string): ParsedIntent {
  const normalized = normalizeUtterance(text)
  for (const rule of COMMAND_RULES) {
    const match = rule.pattern.exec(normalized)
    if (match) return { type: 'command', command: rule.build(match), confidence: 0.95 }
  }
  const deictic = DEICTIC.test(normalized) || normalized.split(' ').length <= 3
  const recall = RECALL.test(normalized)
  for (const rule of MODE_RULES) {
    if (rule.pattern.test(normalized)) return { type: 'companion', mode: rule.mode, deictic, recall, confidence: 0.8 }
  }
  return { type: 'companion', mode: 'direct', deictic, recall, confidence: 0.6 }
}

const LEAVE_DEBATE = /\b(chega|para o debate|parar o debate|encerra o debate|fim do debate|acabou o debate|mudando de assunto|outra coisa|stop debating)\b/

export interface ModeInput {
  /** Mode chosen in the UI (action bar, quiz), which always wins. */
  explicit?: CompanionMode
  text: string
  /** The previous companion answer in this session, if any. */
  previous: { mode: CompanionMode | null; text: string } | null
}

export interface ResolvedMode {
  mode: CompanionMode
  deictic: boolean
  /** The user refers to earlier study: widen memory retrieval across videos (§42). */
  recall: boolean
  /** True when the mode carried over from the previous turn. */
  sticky: boolean
}

/**
 * Picks the mode of a turn. Some modes are conversations, not single answers (spec §20
 * debate "allow the user to respond, update the debate state"; §23 prove-you-understood):
 * - debate continues until the user leaves it or asks for another mode;
 * - after quiz / explain-back questions, the next message is the user's answer;
 * - replying to a challenge (not asking something new) turns it into a debate.
 */
export function resolveMode(input: ModeInput): ResolvedMode {
  const intent = parseIntent(input.text)
  const deictic = intent.type === 'companion' ? intent.deictic : true
  const recall = intent.type === 'companion' && intent.recall
  const base = { deictic, recall }
  if (input.explicit) return { mode: input.explicit, ...base, sticky: false }
  // "chega de debate" mentions the debate but leaves it.
  if (input.previous?.mode === 'debate' && LEAVE_DEBATE.test(normalizeUtterance(input.text))) {
    return { mode: 'direct', ...base, sticky: false }
  }
  const parsed = intent.type === 'companion' ? intent.mode : 'direct'
  if (parsed !== 'direct' || !input.previous?.mode) return { mode: parsed, ...base, sticky: false }

  const normalized = normalizeUtterance(input.text)
  const previousAsked = input.previous.text.trim().endsWith('?')
  const isQuestion = input.text.trim().endsWith('?')
  switch (input.previous.mode) {
    case 'debate':
      return LEAVE_DEBATE.test(normalized) ? { mode: 'direct', ...base, sticky: false } : { mode: 'debate', ...base, sticky: true }
    case 'quiz':
    case 'explain_back':
      return previousAsked ? { mode: input.previous.mode, ...base, sticky: true } : { mode: 'direct', ...base, sticky: false }
    case 'challenge':
      return isQuestion ? { mode: 'direct', ...base, sticky: false } : { mode: 'debate', ...base, sticky: true }
    default:
      return { mode: 'direct', ...base, sticky: false }
  }
}

export function isCompanionMode(value: string): value is CompanionMode {
  return (COMPANION_MODES as readonly string[]).includes(value)
}
