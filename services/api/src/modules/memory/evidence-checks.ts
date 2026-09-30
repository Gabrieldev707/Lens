import type { Evidence } from '@lens/schemas'
import type { Queryable } from '../../db/pool'
import { sameEvidence } from './evidence'
import type { RelationVerdict } from './relation'

/** One relation check (Etapa 3.3), kept whether or not it changed anything. */
export interface EvidenceCheck extends RelationVerdict {
  hypothesisId: string
  statement: string
  action: 'support' | 'challenge'
  evidence: Evidence
  evidenceText: string
  /** The domain's decision for the proposed change (ADR-021). */
  justified: boolean
  model: string
  /** Reused from an earlier check of the same evidence and wording, without a model call. */
  cached: boolean
}

interface CheckRow {
  statement: string
  source: Evidence['source']
  video_id: string | null
  ref: string | null
  quote: string
  evidence_text: string
  subject: RelationVerdict['subject']
  coverage: RelationVerdict['coverage']
  relation: RelationVerdict['relation']
  rationale: string
  confidence: number
  model: string
}

/** An earlier verdict on the same evidence for the same wording of the hypothesis, if any. */
export async function earlierCheck(
  db: Queryable,
  hypothesisId: string,
  statement: string,
  evidence: Evidence,
): Promise<(RelationVerdict & Pick<EvidenceCheck, 'evidenceText' | 'model'>) | null> {
  const { rows } = await db.query<CheckRow>(
    'SELECT * FROM hypothesis_evidence_checks WHERE hypothesis_id = $1 AND statement = $2 ORDER BY created_at',
    [hypothesisId, statement],
  )
  const same = rows.find((row) =>
    sameEvidence({ source: row.source, quote: row.quote, ...(row.video_id ? { videoId: row.video_id } : {}) }, evidence),
  )
  return same
    ? {
        subject: same.subject,
        coverage: same.coverage,
        relation: same.relation,
        rationale: same.rationale,
        confidence: same.confidence,
        evidenceText: same.evidence_text,
        model: same.model,
      }
    : null
}

export async function recordCheck(db: Queryable, check: EvidenceCheck, sessionId: string | null): Promise<void> {
  await db.query(
    `INSERT INTO hypothesis_evidence_checks
       (hypothesis_id, statement, action, source, video_id, ref, quote, evidence_text, subject, coverage, relation, rationale, confidence, justified, model, session_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [
      check.hypothesisId,
      check.statement,
      check.action,
      check.evidence.source,
      check.evidence.videoId ?? null,
      check.evidence.ref,
      check.evidence.quote,
      check.evidenceText,
      check.subject,
      check.coverage,
      check.relation,
      check.rationale,
      check.confidence,
      check.justified,
      check.model,
      sessionId,
    ],
  )
}
