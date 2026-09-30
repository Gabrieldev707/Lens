import type { CompanionMode } from '@lens/schemas'
import { describe, expect, it } from 'vitest'
import { isShortFollowUp, normalizeUtterance, parseIntent, reopensQuestion, resolveMode, semanticQuery, topicalWords, turnContract } from './intents'

describe('semantic query: the question keeps its intent (Etapa 3.1)', () => {
  const referent = 'the token on the fifth location should only talk to the one in the fourth third second and first'

  it.each([
    ['O que isso tem a ver com reduzir o ruído da loss?', ['reduzir', 'ruido', 'loss']],
    ['Aquilo que ele falou sobre dividir pela raiz do tamanho da cabeça, pra que serve?', ['dividir', 'raiz', 'tamanho', 'cabeca']],
    ['Essa parte do dropout serve pra evitar overfitting?', ['dropout', 'evitar', 'overfitting']],
    ['Ele disse que a layer norm normaliza as linhas', ['layer', 'norm', 'normaliza', 'linhas']],
  ])('a question with its own subject is searched as asked: %s', (question, words) => {
    expect(topicalWords(question)).toEqual(words)
    expect(semanticQuery(question, referent)).toEqual({ text: question, source: 'question' })
  })

  it.each(['O que ele quis dizer com isso?', 'Não entendi essa parte', 'O que ele acabou de falar?', 'Por que ele fez isso?', 'isso', 'e aquilo?', 'What does he mean?'])(
    'a pure pointer is searched by its referent: %s',
    (question) => {
      expect(semanticQuery(question, referent)).toEqual({ text: referent, source: 'referent' })
    },
  )

  it('keeps the question when there is no referent to use', () => {
    expect(semanticQuery('O que ele quis dizer com isso?', null)).toEqual({ text: 'O que ele quis dizer com isso?', source: 'question' })
    expect(semanticQuery('O que ele quis dizer com isso?', '  ')).toEqual({ text: 'O que ele quis dizer com isso?', source: 'question' })
  })
})

describe('normalizeUtterance', () => {
  it('drops accents, punctuation and case', () => {
    expect(normalizeUtterance('  Não entendi — ISSO?! ')).toBe('nao entendi isso')
  })
})

describe('parseIntent: local commands (spec §6.4)', () => {
  it.each([
    ['Pausa', { kind: 'pause' }],
    ['pausa aí', { kind: 'pause' }],
    ['Continua.', { kind: 'play' }],
    ['volta 20 segundos', { kind: 'seek_relative', deltaMs: -20_000 }],
    ['Volta vinte segundos', { kind: 'seek_relative', deltaMs: -20_000 }],
    ['volta 2 minutos', { kind: 'seek_relative', deltaMs: -120_000 }],
    ['volta um pouco', { kind: 'seek_relative', deltaMs: -10_000 }],
    ['avança 30s', { kind: 'seek_relative', deltaMs: 30_000 }],
    ['repete essa parte', { kind: 'replay', deltaMs: -15_000 }],
    ['marca isso', { kind: 'mark', markerType: 'important' }],
    ['Isso é importante!', { kind: 'mark', markerType: 'important' }],
    ['salva como insight', { kind: 'save_insight' }],
    ['Me testa sobre o que eu acabei de estudar.', { kind: 'start_quiz' }],
    ['me testa', { kind: 'start_quiz' }],
    ['Faz um quiz sobre esse trecho', { kind: 'start_quiz' }],
  ])('%j', (text, command) => {
    expect(parseIntent(text)).toMatchObject({ type: 'command', command })
  })

  it('does not fire a command inside a longer sentence', () => {
    const intent = parseIntent('volta 20 segundos e me explica por que ele fez isso')
    expect(intent.type).toBe('companion')
  })
})

