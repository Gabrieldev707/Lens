const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
])

export interface ParsedYouTubeUrl {
  videoId: string
  /** Start position encoded in the URL (`t=` / `start=`), if any. */
  startMs: number | null
}

/**
 * Extracts the video id from any common YouTube URL shape, or accepts a bare id.
 * Returns `null` when the input is not a recognizable YouTube video reference.
 */
export function parseYouTubeUrl(input: string): ParsedYouTubeUrl | null {
  const trimmed = input.trim()
  if (YOUTUBE_ID.test(trimmed)) return { videoId: trimmed, startMs: null }

  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    return null
  }
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null

  let candidate: string | null = null
  if (url.hostname.toLowerCase() === 'youtu.be') {
    candidate = url.pathname.split('/')[1] ?? null
  } else if (url.pathname === '/watch') {
    candidate = url.searchParams.get('v')
  } else {
    const [, kind, id] = url.pathname.split('/')
    if (kind === 'embed' || kind === 'shorts' || kind === 'live' || kind === 'v') candidate = id ?? null
  }
  if (!candidate || !YOUTUBE_ID.test(candidate)) return null

  return { videoId: candidate, startMs: parseStartParam(url.searchParams.get('t') ?? url.searchParams.get('start')) }
}

/** Parses YouTube start params: `90`, `90s`, `1m30s`, `1h2m3s`. */
function parseStartParam(value: string | null): number | null {
  if (!value) return null
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value)
  if (!match || match[0] === '') return null
  const [, h = '0', m = '0', s = '0'] = match
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000
}

export function youTubeWatchUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`
}

export function youTubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
}
