-- 0002 transcripts: raw timed segments + retrieval chunks with embeddings (spec §8, §10, §35, §36)

-- Fine-grained caption lines: exact temporal windows ("o que ele falou agora?") and the transcript view.
CREATE TABLE transcript_segments (
  video_id uuid   NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  seq      int    NOT NULL,
  start_ms bigint NOT NULL CHECK (start_ms >= 0),
  end_ms   bigint NOT NULL CHECK (end_ms >= start_ms),
  text     text   NOT NULL,
  PRIMARY KEY (video_id, seq)
);

CREATE INDEX transcript_segments_video_start ON transcript_segments (video_id, start_ms);

-- Retrieval units: ~20–60 s, sentence/pause boundaries, small overlap.
-- vector(1536) must match the embedding model (verified at API boot).
CREATE TABLE transcript_chunks (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id       uuid   NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  seq            int    NOT NULL,
  start_ms       bigint NOT NULL CHECK (start_ms >= 0),
  end_ms         bigint NOT NULL CHECK (end_ms >= start_ms),
  text           text   NOT NULL,
  token_estimate int    NOT NULL,
  embedding      vector(1536),
  chapter_id     uuid REFERENCES video_chapters(id) ON DELETE SET NULL,
  speaker        text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (video_id, seq)
);

CREATE INDEX transcript_chunks_video_time ON transcript_chunks (video_id, start_ms, end_ms);

-- HNSW with default parameters (spec §36: benchmark with real content before tuning m / ef_construction).
CREATE INDEX transcript_chunks_embedding_hnsw ON transcript_chunks USING hnsw (embedding vector_cosine_ops);
