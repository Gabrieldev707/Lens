import { useRef, useState } from 'react'
import { ApiRequestError } from '../../lib/api'
import { useVideoStore } from '../../stores/video'

const STAGE_LABEL: Record<string, string> = {
  pending: 'Preparando a transcrição…',
  fetching: 'Buscando as legendas do vídeo…',
  chunking: 'Organizando a transcrição por trechos…',
  embedding: 'Indexando a transcrição para busca…',
}

/**
 * Ingestion state as the user needs to see it (spec §65): progress while it runs, a
 * clear way forward when captions are missing or ingestion failed.
 */
export function TranscriptStatus() {
  const video = useVideoStore((s) => s.video)
  const importTranscript = useVideoStore((s) => s.importTranscript)
  const retry = useVideoStore((s) => s.retryTranscript)
  const fileRef = useRef<HTMLInputElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!video) return null
  const { transcriptStatus: status, transcriptError } = video
  if (status === 'ready') return null

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const format = file.name.toLowerCase().endsWith('.srt') ? 'srt' : 'vtt'
    setBusy(true)
    setError(null)
    try {
      await importTranscript(format, await file.text())
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Não foi possível importar o arquivo.')
    } finally {
      setBusy(false)
    }
  }

  if (status === 'embedding' && transcriptError) {
    return (
      <p
        className="flex shrink-0 items-center gap-1.5 px-4 pb-2 text-caption text-tertiary"
        title="Sem embeddings configurados, o companion usa o trecho em volta do momento atual; a busca por assunto no vídeo inteiro fica desligada."
      >
        <span aria-hidden className="size-1.5 rounded-full bg-marker-insight/80" />
        Contexto local ativo · busca semântica indisponível
      </p>
    )
  }

  if (status === 'unavailable' || status === 'failed') {
    return (
      <Banner tone="attention">
        <p>{transcriptError ?? 'A transcrição não está disponível.'}</p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className={buttonClass}>
            {busy ? 'Importando…' : 'Importar legenda (VTT ou SRT)'}
          </button>
          {status === 'failed' && (
            <button type="button" onClick={() => void retry()} className={buttonClass}>
              Tentar de novo
            </button>
          )}
        </div>
        <input ref={fileRef} type="file" accept=".vtt,.srt,text/vtt" className="hidden" onChange={onFile} />
        {error && (
          <p role="alert" className="mt-2 text-danger">
            {error}
          </p>
        )}
      </Banner>
    )
  }

  return (
    <p role="status" className="flex shrink-0 items-center gap-1.5 px-4 pb-2 text-caption text-tertiary">
      <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-focus" />
      {STAGE_LABEL[status] ?? 'Preparando…'}
    </p>
  )
}

const buttonClass =
  'h-7 rounded-control border border-separator bg-raised px-2.5 text-ui text-label transition-colors hover:bg-hover disabled:opacity-50'

function Banner({ children, tone = 'quiet' }: { children: React.ReactNode; tone?: 'quiet' | 'attention' }) {
  return (
    <div className={`mx-3 mb-2 shrink-0 rounded-[12px] bg-raised/60 px-3.5 py-3 text-caption ${tone === 'attention' ? 'text-label' : 'text-secondary'}`}>
      {children}
    </div>
  )
}
