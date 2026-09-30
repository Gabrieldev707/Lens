import { QuizAnswerResponseSchema, QuizSchema, type QuizAnswerRequest } from '@lens/schemas'
import { z } from 'zod'
import { api } from './api'

export const quizApi = {
  start: (sessionId: string, scope: 'recent' | 'video', positionMs: number) =>
    api('POST', `/v1/sessions/${sessionId}/quizzes`, { body: { scope, positionMs }, schema: QuizSchema }),
  active: (sessionId: string) =>
    api('GET', `/v1/sessions/${sessionId}/quizzes/active`, { schema: z.object({ quiz: QuizSchema.nullable() }) }),
  answer: (questionId: string, body: QuizAnswerRequest) =>
    api('POST', `/v1/quiz-questions/${questionId}/attempts`, { body, schema: QuizAnswerResponseSchema }),
  complete: (quizId: string) => api('POST', `/v1/quizzes/${quizId}/complete`, { schema: QuizSchema }),
}
