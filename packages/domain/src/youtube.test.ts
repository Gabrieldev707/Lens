import { describe, expect, it } from 'vitest'
import { parseYouTubeUrl } from './youtube'

describe('parseYouTubeUrl', () => {
  it.each([
    ['https://www.youtube.com/watch?v=kCc8FmEb1nY', 'kCc8FmEb1nY'],
    ['youtube.com/watch?v=kCc8FmEb1nY&list=PL123', 'kCc8FmEb1nY'],
    ['https://youtu.be/kCc8FmEb1nY', 'kCc8FmEb1nY'],
    ['https://m.youtube.com/watch?v=kCc8FmEb1nY', 'kCc8FmEb1nY'],
    ['https://www.youtube.com/embed/kCc8FmEb1nY', 'kCc8FmEb1nY'],
    ['https://www.youtube.com/shorts/kCc8FmEb1nY', 'kCc8FmEb1nY'],
    ['https://www.youtube.com/live/kCc8FmEb1nY?si=abc', 'kCc8FmEb1nY'],
    ['kCc8FmEb1nY', 'kCc8FmEb1nY'],
  ])('%s', (input, id) => {
    expect(parseYouTubeUrl(input)?.videoId).toBe(id)
  })

  it('reads the start offset', () => {
    expect(parseYouTubeUrl('https://youtu.be/kCc8FmEb1nY?t=90')?.startMs).toBe(90_000)
    expect(parseYouTubeUrl('https://www.youtube.com/watch?v=kCc8FmEb1nY&t=1h2m3s')?.startMs).toBe(3_723_000)
    expect(parseYouTubeUrl('https://www.youtube.com/watch?v=kCc8FmEb1nY')?.startMs).toBeNull()
  })

  it.each([
    'https://vimeo.com/123456',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/channel/UC123',
    'not a url at all',
    'https://evil.example/watch?v=kCc8FmEb1nY',
  ])('rejects %s', (input) => {
    expect(parseYouTubeUrl(input)).toBeNull()
  })
})
