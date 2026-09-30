/** True inside the Tauri webview (false in a plain browser during development). */
export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent)

/** Modifier label for shortcuts: ⌘ on macOS, Ctrl elsewhere (spec §50 avoids macOS conflicts). */
export const modKey = isMac ? '⌘' : 'Ctrl'
export const altKey = isMac ? '⌥' : 'Alt'
