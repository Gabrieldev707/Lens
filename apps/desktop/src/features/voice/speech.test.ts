import { describe, expect, it } from 'vitest'
import { pickMimeType } from './recorder'
import { SentenceSplitter, toSpeakable } from './speech'

describe('SentenceSplitter', () => {
  it('emits complete sentences as the answer streams, keeping short fragments together', () => {
    const splitter = new SentenceSplitter()
    const out: string[] = []
    for (const delta of ['Nesse trecho [12:04] ele define ', 'RBAC como papéis. Sr. ', 'Silva explica depois que ', 'a política fica fora do modelo. E', 'nfim.']) {
      out.push(...splitter.push(delta))
    }
    out.push(...splitter.flush())
    expect(out).toEqual([
      'Nesse trecho 12:04 ele define RBAC como papéis.',
      'Sr. Silva explica depois que a política fica fora do modelo.',
      'Enfim.',
    ])
  })

  it('strips what should not be read aloud', () => {
    expect(toSpeakable('- **Ana** usa `JWT` em [1:02:03]')).toBe('Ana usa JWT em 1:02:03')
    expect(toSpeakable('O token 5 não vê o futuro [43:14–43:23].')).toBe('O token 5 não vê o futuro 43:14 a 43:23.')
  })

  it('reads every timestamp form the chips accept, long videos included (Etapa 3.3)', () => {
    expect(toSpeakable('Veja [1:48:30–1:49:03] e [1:48:00].')).toBe('Veja 1:48:30 a 1:49:03 e 1:48:00.')
    expect(toSpeakable('No começo [1:48] e depois [108:45].')).toBe('No começo 1:48 e depois 108:45.')
    expect(toSpeakable('Entre [01:02:03] e [59:59].')).toBe('Entre 01:02:03 e 59:59.')
  })
})

describe('pickMimeType', () => {
  it('prefers webm/opus (WebView2) and falls back to mp4 (WKWebView)', () => {
    expect(pickMimeType(() => true)).toBe('audio/webm;codecs=opus')
    expect(pickMimeType((t) => t === 'audio/mp4')).toBe('audio/mp4')
    expect(pickMimeType(() => false)).toBeNull()
  })
})
