import { describe, expect, it } from 'vitest'
import { words } from '../memory/evidence'
import { groundVideoAttributions, type GroundingContext } from './grounding'
import { stripKnownLabels } from './labels'

// Real transcript lines of the Karpathy lecture (Etapa 2 sessions): 40:05 is about
// estimating the loss, 43:23–43:45 is the causal-mask explanation.
const LINES = [
  { ms: 2_391_800, text: 'inside the training Loop but this is a very noisy measurement of the current loss because every batch will be more or less lucky' },
  { ms: 2_398_640, text: 'and so what I want to do usually' },
  { ms: 2_401_839, text: 'uh I have an estimate loss function' },
  { ms: 2_404_359, text: 'and the estimate loss basically then um goes up here' },
  { ms: 2_410_359, text: 'it averages up the loss over multiple batches' },
  { ms: 2_413_680, text: "so in particular we're going to iterate eval iter times" },
  { ms: 2_603_040, text: 'it should not communicate with tokens in the sixth seventh and eighth location' },
  { ms: 2_607_760, text: 'because uh those are future tokens in the sequence' },
  { ms: 2_610_960, text: 'the token on the fifth location should only talk to the one in the fourth third second and first' },
  { ms: 2_616_000, text: "so it's only so information only flows from previous context to the current time step" },
  { ms: 2_621_319, text: 'and we cannot get any information from the future because we are about to try to predict the' },
  { ms: 2_625_559, text: 'future' },
  // Elsewhere in the lecture, so these words belong to the video's vocabulary.
  { ms: 3_300_000, text: 'the causal mask in self attention exists so tokens never see the future and it does not save memory' },
]

const context = (overrides: Partial<GroundingContext> = {}): GroundingContext => ({
  language: 'pt-BR',
  speaker: 'Andrej Karpathy',
  transcriptBetween: async (fromMs, toMs) =>
    LINES.filter((line) => line.ms >= fromMs - 20_000 && line.ms <= toMs + 20_000)
      .map((line) => line.text)
      .join(' '),
  transcriptVocabulary: async () => words(LINES.map((line) => line.text).join(' ')),
  seenTranscript: LINES.slice(6).map((line) => line.text).join(' '),
  userTexts: [],
  ...overrides,
})

const ground = async (text: string, overrides: Partial<GroundingContext> = {}) => groundVideoAttributions(text, context(overrides))

describe('internal labels in the live answer (Etapa 2 revalidation)', () => {
  const known = new Set(['H1', 'Q1'])

  it('never shows a label the model was given, keeping the sentence', () => {
    expect(stripKnownLabels('H1 está correta porque o futuro é o que se prevê.', known)).toBe(
      'Sua hipótese está correta porque o futuro é o que se prevê.',
    )
    // The three shapes the real model produced.
    expect(stripKnownLabels('Exatamente. Sua hipótese (H1) é um dos pilares do transformer.', known)).toBe(
      'Exatamente. Sua hipótese é um dos pilares do transformer.',
    )
    expect(stripKnownLabels('Isso ilustra exatamente sua hipótese H1: a informação flui do passado.', known)).toBe(
      'Isso ilustra exatamente sua hipótese: a informação flui do passado.',
    )
    expect(stripKnownLabels('Isso responde a Q1 e reforça H1.', known)).toBe('Isso responde a sua pergunta aberta e reforça sua hipótese.')
    expect(stripKnownLabels('The H1 holds.', known, 'en')).toBe('Your hypothesis holds.')
  })

  it('leaves ordinary numbers and look-alikes alone', () => {
    const text = 'No Q2 de 2024, o chip M1 e o bucket S3 guardam H2O; H10 é outra coisa, e h1 também.'
    expect(stripKnownLabels(text, known)).toBe(text)
    expect(stripKnownLabels('H1 está correta.', new Set())).toBe('H1 está correta.')
  })
})

