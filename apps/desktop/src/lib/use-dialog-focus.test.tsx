import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDialogFocus } from './use-dialog-focus'

function Dialog() {
  const ref = useRef<HTMLDivElement>(null)
  useDialogFocus(ref)
  return <div ref={ref} role="dialog" tabIndex={-1}><button>Fechar</button><input aria-label="Nome" /><button>Salvar</button></div>
}

function CollapsedDialog() {
  const ref = useRef<HTMLDivElement>(null)
  useDialogFocus(ref)
  return <div ref={ref} role="dialog" tabIndex={-1}><button>Fechar</button><details><summary>Avançado</summary><input aria-label="Oculto" /><details><summary>Também oculto</summary></details></details></div>
}
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren() })

describe('modal keyboard focus', () => {
  it('wraps to the visible summary instead of controls inside closed details', async () => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(<CollapsedDialog />))
    const first = host.querySelector('button')
    const summary = host.querySelector('summary')
    first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(summary)
    summary?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(first)
    await act(async () => root.unmount())
  })
  it('focuses, wraps Tab in both directions, prevents escape and restores the opener', async () => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    const opener = document.createElement('button')
    const host = document.createElement('div')
    document.body.append(opener, host)
    opener.focus()
    const root = createRoot(host)
    await act(async () => root.render(<Dialog />))
    const [first, last] = host.querySelectorAll('button')
    expect(document.activeElement).toBe(first)
    first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(last)
    last?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(first)
    opener.focus()
    expect(document.activeElement).toBe(first)
    await act(async () => root.unmount())
    expect(document.activeElement).toBe(opener)
  })
})
