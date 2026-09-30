import { describe, expect, it } from 'vitest'
import { markUsed, namesVideo, shortTitle, titleNames, unlinkForeignTimestamps, type Connection } from './connections'

const GPT = "Let's build GPT: from scratch, in code, spelled out."
const MAKEMORE = 'The spelled-out intro to language modeling: building makemore'

const passage: Connection = {
  kind: 'passage',
  videoId: '00000000-0000-4000-8000-00000000000b',
  sourceId: 'PaCmpygFfXo',
  title: MAKEMORE,
  startMs: 6_507_000,
  endMs: 6_543_000,
  label: 'transcript',
  text: 'multiplying that one-hot vector with W plucks out a row',
}
const insight: Connection = { ...passage, kind: 'memory', startMs: 2_410_000, endMs: null, label: 'insight', text: 'a média da loss reduz o ruído' }
const current = { spans: [{ startMs: 1_380_000, endMs: 1_510_000 }] }

describe('connections to other videos (Etapa 3.2)', () => {
  it('names a video by the words only its title has', () => {
    expect(titleNames(MAKEMORE, GPT)).toEqual(['language', 'modeling', 'building', 'makemore'])
    expect(titleNames(GPT, MAKEMORE)).toEqual(['gpt', 'scratch'])
    expect(namesVideo('Na aula do makemore ele mostra isso.', MAKEMORE, GPT)).toBe(true)
    expect(namesVideo('No vídeo do GPT ele usa uma tabela.', GPT, MAKEMORE)).toBe(true)
    expect(namesVideo('Ele usa uma tabela de consulta.', MAKEMORE, GPT)).toBe(false)
    expect(shortTitle(MAKEMORE)).toBe('The spelled-out intro to language modeling…')
  })

  it('keeps times of another video from becoming links into this one', () => {
    const { text, cited } = unlinkForeignTimestamps(
      'No makemore isso aparece em [1:48:30–1:49:03]; aqui, em [23:36], ele usa nn.Embedding. Você anotou algo em [40:10].',
      [passage, insight],
      current,
      'pt-BR',
    )
    expect(text).toBe(
      'No makemore isso aparece em 1:48:30–1:49:03 em “The spelled-out intro to language modeling…”; aqui, em [23:36], ele usa nn.Embedding. Você anotou algo em 40:10 em “The spelled-out intro to language modeling…”.',
    )
    expect([...cited]).toEqual([0, 1])
  })

  it('leaves a time that the current video also showed as a link into it', () => {
    const { text, cited } = unlinkForeignTimestamps('Veja [40:10].', [insight], { spans: [{ startMs: 2_400_000, endMs: 2_420_000 }] }, 'pt-BR')
    expect(text).toBe('Veja [40:10].')
    expect(cited.size).toBe(0)
  })

  it('marks a connection used only when the answer draws on it', () => {
    const actions = [{ type: 'open_video' as const, videoId: passage.videoId, sourceId: 'x', title: 't', ms: null, reason: 'r' }]
    const used = (text: string, cited = new Set<number>(), with_ = [] as typeof actions) =>
      markUsed(text, [passage], { cited, actions: with_, currentTitle: GPT })[0]
    expect(used('Ele usa uma tabela de consulta.')?.used).toBe(false)
    expect(used('Ele usa uma tabela.', new Set(), actions)?.used).toBe(true)
    expect(used('Ele usa uma tabela.', new Set([0]))?.used).toBe(true)
    expect(used('Como na aula do makemore, é uma tabela.')?.used).toBe(true)
    expect(used('Isso se conecta ao que você viu em outro vídeo.')).toMatchObject({
      used: true,
      title: MAKEMORE,
      startMs: 6_507_000,
      sourceId: 'PaCmpygFfXo',
    })
  })
})
