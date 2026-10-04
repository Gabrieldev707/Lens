import type { Hypothesis, Memory, OpenQuestion, Quiz } from '@lens/schemas'

export interface TeachingTopic {
  id: string
  text: string
  reason: string
  timestampMs: number | null
}

/** Existing evidence guides the next step; it does not certify mastery. */
export function teachingTopics(videoId: string, sessionId: string, hypotheses: Hypothesis[], questions: OpenQuestion[], memories: Memory[], quiz: Quiz | null) {
  const supported: TeachingTopic[] = hypotheses.filter((h) => h.videoId === videoId && h.status === 'supported')
    .map((h) => ({ id: h.id, text: h.statement, reason: 'Hipótese com apoio registrado', timestampMs: h.timestampMs }))
  const gaps: TeachingTopic[] = []
  if (quiz?.sessionId === sessionId) {
    for (const question of quiz.questions) {
      if (!question.attempt) continue
      const topic = { id: question.id, text: question.prompt, timestampMs: question.attempt.feedback.revisitMs ?? question.sourceStartMs }
      if (question.attempt.verdict === 'correct') supported.push({ ...topic, reason: 'Resposta correta neste quiz' })
      else gaps.push({ ...topic, reason: question.attempt.feedback.whatWasMissing || question.attempt.feedback.summary })
    }
    if (quiz.weakness) gaps.push({ id: quiz.id, text: quiz.weakness.weakness, reason: quiz.weakness.suggestion, timestampMs: quiz.weakness.revisitMs })
  }
  gaps.push(...memories.filter((m) => m.sourceVideoId === videoId && m.memoryType === 'weakness')
    .map((m) => ({ id: m.id, text: m.content, reason: 'Dificuldade registrada no estudo', timestampMs: m.sourceTimestampMs })))
  gaps.push(...questions.filter((q) => q.videoId === videoId && q.status === 'open')
    .map((q) => ({ id: q.id, text: q.question, reason: 'Pergunta ainda aberta', timestampMs: q.timestampMs })))
  gaps.push(...hypotheses.filter((h) => h.videoId === videoId && h.status === 'challenged')
    .map((h) => ({ id: h.id, text: h.statement, reason: 'Hipótese contestada: vale revisar a evidência', timestampMs: h.timestampMs })))
  return { supported, gaps }
}

export function teachingPrompt(topic: TeachingTopic, action: 'explain' | 'example' | 'diagram' | 'test'): string {
  const instruction = {
    explain: 'Explique passo a passo', example: 'Dê um exemplo concreto',
    diagram: 'Mostre um diagrama para explicar', test: 'Faça uma pergunta para testar minha compreensão de',
  }[action]
  return `${instruction} este ponto do meu estudo: ${topic.text}\nMotivo da revisão: ${topic.reason}\nUse o material estudado e cite a proveniência. Se não houver contexto suficiente, explique essa limitação. Não trate a hipótese como verdade nem declare domínio sem evidência.`
}
