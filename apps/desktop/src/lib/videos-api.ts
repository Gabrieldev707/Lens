import {
  TranscriptResponseSchema,
  VideoChapterSchema,
  VideoLibraryItemSchema,
  VideoSchema,
  type ImportTranscriptRequest,
} from '@lens/schemas'
import { z } from 'zod'
import { api } from './api'

export const videosApi = {
  create: (url: string) => api('POST', '/v1/videos', { body: { url }, schema: VideoSchema }),
  library: () => api('GET', '/v1/videos', { schema: z.array(VideoLibraryItemSchema) }),
  get: (id: string) => api('GET', `/v1/videos/${id}`, { schema: VideoSchema }),
  chapters: (id: string) => api('GET', `/v1/videos/${id}/chapters`, { schema: z.array(VideoChapterSchema) }),
  // Large payload (thousands of lines): skip response validation, the server owns the shape.
  transcript: async (id: string) => TranscriptResponseSchema.parse(await api('GET', `/v1/videos/${id}/transcript`)),
  importTranscript: (id: string, body: ImportTranscriptRequest) =>
    api('POST', `/v1/videos/${id}/transcript/import`, { body, schema: VideoSchema }),
  retryTranscript: (id: string) => api('POST', `/v1/videos/${id}/transcript/retry`, { schema: VideoSchema }),
  reportDuration: (id: string, durationMs: number) =>
    api('PATCH', `/v1/videos/${id}`, { body: { durationMs }, schema: VideoSchema }),
}
