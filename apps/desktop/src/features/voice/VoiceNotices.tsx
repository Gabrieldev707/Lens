import { Play } from 'lucide-react'
import { useVoiceStore } from '../../stores/voice'

/**
 * Voice feedback inside the companion panel: transcription failures with retry (spec §65:
 * retry / edit manually), and the offer to resume the video after an answer (§6.3).
 */
export function VoiceNotices() {
  const error = useVoiceStore((s) => s.error)
  const failed = useVoiceStore((s) => s.failedRecording)
  const retry = useVoiceStore((s) => s.retry)
  const discard = useVoiceStore((s) => s.discardFailed)
  const resumeOffer = useVoiceStore((s) => s.resumeOffer)
  const resumeVideo = useVoiceStore((s) => s.resumeVideo)
  const dismissResume = useVoiceStore((s) => s.dismissResume)

  if (!error && !resumeOffer) return null
  return (
    <div className="shrink-0 space-y-2 px-3 pt-3">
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
