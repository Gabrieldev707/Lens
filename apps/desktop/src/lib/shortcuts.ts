/**
 * Study-view keyboard shortcuts (spec §50), adjusted to avoid platform conflicts
 * (ADR-014): quiz is ⌘⇧K because ⌘⇧Q logs out on macOS; insight is Ctrl+Shift+S on
 * Windows because Ctrl+Shift+I opens the WebView2 DevTools.
 */
export type ShortcutAction = 'playPause' | 'voice' | 'mark' | 'insight' | 'quiz' | 'challenge' | 'returnToVideo'

export interface KeyInput {
  code: string
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat: boolean
  isComposing: boolean
}

export interface FocusContext {
  /** Focus is in a text field (input, textarea, contenteditable). */
  editable: boolean
  /** Focus is on a control that Space activates (button, link, tab, checkbox…). */
  activatesOnSpace: boolean
  /** Focus is inside the companion panel. */
  inPanel: boolean
}

const LETTER: Record<'mark' | 'insight' | 'quiz' | 'challenge', { mac: string; other: string }> = {
  mark: { mac: 'KeyM', other: 'KeyM' },
  insight: { mac: 'KeyI', other: 'KeyS' },
  quiz: { mac: 'KeyK', other: 'KeyK' },
  challenge: { mac: 'KeyD', other: 'KeyD' },
}

export function matchShortcut(event: KeyInput, mac: boolean, focus: FocusContext): ShortcutAction | null {
  if (event.isComposing) return null
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey

  if (event.code === 'Space') {
    const voice = mac ? event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey : event.ctrlKey && event.shiftKey && !event.altKey
    if (voice) return event.repeat ? null : 'voice'
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    if (plain && !focus.editable && !focus.activatesOnSpace) return event.repeat ? null : 'playPause'
    return null
  }

  if (mod && event.shiftKey && !event.altKey && !event.repeat) {
    for (const action of ['mark', 'insight', 'quiz', 'challenge'] as const) {
      if (event.code === (mac ? LETTER[action].mac : LETTER[action].other)) return action
    }
  }

  if (event.key === 'Escape' && focus.inPanel && !event.metaKey && !event.ctrlKey && !event.altKey) return 'returnToVideo'
  return null
}

/** Human-readable list for Settings and tooltips. */
export function shortcutList(mac: boolean): { action: ShortcutAction | 'send'; label: string; keys: string }[] {
  const mod = mac ? '⌘' : 'Ctrl+'
  const shift = mac ? '⇧' : 'Shift+'
  const combo = (code: string) => `${mod}${shift}${code.replace('Key', '')}`
  return [
    { action: 'playPause', label: 'Reproduzir / pausar', keys: 'Espaço' },
    { action: 'voice', label: 'Gravar / parar voz', keys: mac ? '⌥Espaço' : 'Ctrl+Shift+Espaço' },
    { action: 'send', label: 'Enviar mensagem', keys: mac ? 'Return ou ⌘Return' : 'Enter ou Ctrl+Enter' },
    { action: 'mark', label: 'Marcar este momento', keys: combo(mac ? LETTER.mark.mac : LETTER.mark.other) },
    { action: 'insight', label: 'Salvar insight', keys: combo(mac ? LETTER.insight.mac : LETTER.insight.other) },
    { action: 'quiz', label: 'Quiz rápido', keys: combo(mac ? LETTER.quiz.mac : LETTER.quiz.other) },
    { action: 'challenge', label: 'Desafiar a ideia deste momento', keys: combo(mac ? LETTER.challenge.mac : LETTER.challenge.other) },
    { action: 'returnToVideo', label: 'Fechar sobreposição / voltar ao vídeo', keys: 'Esc' },
  ]
}

const SPACE_CONTROLS = new Set(['BUTTON', 'A', 'SELECT', 'SUMMARY'])
const SPACE_ROLES = new Set(['button', 'tab', 'checkbox', 'switch', 'menuitem', 'radio', 'option', 'link'])

export function focusContext(target: EventTarget | null): FocusContext {
  const el = target instanceof HTMLElement ? target : null
  if (!el) return { editable: false, activatesOnSpace: false, inPanel: false }
  const editable =
    el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'range'].includes((el as HTMLInputElement).type))
  const inputControl = el.tagName === 'INPUT' && !editable
  const activatesOnSpace = SPACE_CONTROLS.has(el.tagName) || inputControl || SPACE_ROLES.has(el.getAttribute('role') ?? '')
  return { editable, activatesOnSpace, inPanel: el.closest('[data-companion-panel]') !== null }
}
