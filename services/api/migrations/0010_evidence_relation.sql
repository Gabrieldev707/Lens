-- Evidence relation checks (Etapa 3.3, ADR-021). After ADR-017 verified where a piece of evidence
-- comes from, a separate check decides whether it supports, challenges, is only related to, or is
-- not enough for the hypothesis. Every check is kept, including the ones that changed nothing:
-- it is the audit trail, and the same evidence is never judged twice for the same wording, so a
-- verdict cannot flip because the evidence came up again in another retrieval.

CREATE TABLE hypothesis_evidence_checks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hypothesis_id uuid NOT NULL REFERENCES hypotheses(id) ON DELETE CASCADE,
  -- The wording that was judged: a revised hypothesis is judged again.
  statement     text NOT NULL,
  action        text NOT NULL CHECK (action IN ('support', 'challenge')),
  source        text NOT NULL,
  video_id      uuid REFERENCES videos(id) ON DELETE SET NULL,
  ref           text,
  quote         text NOT NULL,
  -- What the check read: the source's own words, never a model's paraphrase.
  evidence_text text NOT NULL,
  -- The check's answer, as given: the subject and coverage questions, then the relation.
  subject       text NOT NULL CHECK (subject IN ('same', 'different', 'unclear')),
  coverage      text NOT NULL CHECK (coverage IN ('all', 'part', 'none')),
  relation      text NOT NULL CHECK (relation IN ('supports', 'challenges', 'related', 'insufficient')),
  rationale     text NOT NULL,
  confidence    real NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  -- The domain's decision for the proposed change (ADR-021).
  justified     boolean NOT NULL,
  model         text NOT NULL,
  session_id    uuid REFERENCES study_sessions(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX hypothesis_evidence_checks_hypothesis ON hypothesis_evidence_checks (hypothesis_id, created_at);
