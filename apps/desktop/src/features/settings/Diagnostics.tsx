import { TelemetrySummarySchema, type TelemetrySummary } from '@lens/schemas'
import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { flush } from '../../lib/telemetry'
import { Section } from './Section'

/** Plain names for the latency metrics (spec §32.1, §55). Unknown names show as recorded. */
const METRIC_LABEL: Record<string, string> = {
  'voice.start_latency': 'Início da gravação',
  'voice.recording': 'Duração das falas',
  'voice.transcript_roundtrip': 'Parar de falar → texto',
  'voice.transcript_final': 'Transcrição no servidor',
  'retrieval.local': 'Busca no trecho atual',
  'retrieval.query_embedding': 'Embedding da pergunta',
  'retrieval.vector_query': 'Busca vetorial',
  'companion.retrieval': 'Contexto completo',
  'companion.first_token': 'Primeira palavra da resposta',
  'companion.turn_completed': 'Resposta completa',
  'voice.tts_start': 'Início da voz no servidor',
  'voice.first_audio': 'Primeira frase falada',
  'companion.reflection': 'Reflexão pós-resposta',
  'quiz.completed': 'Duração do quiz',
}
const ORDER = Object.keys(METRIC_LABEL)

const COUNT_LABEL: Record<string, string> = {
  'session.resume_offered': 'Retomadas oferecidas',
  'session.resume_choice': 'Escolha na retomada',
  'voice.transcription_failed': 'Transcrições que falharam',
  'app.error': 'Erros no app',
}
const VARIANT_LABEL: Record<string, string> = {
  continue: 'continuar',
  recap: 'recapitular',
  thread: 'abrir a conversa',
  earlier: 'começar antes',
  later: 'agora não',
  error: 'erro',
  unhandled_rejection: 'promessa rejeitada',
}

/**
 * Settings → Diagnostics: the latency the user actually experiences, p50/p95 over the last
 * 7 days (spec §32 "latency must be measured as a product metric"). Local data only.
 */
export function Diagnostics() {
  const [summary, setSummary] = useState<TelemetrySummary | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void flush()
      .then(() => api('GET', '/v1/telemetry/summary?days=7', { schema: TelemetrySummarySchema }))
      .then((result) => !cancelled && setSummary(result))
      .catch(() => !cancelled && setFailed(true))
    return () => {
      cancelled = true
    }
  }, [])

  const metrics = [...(summary?.metrics ?? [])].sort((a, b) => rank(a.name) - rank(b.name))
  const counts = (summary?.counts ?? []).filter((c) => COUNT_LABEL[c.name])

  return (
    <Section title="Diagnóstico">
      <p className="text-caption text-secondary">Tempos medidos neste computador nos últimos 7 dias. Nada sai daqui.</p>
      {failed ? (
        <p className="text-ui text-secondary">Não foi possível ler as medições: o serviço local não respondeu.</p>
      ) : summary === null ? (
        <p className="text-ui text-secondary">Carregando…</p>
      ) : metrics.length === 0 ? (
        <p className="text-ui text-secondary">Ainda não há medições. Elas aparecem depois das primeiras perguntas.</p>
      ) : (
        <table className="w-full text-ui">
          <caption className="sr-only">Latência por etapa: mediana (p50) e percentil 95 (p95)</caption>
          <thead>
            <tr className="text-caption text-tertiary">
              <th scope="col" className="pb-1 text-left font-normal">
                Etapa
              </th>
              <th scope="col" className="pb-1 text-right font-normal">
                p50
              </th>
              <th scope="col" className="pb-1 text-right font-normal">
                p95
              </th>
              <th scope="col" className="pb-1 text-right font-normal">
                n
              </th>
            </tr>
          </thead>
          <tbody className="tabular">
            {metrics.map((metric) => (
              <tr key={metric.name} className="border-t border-hairline">
                <th scope="row" className="py-1 text-left font-normal text-secondary">
                  {METRIC_LABEL[metric.name] ?? metric.name}
                </th>
                <td className="py-1 text-right text-label">{formatMs(metric.p50)}</td>
                <td className="py-1 text-right text-label">{formatMs(metric.p95)}</td>
                <td className="py-1 text-right text-tertiary">{metric.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {counts.length > 0 && (
        <ul className="space-y-0.5 text-ui">
          {counts.map((c) => (
            <li key={`${c.name}:${c.variant ?? ''}`} className="flex justify-between gap-4">
              <span className="text-secondary">
                {COUNT_LABEL[c.name]}
                {c.variant && c.name === 'session.resume_choice' ? `: ${VARIANT_LABEL[c.variant] ?? c.variant}` : ''}
              </span>
              <span className="tabular text-label">{c.count}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

function rank(name: string): number {
  const index = ORDER.indexOf(name)
  return index === -1 ? ORDER.length : index
}

export function formatMs(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0).replace('.', ',')} s`
}
