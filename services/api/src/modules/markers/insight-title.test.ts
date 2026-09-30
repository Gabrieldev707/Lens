import { describe, expect, it } from 'vitest'
import { stripInternalLabels } from '../companion/labels'
import { insightTitle, plainText } from './insight-title'

// The real challenge answer from the Etapa 2 session (docs/VALIDATION.md, step 5).
const QUESTION = 'Acho que a máscara causal existe basicamente pra economizar processamento no treino. Discorda de mim.'
const CHALLENGE = `

**Sua alegação em uma linha:** A máscara causal existe basicamente pra economizar processamento no treino.

**O que concordo:** Ela de fato reduz o custo computacional em relação a uma atenção não mascarada, então há um ganho de eficiência.

**O ponto fraco que desafio:** A suposição de que o propósito *principal* da máscara é eficiência. Ela é, acima de tudo, um **requisito de correção** para a tarefa de previsão do próximo token.

**Evidência:** O próprio vídeo em [43:23] diz explicitamente que o token na posição 5 "should not communicate with tokens in the sixth seventh and eighth location".

**Confiança: alta.** A máscara causal é um bloco fundamental para a tarefa de linguagem.`

describe('insight titles (Etapa 2 finding)', () => {
  it('takes the challenge, not the restated claim, and drops markdown', () => {
    const title = insightTitle(CHALLENGE, QUESTION)
    expect(title).toBe('A suposição de que o propósito principal da máscara é eficiência.')
    expect(title).not.toMatch(/\*|economizar processamento/)
  })

  it('falls back to the first sentence that does not restate the question', () => {
    const answer = 'Ele quer dizer que a posição 5 não deve olhar para as posições 6, 7 e 8. Isso é a **máscara causal**.'
    expect(insightTitle(answer, 'O que ele quis dizer com isso?')).toBe('Ele quer dizer que a posição 5 não deve olhar para as posições 6, 7 e 8.')
  })

  it('reads tables and lists as plain text', () => {
    const answer = '- **Eu**: posição 1\n\n| | Eu | amo |\n|---|---|---|\n| Eu | ✅ | ❌ |\n\nA matriz triangular impede olhar o futuro.'
    expect(plainText(answer)).toBe('Eu: posição 1\n\nA matriz triangular impede olhar o futuro.')
  })
})

describe('internal labels (Etapa 2 finding)', () => {
  it('names the thing instead of the label', () => {
    expect(stripInternalLabels('A discussão ainda está em torno de H1, com a questão de se a máscara é suficiente.')).toBe(
      'A discussão ainda está em torno de sua hipótese, com a questão de se a máscara é suficiente.',
    )
    expect(stripInternalLabels('A hipótese H2 foi apoiada (Q1) pelo estudo S3 e M1.')).toBe('A hipótese foi apoiada pelo estudo e uma memória.')
    expect(stripInternalLabels('Protocolo HTTP/2 e SHA1 não são rótulos.')).toBe('Protocolo HTTP/2 e SHA1 não são rótulos.')
  })
})
