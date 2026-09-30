/**
 * Evidence relation benchmark (Etapa 3.3): runs a hand-labeled dataset through the real relation
 * check (the prompt and schema the reflection uses) and scores the domain's decision — the
 * effective relation (ADR-021) — against the answer key: confusion matrix, precision and recall
 * per class, false supports and challenges. The model's raw relation is shown alongside. Verdicts
 * are cached in .cache/, so reruns are free.
 *
 *   pnpm --filter @lens/api bench:relation                  development set
 *   pnpm --filter @lens/api bench:relation -- holdout       held-out set (never used to change the check)
 *   pnpm --filter @lens/api bench:relation -- medium        another reasoning effort, for comparison
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseTimestamp } from '@lens/domain'
import type { EvidenceRelation, HypothesisStatus } from '@lens/schemas'
import OpenAI from 'openai'
import { z } from 'zod'
import { OpenAICompanionModel } from '../src/ai/openai-models'
import { loadAiConfig, type ReasoningEffort, type TokenUsage } from '../src/config/ai'
import { loadEnv } from '../src/config/env'
import {
  effectiveRelation,
  RELATION_INSTRUCTIONS,
  RELATION_REQUEST,
  RELATION_SCHEMA,
  relationPrompt,
  type RelationInput,
  type RelationVerdict,
} from '../src/modules/memory/relation'

interface Item {
  id: string
  expected: EvidenceRelation
  from: 'GPT' | 'MM'
  video: 'GPT' | 'MM'
  span: string
  status: HypothesisStatus
  tags: string[]
  hypothesis: string
  evidence: string
}
interface Dataset {
  videos: Record<'GPT' | 'MM', string>
  items: Item[]
}

const args = process.argv.slice(2)
const holdout = args.includes('holdout')
const file = holdout ? '../bench/evidence-relation-holdout.json' : '../bench/evidence-relation.json'
const dataset = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')) as Dataset
const env = loadEnv()
const ai = loadAiConfig(env)
const effort = (args.find((a) => ['none', 'low', 'medium', 'high'].includes(a)) ?? RELATION_REQUEST.reasoningEffort) as ReasoningEffort
const model = new OpenAICompanionModel(new OpenAI({ apiKey: env.OPENAI_API_KEY ?? '', maxRetries: 1, timeout: 60_000 }))

const cacheDir = new URL('../.cache/', import.meta.url)
const cacheFile = new URL('relation-verdicts.json', cacheDir)
mkdirSync(cacheDir, { recursive: true })
type Entry = { verdict: RelationVerdict; usage: TokenUsage; ms: number }
let cache: Record<string, Entry> = {}
try {
  cache = JSON.parse(readFileSync(cacheFile, 'utf8')) as typeof cache
} catch {
  cache = {}
}

const Verdict = z.object({
  subject: z.enum(['same', 'different', 'unclear']),
  coverage: z.enum(['all', 'part', 'none']),
  relation: z.enum(['supports', 'challenges', 'related', 'insufficient']),
  rationale: z.string(),
  confidence: z.number(),
})
const RELATIONS: EvidenceRelation[] = ['supports', 'challenges', 'related', 'insufficient']

function input(item: Item): RelationInput {
  const [from, to] = item.span.split('–').map((t) => parseTimestamp(t.trim()) ?? 0)
  return {
    hypothesis: { statement: item.hypothesis, status: item.status },
    evidence: { text: item.evidence, source: 'video_transcript', videoTitle: dataset.videos[item.video], span: { fromMs: from ?? 0, toMs: to ?? from ?? 0 } },
  }
}

let calls = 0
const results: { item: Item; verdict: RelationVerdict; decided: EvidenceRelation; ms: number; usage: TokenUsage }[] = []
for (const item of dataset.items) {
  const prompt = relationPrompt(input(item))
  const key = createHash('sha1').update([ai.models.relation, effort, RELATION_INSTRUCTIONS, prompt].join('\n')).digest('hex')
  let entry: Entry | undefined = cache[key]
  if (!entry) {
    const started = performance.now()
    const { output, usage } = await model.complete({
      model: ai.models.relation,
      instructions: RELATION_INSTRUCTIONS,
      input: [{ role: 'user', content: prompt }],
      reasoningEffort: effort,
      maxOutputTokens: RELATION_REQUEST.maxOutputTokens,
      schemaName: 'evidence_relation',
      schema: RELATION_SCHEMA,
    })
    entry = { verdict: Verdict.parse(output), usage, ms: performance.now() - started }
    cache[key] = entry
    calls++
    writeFileSync(cacheFile, JSON.stringify(cache))
  }
  results.push({ item, verdict: entry.verdict, decided: effectiveRelation(entry.verdict), ms: entry.ms, usage: entry.usage })
}

const pct = (x: number) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '—')
console.log(`## Evidence relation — ${holdout ? 'held-out' : 'development'} set, ${ai.models.relation}, reasoning ${effort}, ${results.length} items\n`)

console.log('| id | expected | decided | model said (subject, coverage, relation, confidence) | tags | rationale |\n|---|---|---|---|---|---|')
for (const { item, verdict, decided } of results) {
  const mark = decided === item.expected ? '' : ' ✗'
  const tags = [item.from !== item.video ? 'cross' : '', ...item.tags].filter(Boolean).join(', ')
  console.log(
    `| ${item.id} | ${item.expected} | ${decided}${mark} | ${verdict.subject}, ${verdict.coverage}, ${verdict.relation}, ${verdict.confidence.toFixed(2)} | ${tags || '—'} | ${verdict.rationale.replace(/\|/g, '/')} |`,
  )
}

function scores(get: (r: (typeof results)[number]) => EvidenceRelation) {
  const count = (e: EvidenceRelation, g: EvidenceRelation) => results.filter((r) => r.item.expected === e && get(r) === g).length
  const precision = (r: EvidenceRelation) => count(r, r) / RELATIONS.reduce((s, e) => s + count(e, r), 0)
  const recall = (r: EvidenceRelation) => count(r, r) / RELATIONS.reduce((s, g) => s + count(r, g), 0)
  return { count, precision, recall }
}

for (const [title, get] of [
  ['Decided (the domain rule applied to the verdict)', (r: (typeof results)[number]) => r.decided],
  ['Model relation alone (before the domain rule)', (r: (typeof results)[number]) => r.verdict.relation],
] as const) {
  const s = scores(get)
  console.log(`\n### ${title}\n`)
  console.log(`| expected \\ got | ${RELATIONS.join(' | ')} | total |\n|---|${RELATIONS.map(() => '---').join('|')}|---|`)
  for (const e of RELATIONS) console.log(`| ${e} | ${RELATIONS.map((g) => s.count(e, g)).join(' | ')} | ${RELATIONS.reduce((n, g) => n + s.count(e, g), 0)} |`)
  console.log('\n| class | precision | recall |\n|---|---|---|')
  for (const r of RELATIONS) console.log(`| ${r} | ${pct(s.precision(r))} | ${pct(s.recall(r))} |`)
  const fs = results.filter((r) => get(r) === 'supports' && r.item.expected !== 'supports')
  const fc = results.filter((r) => get(r) === 'challenges' && r.item.expected !== 'challenges')
  console.log(`\nfalse supports: ${fs.length} (${fs.map((r) => `${r.item.id} from ${r.item.expected}`).join('; ') || 'none'})`)
  console.log(`false challenges: ${fc.length} (${fc.map((r) => `${r.item.id} from ${r.item.expected}`).join('; ') || 'none'})`)
  console.log(`related → supports: ${results.filter((r) => r.item.expected === 'related' && get(r) === 'supports').length}`)
  const changing = (x: EvidenceRelation) => x === 'supports' || x === 'challenges'
  console.log(`changes allowed where the key says none should happen: ${results.filter((r) => changing(get(r)) && get(r) !== r.item.expected).length}`)
}

const cross = results.filter((r) => r.item.from !== r.item.video)
const near = results.filter((r) => r.item.tags.includes('near'))
console.log(`\ncross-video items decided right: ${cross.filter((r) => r.decided === r.item.expected).length}/${cross.length}`)
console.log(`near-concept items decided right: ${near.filter((r) => r.decided === r.item.expected).length}/${near.length}`)

const ms = results.map((r) => r.ms).sort((a, b) => a - b)
console.log(`\nlatency per check (ms): median ${Math.round(ms[Math.floor(ms.length / 2)] ?? 0)}, max ${Math.round(ms.at(-1) ?? 0)}`)
const all = results.reduce(
  (s, r) => ({ i: s.i + r.usage.inputTokens, c: s.c + r.usage.cachedInputTokens, o: s.o + r.usage.outputTokens, r: s.r + (r.usage.reasoningTokens ?? 0) }),
  { i: 0, c: 0, o: 0, r: 0 },
)
console.log(`tokens per check (mean): input ${Math.round(all.i / results.length)}, cached ${Math.round(all.c / results.length)}, output ${Math.round(all.o / results.length)} (reasoning ${Math.round(all.r / results.length)})`)
console.log(`API calls this run: ${calls}`)
