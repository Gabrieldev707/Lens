-- 0003 study sessions, reasoning threads, messages (spec §12, §14, §35)

CREATE TABLE study_sessions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id            uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  current_position_ms bigint NOT NULL DEFAULT 0 CHECK (current_position_ms >= 0),
  -- Client clock of the last position write: stale (offline-queued) writes never win (§64).
  position_observed_at timestamptz NOT NULL DEFAULT now(),
  active_thread_id    uuid,
  current_mode        text NOT NULL DEFAULT 'direct',
  study_mode_enabled  boolean NOT NULL DEFAULT false,
  learning_goal       text,
  started_at          timestamptz NOT NULL DEFAULT now(),
  last_active_at      timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz
);

CREATE INDEX study_sessions_user_recent ON study_sessions (user_id, last_active_at DESC);
CREATE INDEX study_sessions_user_video ON study_sessions (user_id, video_id, last_active_at DESC);
-- At most one open (not completed) session per user and video: "switch session explicitly" (§65).
CREATE UNIQUE INDEX study_sessions_one_open ON study_sessions (user_id, video_id) WHERE completed_at IS NULL;

-- An evolving line of thought (spec §14).
CREATE TABLE threads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      uuid NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id        uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  title           text NOT NULL,
  summary         text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'resolved')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX threads_session ON threads (session_id, last_message_at DESC);
CREATE TRIGGER threads_updated_at BEFORE UPDATE ON threads FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE study_sessions
  ADD CONSTRAINT study_sessions_active_thread_fk FOREIGN KEY (active_thread_id) REFERENCES threads(id) ON DELETE SET NULL;

CREATE TABLE messages (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id         uuid NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
  thread_id          uuid REFERENCES threads(id) ON DELETE SET NULL,
  role               text NOT NULL CHECK (role IN ('user', 'assistant')),
  text               text NOT NULL,
  video_timestamp_ms bigint CHECK (video_timestamp_ms >= 0),
  input_mode         text NOT NULL DEFAULT 'text' CHECK (input_mode IN ('text', 'voice')),
  mode               text,
  status             text NOT NULL DEFAULT 'complete' CHECK (status IN ('complete', 'streaming', 'error', 'cancelled')),
  reply_to_id        uuid REFERENCES messages(id) ON DELETE SET NULL,
  -- references, actions, usage, cost, latency (spec §39 structured metadata)
  metadata           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX messages_session_time ON messages (session_id, created_at);
CREATE INDEX messages_thread ON messages (thread_id, created_at) WHERE thread_id IS NOT NULL;
