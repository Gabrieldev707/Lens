-- 0011 question reopening (pre-dogfood): a question like one already settled is the same question,
-- unless the user deliberately brings the doubt back. Then it is asked again as a question of its
-- own that points at the earlier one, which keeps its resolution: nothing is erased.

ALTER TABLE open_questions ADD COLUMN reopens_id uuid REFERENCES open_questions(id) ON DELETE SET NULL;
CREATE INDEX open_questions_reopens ON open_questions (reopens_id) WHERE reopens_id IS NOT NULL;