describe('parseIntent: companion modes (spec §17.2)', () => {
  it.each([
    ['me dá um exemplo', 'example'],
    ['faz um contraexemplo em cyber', 'example'],
    ['me mostra visualmente', 'visual'],
    ['discorda de mim', 'challenge'],
    ['Acho que authorization importa mais. Discorda de mim.', 'challenge'],
    ['vamos debater isso', 'debate'],
    ['faz uma pergunta sobre isso', 'quiz'],
    ['eu viajei', 'recap'],
    ['me coloca de volta no contexto', 'recap'],
    ['acho que entendi', 'explain_back'],
    ['qual o próximo passo?', 'next_step'],
    ['qual a diferença entre RBAC e ABAC?', 'compare'],
    ['explica de forma simples', 'simple'],
    ['o que é um TGT no Kerberos?', 'direct'],
  ])('%j → %s', (text, mode) => {
    expect(parseIntent(text)).toMatchObject({ type: 'companion', mode })
  })

  it('detects deictic questions that need timestamp-local context (spec §13.5)', () => {
    for (const text of ['não entendi isso', 'o que ele quis dizer?', 'por que isso importa?', 'essa parte me confundiu']) {
      expect(parseIntent(text)).toMatchObject({ type: 'companion', deictic: true })
    }
    expect(parseIntent('Explique a diferença histórica entre autenticação e autorização em sistemas distribuídos')).toMatchObject({
      deictic: false,
    })
  })
})

describe('resolveMode: conversational modes carry over (spec §20, §23)', () => {
  const previous = (mode: CompanionMode, text = 'Resposta.') => ({ mode, text })

  it('keeps debating until the user leaves the debate', () => {
    expect(resolveMode({ text: 'mas o modelo pode ser treinado para recusar', previous: previous('debate') })).toMatchObject({ mode: 'debate', sticky: true })
    expect(resolveMode({ text: 'ok, chega de debate', previous: previous('debate') })).toMatchObject({ mode: 'direct' })
    expect(resolveMode({ text: 'me dá um exemplo', previous: previous('debate') })).toMatchObject({ mode: 'example' })
  })

  it('evaluates the answer after a quiz or explain-back question', () => {
    expect(resolveMode({ text: 'o KDC emite o TGT', previous: previous('quiz', 'Qual o papel do KDC?') })).toMatchObject({ mode: 'quiz', sticky: true })
    expect(resolveMode({ text: 'é sobre separar quem é de o que pode', previous: previous('explain_back', 'Então me explica com suas palavras?') })).toMatchObject({
      mode: 'explain_back',
      sticky: true,
    })
    expect(resolveMode({ text: 'e o que é SAML?', previous: previous('quiz', 'Boa, está certo.') })).toMatchObject({ mode: 'direct', sticky: false })
  })

  it('turns a rebuttal to a challenge into a debate, but not a new question', () => {
    expect(resolveMode({ text: 'discordo, a autorização vem antes', previous: previous('challenge') })).toMatchObject({ mode: 'debate' })
    expect(resolveMode({ text: 'o que é policy enforcement?', previous: previous('challenge') })).toMatchObject({ mode: 'direct' })
  })

  it('an explicit mode always wins', () => {
    expect(resolveMode({ explicit: 'visual', text: 'isso', previous: previous('debate') })).toMatchObject({ mode: 'visual', sticky: false })
  })
})

describe('recall intent (spec §42)', () => {
  it.each([
    ['Tu lembra daquela aula de Kerberos?', true],
    ['a gente já discutiu trust boundary, né?', true],
    ['isso é igual ao que vi no outro vídeo?', true],
    ['o que é um TGT?', false],
    ['não entendi isso', false],
  ])('%j → %s', (text, recall) => {
    expect(resolveMode({ text, previous: null }).recall).toBe(recall)
  })
})

