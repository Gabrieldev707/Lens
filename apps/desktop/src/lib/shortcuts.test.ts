import { describe, expect, it } from 'vitest'
import { matchShortcut, shortcutList, type FocusContext, type KeyInput } from './shortcuts'

const key = (code: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  code,
  key: code === 'Escape' ? 'Escape' : code === 'Space' ? ' ' : code.replace('Key', '').toLowerCase(),
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  ...mods,
})
const body: FocusContext = { editable: false, activatesOnSpace: false, inPanel: false }
const composer: FocusContext = { editable: true, activatesOnSpace: false, inPanel: true }
const button: FocusContext = { editable: false, activatesOnSpace: true, inPanel: false }

describe('keyboard shortcuts (spec §50, ADR-014)', () => {
  it('toggles playback with Space only where Space means nothing else', () => {
    expect(matchShortcut(key('Space'), true, body)).toBe('playPause')
    expect(matchShortcut(key('Space'), true, composer)).toBeNull()
    expect(matchShortcut(key('Space'), false, button)).toBeNull()
    expect(matchShortcut(key('Space', { repeat: true }), true, body)).toBeNull()
  })

  it('records voice with ⌥Space on macOS and Ctrl+Shift+Space on Windows, even while typing', () => {
    expect(matchShortcut(key('Space', { altKey: true }), true, composer)).toBe('voice')
    expect(matchShortcut(key('Space', { ctrlKey: true, shiftKey: true }), false, composer)).toBe('voice')
    // Alt+Space opens the window menu on Windows: never taken there.
    expect(matchShortcut(key('Space', { altKey: true }), false, body)).toBeNull()
  })

  it('uses ⌘⇧K for the quiz because ⌘⇧Q logs out on macOS', () => {
    expect(matchShortcut(key('KeyK', { metaKey: true, shiftKey: true }), true, body)).toBe('quiz')
    expect(matchShortcut(key('KeyQ', { metaKey: true, shiftKey: true }), true, body)).toBeNull()
    expect(matchShortcut(key('KeyK', { ctrlKey: true, shiftKey: true }), false, body)).toBe('quiz')
  })

  it('saves an insight with Ctrl+Shift+S on Windows, where Ctrl+Shift+I opens DevTools', () => {
    expect(matchShortcut(key('KeyI', { metaKey: true, shiftKey: true }), true, body)).toBe('insight')
    expect(matchShortcut(key('KeyS', { ctrlKey: true, shiftKey: true }), false, body)).toBe('insight')
    expect(matchShortcut(key('KeyI', { ctrlKey: true, shiftKey: true }), false, body)).toBeNull()
  })

  it('marks and challenges with the platform modifier only', () => {
    expect(matchShortcut(key('KeyM', { metaKey: true, shiftKey: true }), true, composer)).toBe('mark')
    expect(matchShortcut(key('KeyD', { ctrlKey: true, shiftKey: true }), false, body)).toBe('challenge')
    // Ctrl on macOS and ⌘ (Win key) on Windows are not the modifier.
    expect(matchShortcut(key('KeyM', { ctrlKey: true, shiftKey: true }), true, body)).toBeNull()
    expect(matchShortcut(key('KeyM', { metaKey: true, shiftKey: true }), false, body)).toBeNull()
    expect(matchShortcut(key('KeyM', { metaKey: true }), true, body)).toBeNull()
  })

  it('returns to the video with Esc from the companion panel, and ignores IME composition', () => {
    expect(matchShortcut(key('Escape'), true, composer)).toBe('returnToVideo')
    expect(matchShortcut(key('Escape'), true, body)).toBeNull()
    expect(matchShortcut(key('KeyM', { metaKey: true, shiftKey: true, isComposing: true }), true, body)).toBeNull()
  })

  it('lists the platform keys for Settings', () => {
    const mac = Object.fromEntries(shortcutList(true).map((s) => [s.action, s.keys]))
    const win = Object.fromEntries(shortcutList(false).map((s) => [s.action, s.keys]))
    expect(mac.quiz).toBe('⌘⇧K')
    expect(mac.insight).toBe('⌘⇧I')
    expect(win.insight).toBe('Ctrl+Shift+S')
    expect(win.voice).toBe('Ctrl+Shift+Espaço')
  })
})
