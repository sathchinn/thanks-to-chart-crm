-- 063: saved filters / segments, canonical 5-stage TTC sales pipeline (reuses pipelines/pipeline_stages/deals).
-- Idempotent. Writes go through server routes (service role) after role checks; RLS gives members read access.

-- ---------- A. Saved filters & reusable customer segments ----------
CREATE TABLE IF NOT EXISTS ttc_saved_filter (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  module TEXT NOT NULL CHECK (module IN ('people','inbox','pipeline','trials','bookings','payments','broadcasts','notifications','automations','dashboard')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  definition JSONB NOT NULL,
  is_segment BOOLEAN NOT NULL DEFAULT FALSE,   -- segments are person-level and reusable as broadcast audiences
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, module, name)
);
ALTER TABLE ttc_saved_filter ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ttc_saved_filter_select ON ttc_saved_filter;
CREATE POLICY ttc_saved_filter_select ON ttc_saved_filter FOR SELECT USING (is_account_member(account_id));

-- ---------- B. Canonical pipeline: exactly five stages ----------
ALTER TABLE pipelines ADD COLUMN IF NOT EXISTS is_ttc BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pipeline_stages ADD COLUMN IF NOT EXISTS stage_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_pipeline_stage_key ON pipeline_stages (pipeline_id, stage_key) WHERE stage_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_pipelines_ttc ON pipelines (account_id) WHERE is_ttc;

-- stage_locked: a human moved the deal backward / to Not Qualified, so automation must not override it.
ALTER TABLE deals ADD COLUMN IF NOT EXISTS stage_locked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS stage_changed_at TIMESTAMPTZ NOT NULL DEFAULT now();
-- is_ttc scopes the one-open-deal-per-contact rule to TTC deals, so legacy duplicate rows can never block this migration.
ALTER TABLE deals ADD COLUMN IF NOT EXISTS is_ttc BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE deals SET is_ttc = TRUE WHERE pipeline_id IN (SELECT id FROM pipelines WHERE is_ttc) AND NOT is_ttc;
CREATE UNIQUE INDEX IF NOT EXISTS ux_deals_ttc_contact ON deals (pipeline_id, contact_id) WHERE is_ttc AND status = 'open';

CREATE TABLE IF NOT EXISTS ttc_deal_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  from_key TEXT, to_key TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('manual','auto','system')),
  reason TEXT, actor_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ttc_deal_event ON ttc_deal_event (deal_id, created_at);
ALTER TABLE ttc_deal_event ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ttc_deal_event_select ON ttc_deal_event;
CREATE POLICY ttc_deal_event_select ON ttc_deal_event FOR SELECT USING (is_account_member(account_id));

-- Creates (once) the account's TTC pipeline with exactly: New Lead, Qualified, Proposal Sent, Not Qualified, Won.
CREATE OR REPLACE FUNCTION public.ttc_ensure_sales_pipeline(p_account_id UUID, p_user_id UUID) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id UUID;
BEGIN
  SELECT id INTO v_id FROM pipelines WHERE account_id = p_account_id AND is_ttc;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO pipelines (user_id, account_id, name, is_ttc) VALUES (p_user_id, p_account_id, 'TTC Sales', TRUE)
    ON CONFLICT DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN SELECT id INTO v_id FROM pipelines WHERE account_id = p_account_id AND is_ttc; RETURN v_id; END IF;
  INSERT INTO pipeline_stages (pipeline_id, name, position, color, stage_key) VALUES
    (v_id, 'New Lead', 0, '#3b82f6', 'new_lead'), (v_id, 'Qualified', 1, '#8b5cf6', 'qualified'),
    (v_id, 'Proposal Sent', 2, '#f59e0b', 'proposal_sent'), (v_id, 'Not Qualified', 3, '#ef4444', 'not_qualified'),
    (v_id, 'Won', 4, '#10b981', 'won');
  RETURN v_id;
END $$;

-- Move a deal (manual = any stage; auto = forward only, see below).
-- Returns 'moved' | 'unchanged' | 'not_found' | 'invalid_stage' | 'blocked'. Concurrency-safe via row lock.
CREATE OR REPLACE FUNCTION public.ttc_move_deal(p_account_id UUID, p_deal_id UUID, p_to_key TEXT, p_source TEXT, p_reason TEXT, p_actor UUID)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d deals%ROWTYPE; v_from TEXT; v_to UUID; v_rank JSONB := '{"new_lead":0,"qualified":1,"proposal_sent":2,"not_qualified":3,"won":4}';
BEGIN
  IF p_source NOT IN ('manual','auto') THEN RETURN 'invalid_stage'; END IF;
  SELECT * INTO d FROM deals WHERE id = p_deal_id AND account_id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  SELECT s.stage_key INTO v_from FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id AND p.is_ttc WHERE s.id = d.stage_id;
  IF v_from IS NULL THEN RETURN 'not_found'; END IF;
  SELECT s.id INTO v_to FROM pipeline_stages s WHERE s.pipeline_id = d.pipeline_id AND s.stage_key = p_to_key;
  IF v_to IS NULL THEN RETURN 'invalid_stage'; END IF;
  IF v_from = p_to_key THEN RETURN 'unchanged'; END IF;
  -- Auto: respects locks, never leaves Won, leaves Not Qualified only for Won (verified payment), never goes backward.
  IF p_source = 'auto' AND (d.stage_locked OR v_from = 'won' OR (v_from = 'not_qualified' AND p_to_key <> 'won')
       OR (v_rank->>p_to_key)::int < (v_rank->>v_from)::int) THEN RETURN 'blocked'; END IF;
  UPDATE deals SET stage_id = v_to, stage_changed_at = now(), updated_at = now(),
      status = CASE p_to_key WHEN 'won' THEN 'won' WHEN 'not_qualified' THEN 'lost' ELSE 'open' END,
      stage_locked = CASE WHEN p_source = 'manual' THEN (p_to_key = 'not_qualified' OR (v_rank->>p_to_key)::int < (v_rank->>v_from)::int) ELSE stage_locked END
    WHERE id = d.id;
  INSERT INTO ttc_deal_event (account_id, deal_id, from_key, to_key, source, reason, actor_id)
    VALUES (p_account_id, d.id, v_from, p_to_key, p_source, left(p_reason, 300), p_actor);
  RETURN 'moved';
END $$;
REVOKE ALL ON FUNCTION public.ttc_ensure_sales_pipeline(UUID, UUID), public.ttc_move_deal(UUID, UUID, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ttc_ensure_sales_pipeline(UUID, UUID), public.ttc_move_deal(UUID, UUID, TEXT, TEXT, TEXT, UUID) TO service_role;
