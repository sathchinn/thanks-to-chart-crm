-- 066: dedicated Message Library + configurable qualifying events + broadcast duplicate-recipient guard.
CREATE TABLE IF NOT EXISTS ttc_message_library (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4096),
  attachment_url TEXT, attachment_type TEXT CHECK (attachment_type IN ('image','video','document','audio')), attachment_name TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, title)
);
ALTER TABLE ttc_message_library ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ttc_message_library_select ON ttc_message_library;
CREATE POLICY ttc_message_library_select ON ttc_message_library FOR SELECT USING (is_account_member(account_id));

-- Which verified events may move a lead to Qualified / Proposal Sent / Won automatically.
ALTER TABLE ttc_settings ADD COLUMN IF NOT EXISTS qualifying_events TEXT[] NOT NULL DEFAULT ARRAY['trial','booking','payment_link','payment_paid'];

-- One recipient row per contact per broadcast. Only created when no legacy duplicates exist (never deletes data).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM broadcast_recipients GROUP BY broadcast_id, contact_id HAVING count(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS ux_broadcast_recipient_contact ON broadcast_recipients (broadcast_id, contact_id);
  ELSE RAISE NOTICE 'ux_broadcast_recipient_contact skipped: legacy duplicate recipients exist'; END IF;
END $$;
