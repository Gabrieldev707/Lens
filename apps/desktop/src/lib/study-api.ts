import {
  ResumeBundleSchema,
  SessionSummarySchema,
  StudySessionSchema,
  ThreadSchema,
  TimelineMarkerSchema,
  type CreateMarkerRequest,
  type UpdateMarkerRequest,
} from '@lens/schemas'
import { z } from 'zod'
import { api } from './api'

export const markersApi = {
  list: (videoId: string) => api('GET', `/v1/videos/${videoId}/markers`, { schema: z.array(TimelineMarkerSchema) }),
  create: (sessionId: string, body: CreateMarkerRequest) =>
    api('POST', `/v1/sessions/${sessionId}/markers`, { body, schema: TimelineMarkerSchema }),
  update: (id: string, body: UpdateMarkerRequest) => api('PATCH', `/v1/markers/${id}`, { body, schema: TimelineMarkerSchema }),
  remove: (id: string) => api('DELETE', `/v1/markers/${id}`),
}

export const resumeApi = {
  candidate: () => api('GET', '/v1/sessions/resume-candidate', { schema: z.object({ bundle: ResumeBundleSchema.nullable() }) }),
  bundle: (sessionId: string) => api('GET', `/v1/sessions/${sessionId}/resume`, { schema: ResumeBundleSchema }),
  threads: (sessionId: string) => api('GET', `/v1/sessions/${sessionId}/threads`, { schema: z.array(ThreadSchema) }),
  summarize: (sessionId: string) => api('POST', `/v1/sessions/${sessionId}/summary`, { schema: SessionSummarySchema }),
  complete: (sessionId: string) => api('POST', `/v1/sessions/${sessionId}/complete`, { schema: StudySessionSchema }),
}
