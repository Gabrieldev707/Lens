import { z } from 'zod'
import { IdSchema, IsoDateSchema, TimestampMsSchema } from './common'

export const VideoSourceTypeSchema = z.enum(['youtube'])
export type VideoSourceType = z.infer<typeof VideoSourceTypeSchema>

/**
 * Lifecycle of transcript ingestion (spec §7.1 steps 4–6).
 * `unavailable` = no captions could be acquired; the user can import one manually.
 */
export const TranscriptStatusSchema = z.enum([
  'pending',
  'fetching',
  'chunking',
  'embedding',
  'ready',
  'unavailable',
  'failed',
])
export type TranscriptStatus = z.infer<typeof TranscriptStatusSchema>

export const TranscriptSourceSchema = z.enum(['youtube_manual', 'youtube_asr', 'user_import'])
export type TranscriptSource = z.infer<typeof TranscriptSourceSchema>

export const VideoSchema = z.object({
  id: IdSchema,
  sourceType: VideoSourceTypeSchema,
  sourceId: z.string(),
  sourceUrl: z.string(),
  title: z.string(),
  channelName: z.string().nullable(),
  durationMs: TimestampMsSchema.nullable(),
  thumbnailUrl: z.string().nullable(),
  transcriptStatus: TranscriptStatusSchema,
  transcriptSource: TranscriptSourceSchema.nullable(),
  transcriptLanguage: z.string().nullable(),
  transcriptError: z.string().nullable(),
  createdAt: IsoDateSchema,
})
export type Video = z.infer<typeof VideoSchema>

export const CreateVideoRequestSchema = z.object({
  url: z.string().min(1).max(2048),
})
export type CreateVideoRequest = z.infer<typeof CreateVideoRequestSchema>

export const VideoChapterSchema = z.object({
  id: IdSchema,
  startMs: TimestampMsSchema,
  endMs: TimestampMsSchema.nullable(),
  title: z.string(),
})
export type VideoChapter = z.infer<typeof VideoChapterSchema>

export const TranscriptSegmentSchema = z.object({
  seq: z.number().int().nonnegative(),
  startMs: TimestampMsSchema,
  endMs: TimestampMsSchema,
  text: z.string(),
})
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>

export const TranscriptResponseSchema = z.object({
  videoId: IdSchema,
  status: TranscriptStatusSchema,
  segments: z.array(TranscriptSegmentSchema),
})
export type TranscriptResponse = z.infer<typeof TranscriptResponseSchema>

export const ImportTranscriptRequestSchema = z.object({
  format: z.enum(['vtt', 'srt']),
  content: z.string().min(1).max(5_000_000),
  language: z.string().max(16).optional(),
})
export type ImportTranscriptRequest = z.infer<typeof ImportTranscriptRequestSchema>

export const VideoLibraryItemSchema = z.object({
  video: VideoSchema,
  lastSession: z
    .object({
      id: IdSchema,
      currentPositionMs: TimestampMsSchema,
      lastActiveAt: IsoDateSchema,
      completedAt: IsoDateSchema.nullable(),
    })
    .nullable(),
})
export type VideoLibraryItem = z.infer<typeof VideoLibraryItemSchema>
