import type { TranscriptSegment, Video, VideoChapter } from '@lens/schemas'
import { create } from 'zustand'
import { ApiRequestError } from '../lib/api'
import { videosApi } from '../lib/videos-api'

/** Transcript is usable for temporal context once segments exist (embedding may lag). */
export function transcriptUsable(video: Video | null): boolean {
  return video?.transcriptStatus === 'ready' || video?.transcriptStatus === 'embedding'
}

const IN_PROGRESS = new Set(['pending', 'fetching', 'chunking'])
const POLL_MS = 1500

interface VideoState {
  video: Video | null
  chapters: VideoChapter[]
  segments: TranscriptSegment[]
  loadError: string | null
  load: (videoId: string) => Promise<void>
  refresh: () => Promise<void>
  importTranscript: (format: 'vtt' | 'srt', content: string) => Promise<void>
  retryTranscript: () => Promise<void>
  clear: () => void
}

let pollTimer: ReturnType<typeof setTimeout> | null = null

export const useVideoStore = create<VideoState>((set, get) => {
  const schedulePoll = () => {
    if (pollTimer) clearTimeout(pollTimer)
    const video = get().video
    // "embedding" with an error means it is waiting for the API key: nothing to poll for.
    const embeddingInProgress = video?.transcriptStatus === 'embedding' && video.transcriptError === null
    if (video && (IN_PROGRESS.has(video.transcriptStatus) || embeddingInProgress)) {
      pollTimer = setTimeout(() => void get().refresh(), POLL_MS)
    }
  }

  const loadTranscript = async (video: Video) => {
    if (!transcriptUsable(video) || get().segments.length > 0) return
    const [transcript, chapters] = await Promise.all([videosApi.transcript(video.id), videosApi.chapters(video.id)])
    if (get().video?.id === video.id) set({ segments: transcript.segments, chapters })
  }

  return {
    video: null,
    chapters: [],
    segments: [],
    loadError: null,
    load: async (videoId) => {
      set({ video: null, segments: [], chapters: [], loadError: null })
      try {
        const video = await videosApi.get(videoId)
        set({ video })
        await loadTranscript(video)
      } catch (error) {
        set({ loadError: error instanceof ApiRequestError ? error.message : 'Falha ao carregar o vídeo.' })
      }
      schedulePoll()
    },
    refresh: async () => {
      const current = get().video
      if (!current) return
      try {
        const video = await videosApi.get(current.id)
        if (get().video?.id !== video.id) return
        set({ video })
        await loadTranscript(video)
      } catch {
        // Transient: keep polling.
      }
      schedulePoll()
    },
    importTranscript: async (format, content) => {
      const current = get().video
      if (!current) return
      const video = await videosApi.importTranscript(current.id, { format, content })
      set({ video, segments: [] })
      schedulePoll()
    },
    retryTranscript: async () => {
      const current = get().video
      if (!current) return
      set({ video: await videosApi.retryTranscript(current.id) })
      schedulePoll()
    },
    clear: () => {
      if (pollTimer) clearTimeout(pollTimer)
      set({ video: null, segments: [], chapters: [], loadError: null })
    },
  }
})
