-- 0005 quizzes (spec §22, §44): questions at three levels, attempts with feedback, one weakness

CREATE TABLE quizzes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   uuid NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id     uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  scope        text NOT NULL CHECK (scope IN ('recent', 'video')),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'abandoned')),
  -- Filled on completion only when the attempts show a real gap (spec §52 step 24).
  weakness     jsonb,
  position_ms  bigint NOT NULL CHECK (position_ms >= 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX quizzes_session ON quizzes (session_id, created_at DESC);
-- One active quiz per session: starting another abandons the previous one.
CREATE UNIQUE INDEX quizzes_one_active ON quizzes (session_id) WHERE status = 'active';

CREATE TABLE quiz_questions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id         uuid NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  seq             int NOT NULL,
  level           text NOT NULL CHECK (level IN ('recall', 'understanding', 'application')),
  format          text NOT NULL CHECK (format IN ('multiple_choice', 'open', 'explain', 'scenario', 'compare', 'diagnose')),
  prompt          text NOT NULL,
  choices         jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Never sent to the client before an attempt.
  answer_key      text NOT NULL,
  correct_choice  int,
  explanation     text NOT NULL,
  source_start_ms bigint,
  UNIQUE (quiz_id, seq)
);

CREATE TABLE quiz_attempts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES quiz_questions(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer      text NOT NULL,
  input_mode  text NOT NULL DEFAULT 'text' CHECK (input_mode IN ('text', 'voice')),
  verdict     text NOT NULL CHECK (verdict IN ('correct', 'partial', 'incorrect')),
  feedback    jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX quiz_attempts_question ON quiz_attempts (question_id, created_at DESC);
