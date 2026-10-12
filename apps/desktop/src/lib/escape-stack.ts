import { useEffect, useRef } from 'react'

/**
 * Esc closes only the topmost overlay (spec §50 "Esc closes overlays"): a settings sheet
 * over the resume card must not dismiss both. Overlays register in mount order.
 * The listener runs in the capture phase so an open overlay wins over window shortcuts
 * registered earlier (the study view's Esc "return to video" would otherwise consume it).
 */
const stack: { current: () => void }[] = []

function onKeyDown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
  const top = stack.at(-1)
  if (!top) return
  event.preventDefault()
  top.current()
}

export function pushEscape(handler: { current: () => void }): () => void {
  if (stack.length === 0) window.addEventListener('keydown', onKeyDown, true)
  stack.push(handler)
  return () => {
    const index = stack.lastIndexOf(handler)
    if (index !== -1) stack.splice(index, 1)
    if (stack.length === 0) window.removeEventListener('keydown', onKeyDown, true)
  }
}

/** Registers an overlay's close action while it is mounted. */
export function useEscape(onEscape: () => void): void {
  const handler = useRef(onEscape)
  useEffect(() => {
    handler.current = onEscape
  })
  useEffect(() => pushEscape(handler), [])
}
