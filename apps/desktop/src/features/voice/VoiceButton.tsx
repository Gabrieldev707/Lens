import { Loader2, Mic } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { altKey, isMac } from '../../lib/platform'
import { useVoiceStore } from '../../stores/voice'
import { voiceLevel } from './recorder'

export const VOICE_SHORTCUT_LABEL = isMac ? `${altKey} Espaço` : 'Ctrl Shift Espaço'

/**
 * Tap to record, tap again to send (spec §6.1). The ring follows the input level so the
 * user sees the microphone is working; the state is also said in text (§66).
 */
export function VoiceButton() {
  const phase = useVoiceStore((s) => s.phase)
  const toggle = useVoiceStore((s) => s.toggle)
  const recording = phase === 'recording'

  const label =
    phase === 'recording' ? 'Parar e enviar' : phase === 'transcribing' ? 'Transcrevendo…' : phase === 'starting' ? 'Abrindo o microfone…' : 'Voz'

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={phase === 'transcribing' || phase === 'starting'}
      aria-pressed={recording}
      title={`Gravar pergunta por voz (${VOICE_SHORTCUT_LABEL})`}
      className={`relative flex h-8 items-center gap-1.5 rounded-full pl-2.5 pr-3.5 text-ui font-medium transition-colors duration-150 disabled:opacity-70 ${
        recording ? 'bg-focus text-window shadow-[0_0_16px_-4px_var(--color-focus)]' : 'bg-focus-dim text-label hover:bg-focus/25'
      }`}
    >
      <span className="relative flex size-5 items-center justify-center">
        {phase === 'transcribing' || phase === 'starting' ? (
          <Loader2 size={15} className="animate-spin" />
        ) : recording ? (
          <VoiceWaveform />
        ) : (
          <Mic size={15} strokeWidth={1.9} />
        )}
      </span>
      <span>{recording ? 'Parar gravação' : label}</span>
      {recording && <Elapsed />}
    </button>
  )
}

/** Five restrained bars show real input level while the microphone is recording. */
export function VoiceWaveform() {
  const bars = useRef<Array<HTMLSpanElement | null>>([])
  useEffect(() => voiceLevel.subscribe((level) => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    for (let i = 0; i < bars.current.length; i++) {
      const bar = bars.current[i]
      if (bar) bar.style.height = `${4 + Math.round(level * ([9, 15, 19, 15, 9][i] ?? 9))}px`
    }
  }), [])
  return (
    <span aria-hidden className="flex h-5 items-center justify-center gap-[2px]">
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} ref={(element) => { bars.current[i] = element }} className="w-[2px] rounded-full bg-current transition-[height] duration-75" style={{ height: 4 }} />
      ))}
    </span>
  )
}

function Elapsed() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 250)
    return () => clearInterval(timer)
  }, [])
  return <span className="tabular opacity-80">{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}</span>
}