describe('attributions to the video (Etapa 2 revalidation)', () => {
  it('keeps a real reference: the quoted words are at [43:41] and [43:23]', async () => {
    const text = [
      '**Evidência:** No vídeo, em [43:41–43:45], Karpathy diz explicitamente: *"we cannot get any information from the future because we are about to try to predict the future"*. A máscara é a restrição causal.',
      'O próprio vídeo em [43:23] diz explicitamente que o token na posição 5 "should not communicate with tokens in the sixth seventh and eighth location because those are future tokens".',
    ].join('\n\n')
    const result = await ground(text)
    expect(result.text).toBe(text)
    expect(result.checks.map((check) => check.verdict)).toEqual(['verified', 'verified'])
  })

  it('keeps a reference to [43:36] that the transcript supports', async () => {
    const text = 'Em [43:36], ele diz que "information only flows from previous context to the current time step".'
    expect((await ground(text)).text).toBe(text)
  })

  it('stops presenting an invented quote at [40:05] as the video (the real answer)', async () => {
    const text = [
      'Exatamente, você está correto.',
      '',
      'O que Karpathy diz em [40:05] — *"tokens only look at the past because the future is what we predict"* — é a justificativa direta de por que a máscara causal existe. Sem essa limitação, o modelo poderia trapacear.',
    ].join('\n')
    const result = await ground(text)
    expect(result.text).toBe('Exatamente, você está correto.\n\nSem essa limitação, o modelo poderia trapacear.')
    expect(result.text).not.toContain('40:05')
    expect(result.checks).toMatchObject([{ verdict: 'refuted', reason: 'quoted words are not in the transcript there', result: null }])
  })

  it('rewords an attribution that repeats the user instead of the transcript', async () => {
    const userTexts = ['o vídeo diz em 40:05 que a máscara serve só para economizar memória, né?']
    const result = await ground('Sim, como o vídeo diz em [40:05], a máscara serve só para economizar memória.', { userTexts })
    expect(result.text).toBe('Sim, uma possível interpretação é que a máscara serve só para economizar memória.')
    const plain = await ground('O professor disse em 40:05 que a máscara serve só para economizar memória.', { userTexts })
    expect(plain.text).toBe('Uma possível interpretação é que a máscara serve só para economizar memória.')
  })

  it('rewords a same-language paraphrase that the cited moment does not contain', async () => {
    const result = await ground('As Karpathy says at [40:05], the causal mask only exists to save memory in attention.', {
      language: 'en',
    })
    expect(result.text).toBe('One possible reading is that the causal mask only exists to save memory in attention.')
  })

  it('treats a moment with no transcript as a reference that does not exist', async () => {
    const result = await ground('No vídeo, em [1:10:00], Karpathy explica que o dropout vem depois.')
    expect(result.text).toBe('Uma possível interpretação é que o dropout vem depois.')
  })

  it('keeps a paraphrase in another language than the transcript, which words alone cannot judge', async () => {
    const text = 'Agora, no vídeo em [43:31], Karpathy está explicando que a informação só flui do contexto passado para o passo atual.'
    const result = await ground(text)
    expect(result.text).toBe(text)
    expect(result.checks[0]?.verdict).toBe('unverifiable')
  })

  it('says so when the whole answer was the unfounded attribution', async () => {
    expect((await ground('O que Karpathy diz em [40:05] — "tokens only look at the past" — é a razão.')).text).toBe(
      'Não encontrei isso na transcrição do vídeo.',
    )
  })

  it('leaves text without references to the video exactly as it was', async () => {
    const text = [
      'Não daria, porque isso quebraria o princípio fundamental: **previsão do próximo token**.  ',
      '',
      '| Palavra | Posição |',
      '|---------|---------|',
      '| **O** | 1 |',
      '',
      'Em [43:30] o token 5 só fala com os anteriores; ele não vê o futuro. Isso vale 0.5 no exemplo.',
      '```',
      'o vídeo diz em [40:05] "a b c d"',
      '```',
    ].join('\n')
    const result = await ground(text)
    expect(result.text).toBe(text)
    expect(result.checks).toEqual([])
  })
})

describe('attributions to another studied video (Etapa 3.2)', () => {
  const MAKEMORE = [{ ms: 6_507_000, text: 'multiplying that one-hot vector with W actually ends up plucking out the fifth row of W' }]
  const other = {
    label: '“makemore”',
    names: (sentence: string) => /makemore/i.test(sentence),
    transcriptBetween: async (fromMs: number, toMs: number) =>
      MAKEMORE.filter((line) => line.ms >= fromMs - 20_000 && line.ms <= toMs + 20_000)
        .map((line) => line.text)
        .join(' '),
    transcriptVocabulary: async () => words(MAKEMORE.map((line) => line.text).join(' ')),
    seenTranscript: MAKEMORE[0]?.text ?? '',
  }

  it('checks a sentence about the other video against that video, not this one', async () => {
    const real = 'Em 1:48:27 em “makemore”, Karpathy diz que "multiplying that one-hot vector with W actually ends up plucking out the fifth row".'
    expect((await ground(real, { otherVideos: [other] })).text).toBe(real)
    const invented = 'Em 1:48:27 em “makemore”, Karpathy diz que "the embedding table stores the attention weights".'
    const result = await ground(invented, { otherVideos: [other] })
    expect(result.checks[0]).toMatchObject({ verdict: 'refuted' })
  })

  it('does not take the title of the other video for a quote', async () => {
    const text = 'No vídeo “makemore” ele mostra a mesma ideia.'
    expect((await ground(text, { otherVideos: [other] })).checks).toEqual([])
  })
})
