-- Evidence provenance (ADR-017): a hypothesis only changes status on evidence from outside
-- the companion's own reasoning. Memories record where their content came from; existing
-- rows are assumed to come from the assistant, the conservative choice.

ALTER TABLE memories
  ADD COLUMN origin text NOT NULL DEFAULT 'assistant_statement'
    CHECK (origin IN ('video_transcript', 'video_memory', 'external_source', 'user_statement', 'assistant_statement'));

ALTER TABLE hypothesis_events
  ADD COLUMN evidence jsonb NOT NULL DEFAULT '[]'::jsonb;
