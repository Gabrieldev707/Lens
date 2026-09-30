import type { StudyConnection } from '@lens/schemas'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { shownConnections, StudyConnections } from './StudyConnections'

const makemore: StudyConnection = {
  kind: 'passage',
  videoId: '00000000-0000-4000-8000-00000000000b',
  sourceId: 'PaCmpygFfXo',
  title: 'The spelled-out intro to language modeling: building makemore',
  startMs: 6_507_000,
  endMs: 6_543_000,
  label: 'transcript',
  used: true,
}

describe('connections to other studies (Etapa 3.2)', () => {
  it('shows only what the answer drew on, once per video, and not what was already offered', () => {
    const unused = { ...makemore, videoId: '00000000-0000-4000-8000-00000000000c', used: false }
    const sameVideo = { ...makemore, kind: 'memory' as const, startMs: 100_000, endMs: null }
    expect(shownConnections([makemore, sameVideo, unused], [])).toEqual([makemore])
    const offered = [{ type: 'open_video' as const, videoId: makemore.videoId, sourceId: 'x', title: 't', ms: null, reason: 'r' }]
    expect(shownConnections([makemore], offered)).toEqual([])
  })

  it('shows an open question of another study resolved here, even when the answer did not mention it (Etapa 3.3)', () => {
    const resolved: StudyConnection = {
      kind: 'open_question',
      itemId: '00000000-0000-4000-8000-0000000000q1',
      videoId: '00000000-0000-4000-8000-00000000000a',
      sourceId: 'kCc8FmEb1nY',
      title: "Let's build GPT: from scratch, in code, spelled out.",
      startMs: 1_520_000,
      endMs: null,
      label: 'open_question',
      used: false,
      usedInReflection: true,
      outcome: 'question_resolved',
      text: 'Por que a loss é a negative log likelihood e não o erro quadrático?',
      resolution: 'Porque é classificação, não regressão.',
    }
    const html = renderToStaticMarkup(<StudyConnections connections={[resolved]} actions={[]} onOpen={() => undefined} />)
    expect(html).toContain('Uma dúvida de outro estudo foi resolvida')
    expect(html).toContain('“Por que a loss é a negative log likelihood e não o erro quadrático?”')
    expect(html).toContain('aria-label="Uma dúvida de outro estudo foi resolvida: abrir “Let&#x27;s build GPT: from scratch, in code, spelled out.” em 25:20"')
    // The same video's answer connection is not repeated on a second line.
    const alsoInAnswer = { ...makemore, videoId: resolved.videoId, used: true }
    expect(shownConnections([resolved, alsoInAnswer], [])).toEqual([])
  })

  it('names the other video and where to go back', () => {
    const html = renderToStaticMarkup(<StudyConnections connections={[makemore]} actions={[]} onOpen={() => undefined} />)
    expect(html).toContain('De outro estudo')
    expect(html).toContain('The spelled-out intro to language modeling: building makemore')
    expect(html).toContain('1:48:27')
    expect(html).toContain('aria-label="De outro estudo: abrir “The spelled-out intro to language modeling: building makemore” em 1:48:27"')
    expect(renderToStaticMarkup(<StudyConnections connections={[{ ...makemore, used: false }]} actions={[]} onOpen={() => undefined} />)).toBe('')
  })
})
