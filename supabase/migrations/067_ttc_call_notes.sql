-- 067: notes become a call log (kind, outcome, follow-up) on the existing ttc_person_note table.
ALTER TABLE ttc_person_note ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note','call'));
ALTER TABLE ttc_person_note ADD COLUMN IF NOT EXISTS outcome TEXT CHECK (outcome IS NULL OR outcome IN ('interested','not_interested','no_answer','call_back','wrong_number','other'));
ALTER TABLE ttc_person_note ADD COLUMN IF NOT EXISTS follow_up_at TIMESTAMPTZ;
ALTER TABLE ttc_person_note ADD COLUMN IF NOT EXISTS follow_up_done_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_ttc_person_note_followup ON ttc_person_note (account_id, follow_up_at) WHERE follow_up_at IS NOT NULL AND follow_up_done_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ttc_person_note_account ON ttc_person_note (account_id, created_at DESC);
ALTER TABLE ttc_person_note ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ttc_person_note_select ON ttc_person_note;
CREATE POLICY ttc_person_note_select ON ttc_person_note FOR SELECT USING (is_account_member(account_id));
