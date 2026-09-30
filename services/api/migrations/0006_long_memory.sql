-- 0006 long memory: hypotheses (§15), open questions (§16), searchable reasoning threads (§14, §42)

CREATE TABLE hypotheses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id   uuid REFERENCES study_sessions(id) ON DELETE SET NULL,
  video_id     uuid REFERENCES videos(id) ON DELETE SET NULL,
  thread_id    uuid REFERENCES threads(id) ON DELETE SET NULL,
  timestamp_ms bigint CHECK (timestamp_ms >= 0),
  statement    text NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'supported', 'challenged', 'revised', 'retired')),
  confidence   real CHECK (confidence >= 0 AND confidence <= 1),
  embedding    vector(1536),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX hypotheses_user ON hypotheses (user_id, updated_at DESC);
CREATE INDEX hypotheses_embedding_hnsw ON hypotheses USING hnsw (embedding vector_cosine_ops);
CREATE TRIGGER hypotheses_updated_at BEFORE UPDATE ON hypotheses FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- How a hypothesis evolved over sessions: the raw material of the Thought Trail (§48).
CREATE TABLE hypothesis_events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hypothesis_id      uuid NOT NULL REFERENCES hypotheses(id) ON DELETE CASCADE,
  session_id         uuid REFERENCES study_sessions(id) ON DELETE SET NULL,
  video_id           uuid REFERENCES videos(id) ON DELETE SET NULL,
  timestamp_ms       bigint,
  kind               text NOT NULL CHECK (kind IN ('created', 'supported', 'challenged', 'revised', 'retired', 'reopened')),
  previous_statement text,
  new_statement      text,
  note               text,
  source             text NOT NULL CHECK (source IN ('reflection', 'user')),
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX hypothesis_events_hypothesis ON hypothesis_events (hypothesis_id, created_at);
CREATE INDEX hypothesis_events_session ON hypothesis_events (session_id);

CREATE TABLE open_questions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id       uuid REFERENCES study_sessions(id) ON DELETE SET NULL,
  video_id         uuid REFERENCES videos(id) ON DELETE SET NULL,
  thread_id        uuid REFERENCES threads(id) ON DELETE SET NULL,
  timestamp_ms     bigint CHECK (timestamp_ms >= 0),
  question         text NOT NULL,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolution       text,
  embedding        vector(1536),
  created_at       timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz,
  -- Surfacing is rate-limited so open questions never become spam (§16).
  last_surfaced_at timestamptz,
  surfaced_session uuid
);

CREATE INDEX open_questions_user ON open_questions (user_id, status, created_at DESC);
CREATE INDEX open_questions_embedding_hnsw ON open_questions USING hnsw (embedding vector_cosine_ops);

-- Old lines of thought are recalled by meaning ("aquela conversa sobre trust boundary").
ALTER TABLE threads ADD COLUMN embedding vector(1536);
CREATE INDEX threads_embedding_hnsw ON threads USING hnsw (embedding vector_cosine_ops);
