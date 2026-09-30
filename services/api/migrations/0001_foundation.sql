-- 0001 foundation: extensions, users, videos, settings, local telemetry (spec §34, §35, §49, §55)

CREATE EXTENSION IF NOT EXISTS vector;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- V1 is single-user (ADR-007) but every user-owned row carries user_id.
CREATE TABLE users (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

INSERT INTO users (id, display_name) VALUES ('00000000-0000-4000-8000-000000000001', 'Local user');

CREATE TABLE videos (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_type         text NOT NULL CHECK (source_type IN ('youtube')),
  source_id           text NOT NULL,
  source_url          text NOT NULL,
  title               text NOT NULL,
  channel_name        text,
  duration_ms         bigint CHECK (duration_ms >= 0),
  thumbnail_url       text,
  transcript_status   text NOT NULL DEFAULT 'pending'
                      CHECK (transcript_status IN ('pending', 'fetching', 'chunking', 'embedding', 'ready', 'unavailable', 'failed')),
  transcript_source   text CHECK (transcript_source IN ('youtube_manual', 'youtube_asr', 'user_import')),
  transcript_language text,
  transcript_error    text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id)
);

CREATE TRIGGER videos_updated_at BEFORE UPDATE ON videos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE video_chapters (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id   uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  start_ms   bigint NOT NULL CHECK (start_ms >= 0),
  end_ms     bigint CHECK (end_ms IS NULL OR end_ms >= start_ms),
  title      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX video_chapters_video_start ON video_chapters (video_id, start_ms);

-- Only user overrides are stored; defaults come from @lens/schemas SettingsSchema.
CREATE TABLE user_settings (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings   jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER user_settings_updated_at BEFORE UPDATE ON user_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Local product/technical metrics (spec §55). Never holds raw audio or transcripts.
CREATE TABLE telemetry_events (
  id          bigserial PRIMARY KEY,
  user_id     uuid REFERENCES users(id) ON DELETE CASCADE,
  name        text NOT NULL,
  session_id  uuid,
  video_id    uuid,
  duration_ms double precision,
  props       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX telemetry_events_name_time ON telemetry_events (name, created_at DESC);
