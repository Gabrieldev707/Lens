import {
  HypothesisEventSchema,
  HypothesisSchema,
  MemorySchema,
  OpenQuestionSchema,
  RelevantOpenQuestionSchema,
  type UpdateHypothesisRequest,
  type UpdateOpenQuestionRequest,
} from '@lens/schemas'
import { z } from 'zod'
import { api } from './api'

export const memoryApi = {
  hypotheses: (videoId?: string) =>
    api('GET', `/v1/hypotheses${videoId ? `?videoId=${videoId}` : ''}`, { schema: z.array(HypothesisSchema) }),
  hypothesisEvents: (id: string) => api('GET', `/v1/hypotheses/${id}/events`, { schema: z.array(HypothesisEventSchema) }),
  updateHypothesis: (id: string, body: UpdateHypothesisRequest) =>
    api('PATCH', `/v1/hypotheses/${id}`, { body, schema: HypothesisSchema }),
  openQuestions: (status = 'open') =>
    api('GET', `/v1/open-questions?status=${status}`, { schema: z.array(OpenQuestionSchema) }),
  updateOpenQuestion: (id: string, body: UpdateOpenQuestionRequest) =>
    api('PATCH', `/v1/open-questions/${id}`, { body, schema: OpenQuestionSchema }),
  relevantOpenQuestion: (sessionId: string, positionMs: number) =>
    api('GET', `/v1/sessions/${sessionId}/open-questions/relevant?positionMs=${Math.round(positionMs)}`, {
      schema: RelevantOpenQuestionSchema,
    }),
  markSurfaced: (id: string, sessionId: string) => api('POST', `/v1/open-questions/${id}/surfaced`, { body: { sessionId } }),
  memories: (videoId: string) => api('GET', `/v1/memories?videoId=${videoId}`, { schema: z.array(MemorySchema) }),
  deleteMemory: (id: string) => api('DELETE', `/v1/memories/${id}`),
}
