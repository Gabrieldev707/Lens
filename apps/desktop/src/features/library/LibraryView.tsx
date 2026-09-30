import { formatTimestamp, parseYouTubeUrl } from '@lens/domain'
import type { VideoLibraryItem } from '@lens/schemas'
import { useEffect, useState } from 'react'
import { ApiRequestError } from '../../lib/api'
import { videosApi } from '../../lib/videos-api'
import { useUiStore } from '../../stores/ui'

/** Home: paste a YouTube link to start (spec §7.1), or pick a video studied before. */
export function LibraryView() {
  const openStudy = useUiStore((s) => s.openStudy)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [items, setItems] = useState<VideoLibraryItem[] | null>(null)

  useEffect(() => {
    videosApi
      .library()
      .then(setItems)
      .catch(() => setItems([]))
  }, [])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    const parsed = parseYouTubeUrl(value)
    if (!parsed) {
      setError('Esse link não parece ser de um vídeo do YouTube.')
      return
    }
    setError(null)
    setBusy(true)
    try {
      const video = await videosApi.create(value)
      openStudy({ videoId: video.id, sourceId: video.sourceId, title: video.title, startMs: parsed.startMs })
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : 'Não foi possível abrir o vídeo.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-3 mb-3 flex flex-1 justify-center overflow-y-auto rounded-panel bg-panel/40 px-8 pb-16 pt-[12vh]">
      <div className="w-full max-w-3xl">
        <h1 className="font-display text-headline font-medium text-label">O que vamos estudar?</h1>
        <form onSubmit={submit} className="mt-6 flex max-w-xl gap-1.5 rounded-[14px] bg-panel p-1.5 shadow-[var(--shadow-surface)] transition-shadow focus-within:shadow-[var(--shadow-surface),0_0_0_1px_var(--color-focus)]">
          <label htmlFor="video-url" className="sr-only">
            Link do vídeo do YouTube
          </label>
          <input
            id="video-url"
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="Cole o link de um vídeo do YouTube"
            aria-invalid={error !== null}
            aria-describedby={error ? 'video-url-error' : undefined}
            className="h-10 min-w-0 flex-1 rounded-[10px] bg-transparent px-3 text-body text-label outline-none placeholder:text-tertiary"
          />
          <button
            type="submit"
            disabled={value.trim() === '' || busy}
            className="h-10 rounded-[10px] bg-label px-4 text-ui font-medium text-window transition-opacity duration-150 hover:opacity-90 disabled:opacity-40"
          >
            {busy ? 'Abrindo…' : 'Abrir vídeo'}
          </button>
        </form>
        {error && (
          <p id="video-url-error" role="alert" className="mt-2 text-ui text-danger">
            {error}
          </p>
        )}

        {items && items.length > 0 && (
          <section aria-labelledby="library-heading" className="mt-16">
            <h2 id="library-heading" className="text-title font-medium text-label">
              Seus vídeos
            </h2>
            <ul className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-x-5 gap-y-7">
              {items.map(({ video, lastSession }) => (
                <li key={video.id}>
                  <button
                    type="button"
                    onClick={() =>
                      openStudy({
                        videoId: video.id,
                        sourceId: video.sourceId,
                        title: video.title,
                        startMs: null,
                      })
                    }
                    className="group w-full text-left"
                  >
                    <div className="relative aspect-video overflow-hidden rounded-[12px] bg-raised shadow-[var(--shadow-surface)] transition-transform duration-200 group-hover:-translate-y-0.5">
                      {video.thumbnailUrl && (
                        <img src={video.thumbnailUrl} alt="" className="h-full w-full object-cover opacity-90 transition-opacity group-hover:opacity-100" />
                      )}
                      {video.durationMs !== null && (
                        <span className="tabular absolute bottom-1.5 right-1.5 rounded bg-black/75 px-1.5 text-caption text-label">
                          {formatTimestamp(video.durationMs)}
                        </span>
                      )}
                    </div>
                    <p className="mt-2 line-clamp-2 text-ui font-medium text-label">{video.title}</p>
                    {video.channelName && <p className="mt-0.5 text-caption text-secondary">{video.channelName}</p>}
                    {lastSession && !lastSession.completedAt && lastSession.currentPositionMs > 0 && (
                      <p className="tabular mt-0.5 text-caption text-focus">Parou em {formatTimestamp(lastSession.currentPositionMs)}</p>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  )
}
