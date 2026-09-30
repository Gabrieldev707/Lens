import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MessageText, timestampToken } from './MessageText'

describe('timestamp references in companion text (Etapa 3.1)', () => {
  it('turns a range into one clickable reference to its start, keeping the text as written', () => {
    expect(timestampToken('[43:14–43:23]')).toEqual({ ms: 2_594_000, endMs: 2_603_000 })
    expect(timestampToken('[43:14]')).toEqual({ ms: 2_594_000, endMs: null })
    expect(timestampToken('[43:14] e mais')).toBeNull()

    const html = renderToStaticMarkup(<MessageText text="O token 5 não vê o futuro [43:14–43:23]; veja também [43:36]." />)
    expect(html).toContain('aria-label="Ir para 43:14 no vídeo (trecho 43:14–43:23)"')
    expect(html).toContain('>43:14–43:23</button>')
    expect(html).toContain('aria-label="Ir para 43:36 no vídeo"')
    expect(html.match(/<button/g)).toHaveLength(2)
  })

  it('reads hyphen and em-dash ranges the same way', () => {
    const html = renderToStaticMarkup(<MessageText text="[1:02:03-1:02:10] e [39:58—40:36]" />)
    expect(html).toContain('>1:02:03–1:02:10</button>')
    expect(html).toContain('>39:58–40:36</button>')
  })
})
