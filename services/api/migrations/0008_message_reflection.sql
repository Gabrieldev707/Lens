-- Which messages a post-turn reflection has processed (Etapa 2 revalidation). Messages are
-- linked to the active thread when created, so the link alone cannot tell a failed
-- reflection apart; this timestamp can. Existing messages count as processed.

ALTER TABLE messages ADD COLUMN reflected_at timestamptz;
UPDATE messages SET reflected_at = created_at;
