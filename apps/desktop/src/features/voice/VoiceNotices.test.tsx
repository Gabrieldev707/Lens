import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useVoiceStore } from '../../stores/voice'
import { VoiceNotices } from './VoiceNotices'

const originalCancel = useVoiceStore.getState().cancel
afterEach(() => {
  useVoiceStore.setState({ phase: 'idle', cancel: originalCancel })
  document.body.replaceChildren()
})

describe('voice cancellation controls', () => {
  it.each(['starting', 'recording', 'transcribing'] as const)('allows cancelling %s by button and Escape', async (phase) => {
    const cancel = vi.fn()
    useVoiceStore.setState({ phase, cancel, error: null, resumeOffer: false })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(<VoiceNotices />))
    const button = host.querySelector('button')
    expect(button?.textContent).toBe('Cancelar gravação')
    expect(host.querySelector('[role="status"]')?.textContent).toBeTruthy()
    await act(async () => button?.click())
    expect(cancel).toHaveBeenCalledOnce()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(cancel).toHaveBeenCalledTimes(2)
    await act(async () => root.unmount())
  })
})
