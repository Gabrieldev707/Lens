import { Play } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { speechPlayer } from './speech'
import { useVoiceStore } from '../../stores/voice'
import { useEscape } from '../../lib/escape-stack'

/**
 * Voice feedback inside the companion panel: transcription failures with retry (spec §65:
 * retry / edit manually), and the offer to resume the video after an answer (§6.3).
 */
export function VoiceNotices() {
  const phase = useVoiceStore((s) => s.phase)
  const speechError = useSyncExternalStore((listener) => speechPlayer.onError(listener), () => speechPlayer.error)
  const error = useVoiceStore((s) => s.error)
  const failed = useVoiceStore((s) => s.failedRecording)
  const retry = useVoiceStore((s) => s.retry)
  const discard = useVoiceStore((s) => s.discardFailed)
  const resumeOffer = useVoiceStore((s) => s.resumeOffer)
  const resumeVideo = useVoiceStore((s) => s.resumeVideo)
  const dismissResume = useVoiceStore((s) => s.dismissResume)

  if (phase === 'idle' && !error && !resumeOffer && !speechError) return null
  return (
    <div className="shrink-0 space-y-2 px-3 pt-3">
      {phase !== 'idle' && <VoiceActivity phase={phase} />}
      {speechError && (
        <div role="alert" className="rounded-panel bg-raised/70 px-3.5 py-3 text-ui">
          <p>{speechError}</p>
          <button type="button" onClick={() => speechPlayer.clearError()} className="mt-2 text-secondary hover:text-label">Ok</button>
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-[14px] bg-raised/70 px-3.5 py-3 text-ui">
          <p className="text-label">{error}</p>
          <div className="mt-2 flex gap-3">
            {failed && (
              <button type="button" onClick={() => void retry()} className="text-focus hover:underline">
                Tentar transcrever de novo
              </button>
            )}
            {failed && (
              <button
                type="button"
                onClick={() => {
                  discard()
                  document.getElementById('companion-input')?.focus()
                }}
                className="text-focus hover:underline"
              >
                Digitar a pergunta
              </button>
            )}
            <button type="button" onClick={discard} className="text-secondary hover:text-label">
              {failed ? 'Descartar gravação' : 'Ok'}
            </button>
          </div>
        </div>
      )}
      {resumeOffer && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={resumeVideo}
            className="flex h-8 items-center gap-2 rounded-full bg-raised px-3 text-ui text-label transition-colors hover:bg-hover"
          >
            <Play size={13} fill="currentColor" strokeWidth={0} />
            Continuar o vídeo
          </button>
          <button type="button" onClick={dismissResume} className="text-caption text-tertiary hover:text-secondary">
            Agora não
          </button>
        </div>
      )}
    </div>
  )
}

/** Permission requests and uploads may take time: cancellation must stay reachable. */
function VoiceActivity({ phase }: { phase: 'starting' | 'recording' | 'transcribing' }) {
  const cancel = useVoiceStore((s) => s.cancel)
  useEscape(cancel)
  const text = phase === 'starting'
    ? 'Aguardando o microfone. Se o navegador pedir permissão, escolha permitir para gravar.'
    : phase === 'recording' ? 'Gravando sua pergunta. Toque no microfone para transcrever.' : 'Transcrevendo sua gravação…'
  return (
    <div className="rounded-panel bg-raised/70 px-3.5 py-3 text-ui">
      <p role="status">{text}</p>
      <button type="button" onClick={cancel} className="mt-2 text-secondary hover:text-label">Cancelar gravação</button>
    </div>
  )
}
