import { MessageSchema, StudySessionSchema } from '@lens/schemas'
import { z } from 'zod'
import { api } from './api'

export const sessionsApi = {
  open: (videoId: string) => api('POST', '/v1/sessions', { body: { videoId }, schema: StudySessionSchema }),
  get: (id: string) => api('GET', `/v1/sessions/${id}`, { schema: StudySessionSchema }),
  updatePosition: (id: string, positionMs: number, observedAt: string) =>
    api('PATCH', `/v1/sessions/${id}/position`, { body: { positionMs, observedAt }, schema: StudySessionSchema }),
  messages: (id: string) => api('GET', `/v1/sessions/${id}/messages?limit=100`, { schema: z.array(MessageSchema) }),
}
