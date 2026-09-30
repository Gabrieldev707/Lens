-- 0004 timeline markers, memories, session summaries (spec §10.5, §11, §24, §30, §35, §40)

CREATE TABLE timeline_markers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   uuid NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
  video_id     uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id    uuid REFERENCES threads(id) ON DELETE SET NULL,
  message_id   uuid REFERENCES messages(id) ON DELETE SET NULL,
  timestamp_ms bigint NOT NULL CHECK (timestamp_ms >= 0),
  type         text NOT NULL CHECK (type IN ('question', 'note', 'concept', 'important', 'insight')),
  title        text NOT NULL,
  content      text,
  created_by   text NOT NULL CHECK (created_by IN ('user', 'assistant')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX timeline_markers_video ON timeline_markers (user_id, video_id, timestamp_ms);
CREATE TRIGGER timeline_markers_updated_at BEFORE UPDATE ON timeline_markers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Session / video / global memory (spec §11). Written only through the memory policy (§40).
CREATE TABLE memories (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope               text NOT NULL CHECK (scope IN ('session', 'video', 'global')),
  scope_id            uuid,
  memory_type         text NOT NULL,
  content             text NOT NULL,
  -- Null until embedded (e.g. created while OPENAI_API_KEY was missing); backfilled later.
  embedding           vector(1536),
  importance          real NOT NULL DEFAULT 0.5 CHECK (importance >= 0 AND importance <= 1),
  source_session_id   uuid REFERENCES study_sessions(id) ON DELETE SET NULL,
  source_video_id     uuid REFERENCES videos(id) ON DELETE SET NULL,
  source_timestamp_ms bigint,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  last_recalled_at    timestamptz,
  CHECK ((scope = 'global') = (scope_id IS NULL))
);

CREATE INDEX memories_user_scope ON memories (user_id, scope, scope_id);
CREATE INDEX memories_embedding_hnsw ON memories USING hnsw (embedding vector_cosine_ops);
CREATE TRIGGER memories_updated_at BEFORE UPDATE ON memories FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE session_summaries (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL UNIQUE REFERENCES study_sessions(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id   uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  content    jsonb NOT NULL,
  memory_id  uuid REFERENCES memories(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
