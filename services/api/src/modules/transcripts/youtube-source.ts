import { youTubeThumbnailUrl } from '@lens/domain'
import { Innertube, Log } from 'youtubei.js'
import { AppError } from '../../lib/errors'
import { parseJson3 } from './json3'
import type { RawSegment } from './segments'

export interface CaptionTrack {
  languageCode: string
  kind: 'asr' | 'manual'
  name: string
  baseUrl: string
}

export interface YouTubeVideoInfo {
  sourceId: string
  title: string
  channelName: string | null
  durationMs: number | null
  thumbnailUrl: string | null
  description: string | null
  isLive: boolean
  captionTracks: CaptionTrack[]
  /** Caption track that belongs to the default audio track (the spoken language). */
  defaultCaptionIndex: number | null
}

/** Boundary to YouTube (ADR-003). Tests inject a fake; production uses InnerTube. */
export interface YouTubeSource {
  getVideo(sourceId: string): Promise<YouTubeVideoInfo>
  fetchCaptions(track: CaptionTrack): Promise<RawSegment[]>
}

/**
 * Picks the transcript most faithful to what is spoken:
 * manual track in the spoken language → the spoken-language track (usually ASR) →
 * manual track in a preferred language → any track.
 * Auto-dubbed videos expose ASR tracks for dubbed audio, so "first ASR" is wrong.
 */
export function selectCaptionTrack(
  tracks: readonly CaptionTrack[],
  defaultIndex: number | null,
  preferredLanguages: readonly string[] = ['pt', 'en'],
): CaptionTrack | null {
  if (tracks.length === 0) return null
  const primary = (code: string) => code.toLowerCase().split('-')[0] ?? code
  const spoken = (defaultIndex !== null ? tracks[defaultIndex] : undefined) ?? tracks.find((t) => t.kind === 'asr')
  if (spoken) {
    const manual = tracks.find((t) => t.kind === 'manual' && primary(t.languageCode) === primary(spoken.languageCode))
    return manual ?? spoken
  }
  for (const language of preferredLanguages) {
    const manual = tracks.find((t) => t.kind === 'manual' && primary(t.languageCode) === language)
    if (manual) return manual
  }
  return tracks[0] ?? null
}

/** InnerTube clients that currently return caption tracks (verified 2026-09-27, ADR-003). */
const CLIENTS = ['IOS', 'ANDROID'] as const
const INFO_TTL_MS = 5 * 60_000

export class InnertubeYouTubeSource implements YouTubeSource {
  private innertube: Promise<Innertube> | null = null
  private readonly cache = new Map<string, { info: YouTubeVideoInfo; at: number }>()

  constructor() {
    // youtubei.js logs parser drift warnings to the console; keep only real errors.
    Log.setLevel(Log.Level.ERROR)
  }

  async getVideo(sourceId: string): Promise<YouTubeVideoInfo> {
    const cached = this.cache.get(sourceId)
    if (cached && Date.now() - cached.at < INFO_TTL_MS) return cached.info

    const innertube = await this.client()
    let lastError: unknown = null
    let fallback: YouTubeVideoInfo | null = null
    for (const client of CLIENTS) {
      try {
        const info = await innertube.getBasicInfo(sourceId, { client })
        const status = info.playability_status?.status
        if (status === 'ERROR' || status === 'LOGIN_REQUIRED') {
          lastError = new AppError('not_found', info.playability_status?.reason ?? 'Vídeo indisponível')
          continue
        }
        const mapped = mapInfo(sourceId, info)
        if (mapped.captionTracks.length > 0) {
          this.cache.set(sourceId, { info: mapped, at: Date.now() })
          return mapped
        }
        fallback ??= mapped
      } catch (error) {
        lastError = error
      }
    }
    if (fallback) return fallback
    if (lastError instanceof AppError) throw lastError
    // InnerTube is unofficial; the official oEmbed endpoint still lets the user watch
    // the video and import a transcript manually.
    const oembed = await fetchOEmbed(sourceId)
    if (oembed) return oembed
    throw new AppError('upstream_unavailable', 'Não foi possível obter os dados do vídeo no YouTube', { cause: lastError })
  }

  async fetchCaptions(track: CaptionTrack): Promise<RawSegment[]> {
    const url = `${track.baseUrl.replace(/&fmt=[^&]*/g, '')}&fmt=json3`
    let response: Response
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(20_000) })
    } catch (error) {
      throw new AppError('upstream_unavailable', 'Falha ao baixar as legendas do YouTube', { cause: error })
    }
    if (!response.ok) throw new AppError('upstream_unavailable', `YouTube timedtext respondeu HTTP ${response.status}`)
    const body = await response.text()
    if (body.trim() === '') throw new AppError('upstream_unavailable', 'YouTube retornou legendas vazias')
    return parseJson3(JSON.parse(body))
  }

  private client(): Promise<Innertube> {
    this.innertube ??= Innertube.create({ retrieve_player: false, generate_session_locally: true }).catch((error) => {
      this.innertube = null
      throw error
    })
    return this.innertube
  }
}

async function fetchOEmbed(sourceId: string): Promise<YouTubeVideoInfo | null> {
  try {
    const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${sourceId}`)}`
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!response.ok) return null
    const body = (await response.json()) as { title?: unknown; author_name?: unknown }
    return {
      sourceId,
      title: typeof body.title === 'string' ? body.title : 'Vídeo sem título',
      channelName: typeof body.author_name === 'string' ? body.author_name : null,
      durationMs: null,
      thumbnailUrl: youTubeThumbnailUrl(sourceId),
      description: null,
      isLive: false,
      captionTracks: [],
      defaultCaptionIndex: null,
    }
  } catch {
    return null
  }
}

type BasicInfo = Awaited<ReturnType<Innertube['getBasicInfo']>>

function mapInfo(sourceId: string, info: BasicInfo): YouTubeVideoInfo {
  const basic = info.basic_info
  const tracks: CaptionTrack[] = (info.captions?.caption_tracks ?? []).map((track) => ({
    languageCode: track.language_code,
    kind: track.kind === 'asr' ? 'asr' : 'manual',
    name: track.name?.toString() ?? track.language_code,
    baseUrl: track.base_url,
  }))
  const audioTracks = info.captions?.audio_tracks ?? []
  const defaultAudio = audioTracks[info.captions?.default_audio_track_index ?? 0]
  const defaultCaption = defaultAudio?.default_caption_track_index
  return {
    sourceId,
    title: basic.title ?? 'Vídeo sem título',
    channelName: basic.author ?? basic.channel?.name ?? null,
    durationMs: typeof basic.duration === 'number' && basic.duration > 0 ? basic.duration * 1000 : null,
    thumbnailUrl: youTubeThumbnailUrl(sourceId),
    description: basic.short_description ?? null,
    isLive: Boolean(basic.is_live),
    captionTracks: tracks,
    defaultCaptionIndex: typeof defaultCaption === 'number' && defaultCaption < tracks.length ? defaultCaption : null,
  }
}