describe('turn contract: what the user asked for (pre-dogfood, dogfood RC)', () => {
  const c = (flags: Partial<{ navigate: boolean; keep: boolean; locate: boolean; answer: boolean }>) => ({ navigate: false, keep: false, locate: false, answer: false, ...flags })
  const words = c({ answer: true })
  const keep = c({ keep: true })
  const go = c({ navigate: true })
  const where = c({ locate: true })

  it.each([
    // An action never replaces an answer that is owed (pre-dogfood).
    ['marca isso', keep],
    ['marca isso e me explica por quê', c({ keep: true, answer: true })],
    ['o que ele quis dizer?', words],
    ['onde ele explica isso?', where],
    ['Então é por isso que o softmax exponencia os logits antes de normalizar?', words],
    ['Anota essa dúvida pra depois: por que o softmax exponencia os logits antes de normalizar?', keep],
    ['Minha hipótese: multiplicar um vetor one-hot pela matriz W só seleciona uma linha de W.', words],
    ['Então somar contagens falsas garante que nenhum par de letras fique com probabilidade zero', words],
    ['Guarde como memória esta frase do vídeo em [39:51]: "this is a very noisy measurement"', keep],
    ['Quero guardar como memória do vídeo: a loss de um único batch é ruidosa', keep],
    ['anota em 1:22 e me explica por que isso importa', c({ keep: true, answer: true })],
    ['Marca [1:48:21] como conceito.', keep],
    ['marca isso, por que ele normaliza antes?', c({ keep: true, answer: true })],
    ['marca esse exemplo', keep],
    ['marca isso e volta pro começo da parte de roles', c({ keep: true, navigate: true })],
    // Moving the video: only when the user asks (dogfood RC, the spec's examples).
    ['volta pra 43:20', go],
    ['vai para onde ele explica attention', go],
    ['pula essa parte', go],
    ['volta um pouco', go],
    ['me mostra onde ele falou isso', go],
    ['volta e me explica', c({ navigate: true, answer: true })],
    ['volta um pouco e me explica de novo', c({ navigate: true, answer: true })],
    ['volta pro momento em que ele fala de softmax', go],
    ['vai pra 1:22:05', go],
    ['volta pro começo da parte de atenção e me dá uma analogia', c({ navigate: true, answer: true })],
    ['pode voltar pra parte do dropout?', go],
    // Not a request to move the video, whatever the model proposes.
    ['por que isso acontece?', words],
    ['não entendi essa parte', words],
    ['discordo', words],
    ['me dá um exemplo', words],
    ['essa hipótese faz sentido?', words],
    ['isso parece errado', words],
    ['onde ele explica máscara causal?', where],
    ['em que momento ele define a loss?', where],
    ['onde ele explica isso e por que importa?', c({ locate: true, answer: true })],
    ['por que o gradiente volta pra zero?', words],
    ['e depois volta pro começo?', words],
    ['o valor volta a ser positivo?', words],
    ['vai ser importante isso depois?', words],
    ['o que ele salva no cache?', words],
    ['mostra visualmente como a atenção funciona', words],
    ['lembra daquela aula de Kerberos?', words],
    ['por quê?', words],
  ])('%s', (text, expected) => {
    expect(turnContract(text)).toEqual(expected)
  })

  it('a local command is the action itself, with nothing more to say', () => {
    expect(turnContract('pausa')).toEqual(go)
    expect(turnContract('volta 10 segundos')).toEqual(go)
    expect(turnContract('marca isso')).toEqual(keep)
  })
})

describe('short follow-up: continues the conversation, brings no subject (pre-dogfood)', () => {
  it.each(['por quê?', 'Por que?', 'como assim?', 'e isso?', 'mas nesse caso?', 'isso muda alguma coisa?', 'e se fosse o contrário?', 'por que isso acontece?', 'qual a diferença?', 'Então estou certo?', 'não entendi', 'sério?', 'explica melhor'])(
    'follow-up: %s',
    (text) => expect(isShortFollowUp(text)).toBe(true),
  )

  it.each([
    'e o dropout?',
    'o que é um tensor?',
    'agora me explica o que é layer norm',
    'Minha hipótese: multiplicar um vetor one-hot pela matriz W só seleciona uma linha de W.',
    'mas por que ele usa exatamente a raiz quadrada da dimensão da cabeça e não outra coisa?',
    '',
  ])('not a follow-up (has a subject, or too long): %s', (text) => expect(isShortFollowUp(text)).toBe(false))
})

describe('reopening a settled doubt is said in so many words (pre-dogfood)', () => {
  it.each([
    'Ainda não entendi por que a loss é a negative log likelihood',
    'continuo com essa dúvida sobre o softmax',
    'Reabre aquela pergunta do softmax',
    'de novo essa dúvida: por que exponencia?',
    'ainda tenho essa dúvida',
    'não ficou claro pra mim por que exponencia',
  ])('reopens: %s', (text) => expect(reopensQuestion(text)).toBe(true))

  it.each(['Por que a loss de um modelo de linguagem é a negative log likelihood?', 'Anota essa dúvida pra depois: por que o softmax exponencia?', 'entendi, obrigado'])(
    'does not reopen: %s',
    (text) => expect(reopensQuestion(text)).toBe(false),
  )
})
