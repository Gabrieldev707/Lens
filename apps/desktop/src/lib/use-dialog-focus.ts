import { useEffect, type RefObject } from 'react'

/** Keep keyboard interaction inside a modal and return to its opener on dismissal. */
export function useDialogFocus(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const controls = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]',
    )).filter((element) => {
      if (element.tabIndex < 0 || element.getClientRects().length === 0 || element.closest('[inert]')) return false
      if (getComputedStyle(element).visibility === 'hidden') return false
      // Chromium gives descendants of closed details layout rectangles even though
      // they cannot receive focus. Only that details element's summary is visible.
      let closed = element.closest('details:not([open])')
      while (closed) {
        if (!closed.querySelector(':scope > summary')?.contains(element)) return false
        closed = closed.parentElement?.closest('details:not([open])') ?? null
      }
      return true
    })
    const focusFirst = () => (controls()[0] ?? dialog).focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const items = controls()
      const first = items[0]
      const last = items.at(-1)
      if (!first || !last) {
        event.preventDefault()
        dialog.focus()
      } else if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target)) focusFirst()
    }
    focusFirst()
    dialog.addEventListener('keydown', onKeyDown)
    document.addEventListener('focusin', onFocus)
    return () => {
      dialog.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('focusin', onFocus)
      if (opener?.isConnected) opener.focus()
    }
  }, [ref])
}
