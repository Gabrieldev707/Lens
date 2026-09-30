-- Position writes are ordered by when the client observed them (§64: a stale, offline-queued write
-- never wins). A new session used to start with position_observed_at = now(), the database's clock,
-- so the first position reported by the app (another clock) could lose to a session that was
-- created only milliseconds "later" (Etapa 3.3: flaky test, Node vs. container clock). Positions
-- now only compare with positions: a session starts with no observation at all.

ALTER TABLE study_sessions ALTER COLUMN position_observed_at SET DEFAULT '-infinity';

-- Sessions whose position was never written still carry their creation time.
UPDATE study_sessions SET position_observed_at = '-infinity'
WHERE current_position_ms = 0 AND position_observed_at = started_at;
