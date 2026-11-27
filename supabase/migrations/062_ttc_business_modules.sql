-- ============================================================
-- 062_ttc_business_modules.sql — TTC CRM 2.0 Phase 3 (DEV PROJECT ONLY)
-- People identity, trials, bookings, payments, access, action queue,
-- event outbox. Additive over 061. Reverse: 062_ttc_business_modules.down.sql
-- All writes go through SECURITY INVOKER functions granted to service_role
-- only; every function takes p_account_id (tenant boundary).
-- UNEXECUTED against Postgres in the authoring environment: run in DEV first.
-- ============================================================
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------- settings (one row per account) ----------
CREATE TABLE IF NOT EXISTS ttc_settings (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  trial_days INTEGER NOT NULL DEFAULT 7 CHECK (trial_days BETWEEN 1 AND 90),
  trial_reminder_days INTEGER NOT NULL DEFAULT 2 CHECK (trial_reminder_days BETWEEN 0 AND 30),
  trial_auto_approve BOOLEAN NOT NULL DEFAULT FALSE,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  min_notice_minutes INTEGER NOT NULL DEFAULT 60 CHECK (min_notice_minutes >= 0),
  max_days_ahead INTEGER NOT NULL DEFAULT 60 CHECK (max_days_ahead BETWEEN 1 AND 365),
  payments_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  -- Live processing is forbidden at the database level in this phase.
  payment_mode TEXT NOT NULL DEFAULT 'test' CHECK (payment_mode = 'test'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.ttc_settings_get(p_account_id UUID) RETURNS ttc_settings
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE s ttc_settings%ROWTYPE;
BEGIN
  INSERT INTO ttc_settings (account_id) VALUES (p_account_id) ON CONFLICT DO NOTHING;
  SELECT * INTO s FROM ttc_settings WHERE account_id = p_account_id;
  RETURN s;
END $$;

-- ---------- action queue (created first: other functions enqueue) ----------
CREATE TABLE IF NOT EXISTS ttc_action_item (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('trial_approval','duplicate_review','booking_confirmation',
    'payment_reconciliation','access_failure','access_manual_step','trial_expiring','follow_up','other')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','dismissed')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  owner_id UUID,
  person_id UUID,
  subject_type TEXT NOT NULL,
  subject_id UUID,
  title TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key TEXT,
  due_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_action_open_dedupe ON ttc_action_item (account_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('open','in_progress');
CREATE INDEX IF NOT EXISTS idx_ttc_action_queue ON ttc_action_item (account_id, status, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_ttc_action_subject ON ttc_action_item (account_id, subject_type, subject_id);
CREATE TABLE IF NOT EXISTS ttc_action_item_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  item_id UUID NOT NULL REFERENCES ttc_action_item(id) ON DELETE CASCADE,
  actor_id UUID, event TEXT NOT NULL, detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ttc_action_event_item ON ttc_action_item_event(item_id, created_at);

CREATE OR REPLACE FUNCTION public.ttc_action_open(
  p_account_id UUID, p_type TEXT, p_priority TEXT, p_subject_type TEXT, p_subject_id UUID,
  p_title TEXT, p_detail JSONB, p_dedupe_key TEXT, p_due_at TIMESTAMPTZ, p_person_id UUID DEFAULT NULL
) RETURNS UUID LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_id UUID;
BEGIN
  INSERT INTO ttc_action_item (account_id, type, priority, subject_type, subject_id, title, detail, dedupe_key, due_at, person_id)
  VALUES (p_account_id, p_type, COALESCE(p_priority,'normal'), p_subject_type, p_subject_id, p_title,
          COALESCE(p_detail,'{}'::jsonb), p_dedupe_key, p_due_at, p_person_id)
  ON CONFLICT (account_id, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('open','in_progress') DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM ttc_action_item
     WHERE account_id = p_account_id AND dedupe_key = p_dedupe_key AND status IN ('open','in_progress');
  ELSE
    INSERT INTO ttc_action_item_event (account_id, item_id, event, detail) VALUES (p_account_id, v_id, 'created', jsonb_build_object('type', p_type));
  END IF;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.ttc_action_update(
  p_account_id UUID, p_item_id UUID, p_actor UUID, p_status TEXT, p_owner UUID, p_set_owner BOOLEAN, p_priority TEXT, p_note TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE it ttc_action_item%ROWTYPE;
BEGIN
  SELECT * INTO it FROM ttc_action_item WHERE id = p_item_id AND account_id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF it.status IN ('done','dismissed') THEN RETURN jsonb_build_object('result','already_closed'); END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open','in_progress','done','dismissed') THEN
    RETURN jsonb_build_object('result','invalid_status'); END IF;
  UPDATE ttc_action_item SET
    status = COALESCE(p_status, status),
    owner_id = CASE WHEN p_set_owner THEN p_owner ELSE owner_id END,
    priority = COALESCE(p_priority, priority),
    updated_at = now(),
    resolved_at = CASE WHEN COALESCE(p_status, status) IN ('done','dismissed') THEN now() ELSE NULL END
   WHERE id = p_item_id;
  INSERT INTO ttc_action_item_event (account_id, item_id, actor_id, event, detail)
  VALUES (p_account_id, p_item_id, p_actor, 'updated',
    jsonb_build_object('status', p_status, 'owner', p_owner, 'priority', p_priority, 'note', p_note));
  RETURN jsonb_build_object('result','ok');
END $$;

-- System-driven close (e.g. the trial was decided elsewhere).
CREATE OR REPLACE FUNCTION public.ttc_action_close_subject(
  p_account_id UUID, p_subject_type TEXT, p_subject_id UUID, p_types TEXT[], p_actor UUID
) RETURNS INTEGER LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE n INTEGER;
BEGIN
  WITH c AS (
    UPDATE ttc_action_item SET status='done', resolved_at=now(), updated_at=now()
     WHERE account_id=p_account_id AND subject_type=p_subject_type AND subject_id=p_subject_id
       AND status IN ('open','in_progress') AND (p_types IS NULL OR type = ANY(p_types))
    RETURNING id)
  INSERT INTO ttc_action_item_event (account_id, item_id, actor_id, event, detail)
  SELECT p_account_id, id, p_actor, 'auto_closed', '{}'::jsonb FROM c;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- ---------- event outbox (WhatsApp / team notifications via transport) ----------
CREATE TABLE IF NOT EXISTS ttc_event_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  person_id UUID,
  contact_id UUID,
  subject_type TEXT NOT NULL,
  subject_id UUID NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','skipped','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  UNIQUE (account_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_ttc_outbox_due ON ttc_event_outbox (state, next_attempt_at) WHERE state = 'pending';
-- Per event type: what to send. template_name NULL => free text (only inside the 24h window).
CREATE TABLE IF NOT EXISTS ttc_notification_config (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  template_name TEXT,
  language TEXT NOT NULL DEFAULT 'en',
  body_text TEXT,
  param_keys TEXT[] NOT NULL DEFAULT '{}',   -- ordered payload keys -> template {{1}},{{2}}…
  PRIMARY KEY (account_id, event_type)
);

CREATE OR REPLACE FUNCTION public.ttc_emit_event(
  p_account_id UUID, p_event TEXT, p_person UUID, p_subject_type TEXT, p_subject_id UUID, p_payload JSONB, p_key TEXT,
  p_at TIMESTAMPTZ DEFAULT now()
) RETURNS VOID LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_contact UUID;
BEGIN
  SELECT contact_id INTO v_contact FROM ttc_contact_person
   WHERE account_id = p_account_id AND person_id = p_person ORDER BY linked_at LIMIT 1;
  INSERT INTO ttc_event_outbox (account_id, event_type, person_id, contact_id, subject_type, subject_id, payload, idempotency_key, next_attempt_at)
  VALUES (p_account_id, p_event, p_person, v_contact, p_subject_type, p_subject_id, COALESCE(p_payload,'{}'::jsonb), p_key, p_at)
  ON CONFLICT (account_id, idempotency_key) DO NOTHING;
END $$;

-- ---------- A. PEOPLE ----------
ALTER TABLE ttc_person
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','merged')),
  ADD COLUMN IF NOT EXISTS merged_into_id UUID REFERENCES ttc_person(id),
  ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_ttc_person_status ON ttc_person(account_id, status);

CREATE TABLE IF NOT EXISTS ttc_person_note (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES ttc_person(id) ON DELETE CASCADE,
  author_id UUID, body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ttc_person_note ON ttc_person_note(person_id, created_at);

CREATE TABLE IF NOT EXISTS ttc_person_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  person_id UUID NOT NULL,   -- no FK: audit must survive any cleanup
  event TEXT NOT NULL, actor_id UUID, detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ttc_person_audit ON ttc_person_audit(person_id, created_at);

-- Merged people must never own a live identifier.
CREATE OR REPLACE FUNCTION public.ttc_identifier_guard() RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
DECLARE s TEXT;
BEGIN
  IF NEW.valid_to IS NULL THEN
    SELECT status INTO s FROM ttc_person WHERE id = NEW.person_id;
    IF s = 'merged' THEN RAISE EXCEPTION 'cannot attach identifier to a merged person'; END IF;
  END IF;
  IF NEW.kind = 'email' AND NEW.value_norm !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'invalid email'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ttc_identifier_guard ON ttc_identifier;
CREATE TRIGGER trg_ttc_identifier_guard BEFORE INSERT OR UPDATE ON ttc_identifier
  FOR EACH ROW EXECUTE FUNCTION public.ttc_identifier_guard();

-- Resolve (never silently merge). Anchor = whatsapp owner. Any identifier that
-- belongs to ANOTHER person goes to the duplicate-review queue.
CREATE OR REPLACE FUNCTION public.ttc_resolve_person(
  p_account_id UUID, p_contact_id UUID, p_whatsapp TEXT, p_username TEXT, p_email TEXT, p_source TEXT, p_actor UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_wa TEXT := regexp_replace(COALESCE(p_whatsapp,''), '\D', '', 'g');
  v_tv TEXT := NULLIF(lower(regexp_replace(btrim(COALESCE(p_username,'')), '^@', '')), '');
  v_em TEXT := NULLIF(lower(btrim(COALESCE(p_email,''))), '');
  v_wa_p UUID; v_tv_p UUID; v_em_p UUID; v_person UUID; v_created BOOLEAN := FALSE; v_review BOOLEAN := FALSE;
  v_other UUID;
BEGIN
  IF length(v_wa) < 8 THEN RAISE EXCEPTION 'invalid whatsapp number'; END IF;
  IF v_tv IS NOT NULL AND v_tv !~ '^[a-z0-9_-]{2,30}$' THEN RETURN jsonb_build_object('result','invalid_username'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('wa:'||p_account_id||v_wa, 0));
  IF v_tv IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('tv:'||p_account_id||v_tv, 0)); END IF;

  SELECT person_id INTO v_wa_p FROM ttc_identifier WHERE account_id=p_account_id AND kind='whatsapp' AND value_norm=v_wa AND valid_to IS NULL;
  IF v_tv IS NOT NULL THEN SELECT person_id INTO v_tv_p FROM ttc_identifier WHERE account_id=p_account_id AND kind='tradingview' AND value_norm=v_tv AND valid_to IS NULL; END IF;
  IF v_em IS NOT NULL THEN SELECT person_id INTO v_em_p FROM ttc_identifier WHERE account_id=p_account_id AND kind='email' AND value_norm=v_em AND valid_to IS NULL; END IF;

  IF v_wa_p IS NULL AND (v_tv_p IS NOT NULL OR v_em_p IS NOT NULL) THEN
    -- Known username/email arriving from an unknown number: possibly the same
    -- person on a new phone, possibly not. Human decides.
    v_other := COALESCE(v_tv_p, v_em_p);
    INSERT INTO ttc_duplicate_review (account_id, reason, contact_id, person_id, username_norm)
    VALUES (p_account_id, CASE WHEN v_tv_p IS NOT NULL THEN 'username_used_from_new_number' ELSE 'email_used_from_new_number' END,
            p_contact_id, v_other, COALESCE(v_tv, v_em)) ON CONFLICT DO NOTHING;
    PERFORM ttc_action_open(p_account_id,'duplicate_review','high','person',v_other,'Identity needs review: known identifier from a new WhatsApp number',
      jsonb_build_object('contact_id',p_contact_id), 'dup:'||v_other||':'||COALESCE(v_tv,v_em), NULL, v_other);
    RETURN jsonb_build_object('result','review_required','person_id',v_other);
  END IF;

  v_person := v_wa_p;
  IF v_person IS NULL THEN
    INSERT INTO ttc_person (account_id) VALUES (p_account_id) RETURNING id INTO v_person;
    INSERT INTO ttc_identifier (account_id, person_id, kind, value_norm, source) VALUES (p_account_id, v_person, 'whatsapp', v_wa, COALESCE(p_source,'unknown'));
    INSERT INTO ttc_person_audit (account_id, person_id, event, actor_id, detail) VALUES (p_account_id, v_person, 'created', p_actor, jsonb_build_object('source',p_source));
    v_created := TRUE;
  END IF;
  IF p_contact_id IS NOT NULL THEN
    INSERT INTO ttc_contact_person (account_id, contact_id, person_id) VALUES (p_account_id, p_contact_id, v_person) ON CONFLICT DO NOTHING;
  END IF;

  IF v_tv IS NOT NULL THEN
    IF v_tv_p IS NULL THEN
      INSERT INTO ttc_identifier (account_id, person_id, kind, value_norm, source) VALUES (p_account_id, v_person, 'tradingview', v_tv, COALESCE(p_source,'unknown'));
      INSERT INTO ttc_person_audit (account_id, person_id, event, actor_id, detail) VALUES (p_account_id, v_person, 'identifier_added', p_actor, jsonb_build_object('kind','tradingview','value',v_tv));
    ELSIF v_tv_p <> v_person THEN
      v_review := TRUE;
      INSERT INTO ttc_duplicate_review (account_id, reason, contact_id, person_id, other_person_id, username_norm)
      VALUES (p_account_id,'identifiers_belong_to_different_people',p_contact_id,v_person,v_tv_p,v_tv) ON CONFLICT DO NOTHING;
      PERFORM ttc_action_open(p_account_id,'duplicate_review','high','person',v_person,'Two people claim the same TradingView username',
        jsonb_build_object('username',v_tv,'other_person_id',v_tv_p), 'dup:'||least(v_person,v_tv_p)||':'||greatest(v_person,v_tv_p), NULL, v_person);
    END IF;
  END IF;
  IF v_em IS NOT NULL THEN
    IF v_em_p IS NULL THEN
      INSERT INTO ttc_identifier (account_id, person_id, kind, value_norm, source) VALUES (p_account_id, v_person, 'email', v_em, COALESCE(p_source,'unknown'));
      INSERT INTO ttc_person_audit (account_id, person_id, event, actor_id, detail) VALUES (p_account_id, v_person, 'identifier_added', p_actor, jsonb_build_object('kind','email'));
    ELSIF v_em_p <> v_person THEN
      v_review := TRUE;
      INSERT INTO ttc_duplicate_review (account_id, reason, contact_id, person_id, other_person_id, username_norm)
      VALUES (p_account_id,'identifiers_belong_to_different_people',p_contact_id,v_person,v_em_p,v_em) ON CONFLICT DO NOTHING;
      PERFORM ttc_action_open(p_account_id,'duplicate_review','high','person',v_person,'Two people claim the same email',
        '{}'::jsonb, 'dup:'||least(v_person,v_em_p)||':'||greatest(v_person,v_em_p), NULL, v_person);
    END IF;
  END IF;
  RETURN jsonb_build_object('result', CASE WHEN v_review THEN 'review_required' ELSE 'ok' END,
    'person_id', v_person, 'created', v_created, 'conflict_person_id', CASE WHEN v_review THEN COALESCE(v_tv_p, v_em_p) END);
END $$;

-- Idempotent backfill: one person per existing contact with a usable phone.
CREATE OR REPLACE FUNCTION public.ttc_backfill_people(p_account_id UUID) RETURNS INTEGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE c RECORD; n INTEGER := 0; r JSONB;
BEGIN
  FOR c IN SELECT id, phone, email FROM contacts
            WHERE account_id = p_account_id
              AND NOT EXISTS (SELECT 1 FROM ttc_contact_person l WHERE l.account_id = p_account_id AND l.contact_id = contacts.id)
              AND length(regexp_replace(COALESCE(phone,''),'\D','','g')) >= 8 LOOP
    r := ttc_resolve_person(p_account_id, c.id, c.phone, NULL, NULL, 'backfill', NULL);
    IF (r->>'result') = 'ok' THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION public.ttc_add_identifier(
  p_account_id UUID, p_person_id UUID, p_kind TEXT, p_value TEXT, p_actor UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v TEXT; owner UUID;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ttc_person WHERE id=p_person_id AND account_id=p_account_id AND status='active') THEN
    RETURN jsonb_build_object('result','person_not_found'); END IF;
  v := CASE p_kind WHEN 'whatsapp' THEN regexp_replace(COALESCE(p_value,''),'\D','','g')
                   WHEN 'tradingview' THEN lower(regexp_replace(btrim(COALESCE(p_value,'')),'^@',''))
                   WHEN 'email' THEN lower(btrim(COALESCE(p_value,''))) ELSE NULL END;
  IF v IS NULL OR v = '' OR (p_kind='tradingview' AND v !~ '^[a-z0-9_-]{2,30}$') OR (p_kind='whatsapp' AND length(v) < 8) THEN
    RETURN jsonb_build_object('result','invalid_identifier'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('id:'||p_account_id||p_kind||v, 0));
  SELECT person_id INTO owner FROM ttc_identifier WHERE account_id=p_account_id AND kind=p_kind AND value_norm=v AND valid_to IS NULL;
  IF owner = p_person_id THEN RETURN jsonb_build_object('result','already_linked'); END IF;
  IF owner IS NOT NULL THEN
    INSERT INTO ttc_duplicate_review (account_id, reason, person_id, other_person_id, username_norm)
    VALUES (p_account_id,'identifiers_belong_to_different_people',p_person_id,owner,v) ON CONFLICT DO NOTHING;
    PERFORM ttc_action_open(p_account_id,'duplicate_review','high','person',p_person_id,'Identifier already belongs to another person',
      jsonb_build_object('kind',p_kind), 'dup:'||least(p_person_id,owner)||':'||greatest(p_person_id,owner), NULL, p_person_id);
    RETURN jsonb_build_object('result','owned_by_other_person','other_person_id',owner,'review',true);
  END IF;
  INSERT INTO ttc_identifier (account_id, person_id, kind, value_norm, source) VALUES (p_account_id,p_person_id,p_kind,v,'manual');
  INSERT INTO ttc_person_audit (account_id, person_id, event, actor_id, detail) VALUES (p_account_id,p_person_id,'identifier_added',p_actor,jsonb_build_object('kind',p_kind,'value',v));
  RETURN jsonb_build_object('result','ok');
END $$;

CREATE OR REPLACE FUNCTION public.ttc_remove_identifier(p_account_id UUID, p_identifier_id UUID, p_actor UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE i ttc_identifier%ROWTYPE; n INTEGER;
BEGIN
  SELECT * INTO i FROM ttc_identifier WHERE id=p_identifier_id AND account_id=p_account_id AND valid_to IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  SELECT count(*) INTO n FROM ttc_identifier WHERE person_id=i.person_id AND valid_to IS NULL;
  IF n <= 1 THEN RETURN jsonb_build_object('result','last_identifier'); END IF;
  UPDATE ttc_identifier SET valid_to = now() WHERE id = i.id;  -- history kept; trial username rows stay as evidence
  INSERT INTO ttc_person_audit (account_id, person_id, event, actor_id, detail) VALUES (p_account_id,i.person_id,'identifier_retired',p_actor,jsonb_build_object('kind',i.kind,'value',i.value_norm));
  RETURN jsonb_build_object('result','ok');
END $$;

-- ---------- B. TRIALS (reconciles 061 ttc_trial / ttc_request_trial) ----------
ALTER TABLE ttc_trial
  ADD COLUMN IF NOT EXISTS product TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS duration_days INTEGER,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS decision_note TEXT,
  ADD COLUMN IF NOT EXISTS superseded_by UUID REFERENCES ttc_trial(id);
-- Old statuses (reserved/granted) are mapped, then the vocabulary is the spec's.
ALTER TABLE ttc_trial DROP CONSTRAINT IF EXISTS ttc_trial_access_status_check;
UPDATE ttc_trial SET access_status = 'pending' WHERE access_status = 'reserved';
UPDATE ttc_trial SET access_status = 'active', activated_at = COALESCE(activated_at, granted_at) WHERE access_status = 'granted';
ALTER TABLE ttc_trial ALTER COLUMN access_status SET DEFAULT 'pending';
ALTER TABLE ttc_trial ADD CONSTRAINT ttc_trial_access_status_check
  CHECK (access_status IN ('pending','under_review','approved','active','expired','rejected','revoked'));
-- One eligible trial per person and product; per username and product, across people.
ALTER TABLE ttc_trial DROP CONSTRAINT IF EXISTS ttc_trial_account_id_person_id_key;
ALTER TABLE ttc_trial DROP CONSTRAINT IF EXISTS ttc_trial_account_id_username_norm_key;
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_trial_person_product ON ttc_trial (account_id, person_id, product) WHERE superseded_by IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_trial_username_product ON ttc_trial (account_id, username_norm, product) WHERE superseded_by IS NULL;
CREATE INDEX IF NOT EXISTS idx_ttc_trial_status ON ttc_trial (account_id, access_status, expires_at);
ALTER TABLE ttc_trial_event
  ADD COLUMN IF NOT EXISTS actor_id UUID, ADD COLUMN IF NOT EXISTS from_status TEXT, ADD COLUMN IF NOT EXISTS to_status TEXT;

-- ---------- E. ACCESS ----------
CREATE TABLE IF NOT EXISTS ttc_access_grant (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES ttc_person(id),
  product TEXT NOT NULL DEFAULT 'default',
  provider TEXT NOT NULL DEFAULT 'tradingview_manual',
  source_type TEXT NOT NULL CHECK (source_type IN ('trial','payment','manual')),
  source_id UUID,
  status TEXT NOT NULL DEFAULT 'pending_grant' CHECK (status IN
    ('pending_grant','active','suspended','pending_revoke','revoked','expired','failed')),
  pending_action TEXT CHECK (pending_action IN ('grant','revoke','extend','suspend','resume')),
  pending_params JSONB NOT NULL DEFAULT '{}'::jsonb,
  external_ref TEXT,
  starts_at TIMESTAMPTZ, expires_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- No duplicate live grants per person/product/provider.
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_access_live ON ttc_access_grant (account_id, person_id, product, provider)
  WHERE status IN ('pending_grant','active','suspended','pending_revoke');
CREATE INDEX IF NOT EXISTS idx_ttc_access_person ON ttc_access_grant (person_id);
CREATE INDEX IF NOT EXISTS idx_ttc_access_expiry ON ttc_access_grant (status, expires_at);
CREATE TABLE IF NOT EXISTS ttc_access_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  grant_id UUID NOT NULL REFERENCES ttc_access_grant(id) ON DELETE CASCADE,
  event TEXT NOT NULL, actor_id UUID, from_status TEXT, to_status TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ttc_access_event ON ttc_access_event (grant_id, created_at);

CREATE OR REPLACE FUNCTION public.ttc__access_log(p_acc UUID, p_grant UUID, p_event TEXT, p_actor UUID, p_from TEXT, p_to TEXT, p_detail JSONB)
RETURNS VOID LANGUAGE sql SECURITY INVOKER SET search_path = public AS $$
  INSERT INTO ttc_access_event (account_id, grant_id, event, actor_id, from_status, to_status, detail)
  VALUES (p_acc, p_grant, p_event, p_actor, p_from, p_to, COALESCE(p_detail,'{}'::jsonb));
$$;

-- Grant request. Idempotent: returns the live grant instead of duplicating.
CREATE OR REPLACE FUNCTION public.ttc_access_grant_request(
  p_account_id UUID, p_person_id UUID, p_product TEXT, p_provider TEXT, p_source_type TEXT, p_source_id UUID,
  p_expires_at TIMESTAMPTZ, p_actor UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE g ttc_access_grant%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ttc_person WHERE id=p_person_id AND account_id=p_account_id AND status='active') THEN
    RETURN jsonb_build_object('result','person_not_found'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('acc:'||p_account_id||p_person_id||COALESCE(p_product,'default')||COALESCE(p_provider,''), 0));
  SELECT * INTO g FROM ttc_access_grant WHERE account_id=p_account_id AND person_id=p_person_id AND product=COALESCE(p_product,'default')
     AND provider=COALESCE(p_provider,'tradingview_manual') AND status IN ('pending_grant','active','suspended','pending_revoke');
  IF FOUND THEN RETURN jsonb_build_object('result','already_exists','grant_id',g.id,'status',g.status); END IF;
  INSERT INTO ttc_access_grant (account_id, person_id, product, provider, source_type, source_id, pending_action, expires_at)
  VALUES (p_account_id, p_person_id, COALESCE(p_product,'default'), COALESCE(p_provider,'tradingview_manual'),
          p_source_type, p_source_id, 'grant', p_expires_at) RETURNING * INTO g;
  PERFORM ttc__access_log(p_account_id, g.id, 'grant_requested', p_actor, NULL, 'pending_grant', jsonb_build_object('source_type',p_source_type,'source_id',p_source_id));
  -- The external step (e.g. adding the user on TradingView) is explicit and human-confirmed.
  PERFORM ttc_action_open(p_account_id,'access_manual_step','high','access_grant',g.id,
    'Grant external access, then confirm in CRM', jsonb_build_object('provider',g.provider,'product',g.product),
    'access:'||g.id||':grant', NULL, p_person_id);
  RETURN jsonb_build_object('result','ok','grant_id',g.id,'status',g.status);
END $$;

CREATE OR REPLACE FUNCTION public.ttc_access_request_change(
  p_account_id UUID, p_grant_id UUID, p_action TEXT, p_new_expires_at TIMESTAMPTZ, p_actor UUID, p_note TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE g ttc_access_grant%ROWTYPE; v_to TEXT;
BEGIN
  SELECT * INTO g FROM ttc_access_grant WHERE id=p_grant_id AND account_id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF g.pending_action IS NOT NULL THEN RETURN jsonb_build_object('result','change_in_flight','pending_action',g.pending_action); END IF;
  IF NOT ((p_action='revoke' AND g.status IN ('active','suspended'))
       OR (p_action='extend' AND g.status IN ('active','suspended'))
       OR (p_action='suspend' AND g.status = 'active')
       OR (p_action='resume' AND g.status = 'suspended')) THEN
    RETURN jsonb_build_object('result','invalid_transition','status',g.status); END IF;
  IF p_action='extend' AND (p_new_expires_at IS NULL OR p_new_expires_at <= COALESCE(g.expires_at, now())) THEN
    RETURN jsonb_build_object('result','invalid_expiry'); END IF;
  v_to := CASE WHEN p_action='revoke' THEN 'pending_revoke' ELSE g.status END;
  UPDATE ttc_access_grant SET pending_action=p_action, status=v_to, attempts=0, last_error=NULL, updated_at=now(),
         pending_params=jsonb_build_object('expires_at',p_new_expires_at,'note',p_note) WHERE id=g.id;
  PERFORM ttc__access_log(p_account_id, g.id, p_action||'_requested', p_actor, g.status, v_to, jsonb_build_object('note',p_note,'expires_at',p_new_expires_at));
  PERFORM ttc_action_open(p_account_id,'access_manual_step','high','access_grant',g.id,
    'Perform external '||p_action||', then confirm in CRM', jsonb_build_object('provider',g.provider),
    'access:'||g.id||':'||p_action, NULL, g.person_id);
  RETURN jsonb_build_object('result','ok','status',v_to,'pending_action',p_action);
END $$;

-- Operator (or a future integration) confirms the external step happened.
CREATE OR REPLACE FUNCTION public.ttc_access_confirm(
  p_account_id UUID, p_grant_id UUID, p_actor UUID, p_external_ref TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE g ttc_access_grant%ROWTYPE; v_to TEXT; v_exp TIMESTAMPTZ; t ttc_trial%ROWTYPE; s ttc_settings%ROWTYPE;
BEGIN
  SELECT * INTO g FROM ttc_access_grant WHERE id=p_grant_id AND account_id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF g.pending_action IS NULL THEN RETURN jsonb_build_object('result','nothing_pending','status',g.status); END IF;
  v_exp := g.expires_at;
  CASE g.pending_action
    WHEN 'grant'   THEN v_to := 'active';
    WHEN 'revoke'  THEN v_to := 'revoked';
    WHEN 'suspend' THEN v_to := 'suspended';
    WHEN 'resume'  THEN v_to := 'active';
    WHEN 'extend'  THEN v_to := g.status; v_exp := (g.pending_params->>'expires_at')::timestamptz;
  END CASE;
  IF COALESCE(g.pending_action,'grant') = 'grant' AND g.source_type = 'trial' THEN
    SELECT * INTO t FROM ttc_trial WHERE id = g.source_id AND account_id = p_account_id FOR UPDATE;
    IF FOUND AND t.access_status = 'approved' THEN
      s := ttc_settings_get(p_account_id);
      v_exp := now() + make_interval(days => COALESCE(t.duration_days, s.trial_days, 7));
      UPDATE ttc_trial SET access_status='active', activated_at=now(), expires_at=v_exp, end_date=(v_exp AT TIME ZONE 'UTC')::date WHERE id=t.id;
      INSERT INTO ttc_trial_event (account_id, trial_id, event, actor_id, from_status, to_status, detail)
      VALUES (p_account_id, t.id, 'activated', p_actor, 'approved', 'active', jsonb_build_object('grant_id', g.id, 'expires_at', v_exp));
      PERFORM ttc_emit_event(p_account_id,'trial_activated',t.person_id,'trial',t.id,jsonb_build_object('expires_at',v_exp),'trial_activated:'||t.id);
      IF s.trial_reminder_days > 0 THEN
        PERFORM ttc_emit_event(p_account_id,'trial_expiring',t.person_id,'trial',t.id,jsonb_build_object('expires_at',v_exp),
          'trial_expiring:'||t.id, GREATEST(now(), v_exp - make_interval(days => s.trial_reminder_days)));
      END IF;
    END IF;
  END IF;
  IF COALESCE(g.pending_action,'grant') = 'revoke' AND g.source_type = 'trial' THEN
    UPDATE ttc_trial SET access_status='revoked', revoked_at=COALESCE(revoked_at, now())
     WHERE id=g.source_id AND account_id=p_account_id AND access_status IN ('active','approved');
  END IF;
  UPDATE ttc_access_grant SET status=v_to, pending_action=NULL, pending_params='{}'::jsonb, last_error=NULL,
         external_ref=COALESCE(NULLIF(p_external_ref,''), external_ref), expires_at=v_exp,
         starts_at=CASE WHEN COALESCE(g.pending_action,'grant')='grant' THEN now() ELSE starts_at END, updated_at=now() WHERE id=g.id;
  PERFORM ttc__access_log(p_account_id, g.id, COALESCE(g.pending_action,'grant')||'_confirmed', p_actor, g.status, v_to, jsonb_build_object('external_ref',p_external_ref));
  PERFORM ttc_action_close_subject(p_account_id,'access_grant',g.id,ARRAY['access_manual_step','access_failure'],p_actor);
  RETURN jsonb_build_object('result','ok','status',v_to);
END $$;

-- External step failed / cannot be confirmed: retryable, surfaces in the queue.
CREATE OR REPLACE FUNCTION public.ttc_access_fail(
  p_account_id UUID, p_grant_id UUID, p_actor UUID, p_error TEXT, p_retryable BOOLEAN
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE g ttc_access_grant%ROWTYPE; v_retry BOOLEAN;
BEGIN
  SELECT * INTO g FROM ttc_access_grant WHERE id=p_grant_id AND account_id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF g.pending_action IS NULL THEN RETURN jsonb_build_object('result','nothing_pending'); END IF;
  -- Only a grant can be abandoned; revoke/extend/suspend stay pending until a human completes them.
  v_retry := COALESCE(p_retryable, TRUE) OR g.pending_action <> 'grant';
  UPDATE ttc_access_grant SET attempts=attempts+1, last_error=left(p_error,500), updated_at=now(),
         status = CASE WHEN NOT v_retry THEN 'failed' ELSE status END,
         pending_action = CASE WHEN NOT v_retry THEN NULL ELSE pending_action END WHERE id=g.id;
  PERFORM ttc__access_log(p_account_id, g.id, g.pending_action||'_failed', p_actor, g.status, NULL, jsonb_build_object('error',left(p_error,500),'retryable',v_retry));
  PERFORM ttc_action_open(p_account_id,'access_failure','urgent','access_grant',g.id,
    'External access '||g.pending_action||' failed', jsonb_build_object('error',left(p_error,500),'retryable',v_retry),
    'access_fail:'||g.id, NULL, g.person_id);
  RETURN jsonb_build_object('result','ok','retryable',v_retry);
END $$;

-- Expire grants whose time is up (called by the maintenance job).
CREATE OR REPLACE FUNCTION public.ttc_access_expire_due(p_account_id UUID DEFAULT NULL) RETURNS INTEGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE n INTEGER := 0; g RECORD;
BEGIN
  FOR g IN SELECT id, account_id, status FROM ttc_access_grant
            WHERE status IN ('active','suspended') AND pending_action IS NULL AND expires_at IS NOT NULL AND expires_at < now()
              AND (p_account_id IS NULL OR account_id = p_account_id) FOR UPDATE SKIP LOCKED LOOP
    UPDATE ttc_access_grant SET status='expired', updated_at=now() WHERE id=g.id;
    PERFORM ttc__access_log(g.account_id, g.id, 'expired', NULL, g.status, 'expired', '{}'::jsonb);
    PERFORM ttc_action_open(g.account_id,'access_manual_step','normal','access_grant',g.id,'Remove expired external access, then confirm',
      '{}'::jsonb,'access:'||g.id||':expired_cleanup', NULL, NULL);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- ---------- B. trial functions ----------
CREATE OR REPLACE FUNCTION public.ttc_request_trial(
  p_account_id UUID, p_contact_id UUID, p_whatsapp TEXT, p_username TEXT, p_idempotency_key TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_user TEXT := lower(regexp_replace(btrim(COALESCE(p_username,'')), '^@', ''));
  v_wa TEXT := regexp_replace(COALESCE(p_whatsapp,''), '\D', '', 'g');
  v_prev JSONB; v_res JSONB; v_r JSONB; v_person UUID; v_trial ttc_trial%ROWTYPE; v_tv_owner UUID; s ttc_settings%ROWTYPE;
  v_product TEXT := 'default';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM contacts WHERE id = p_contact_id AND account_id = p_account_id) THEN
    RAISE EXCEPTION 'contact not in account'; END IF;
  IF v_user !~ '^[a-z0-9_-]{2,30}$' THEN RETURN jsonb_build_object('result','invalid_username'); END IF;
  IF length(v_wa) < 8 THEN RAISE EXCEPTION 'invalid whatsapp number'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('trialreq:'||p_account_id||p_idempotency_key, 0));
  SELECT result INTO v_prev FROM ttc_action_log WHERE account_id=p_account_id AND idempotency_key=p_idempotency_key;
  IF FOUND THEN RETURN v_prev || jsonb_build_object('replayed', true); END IF;

  v_r := ttc_resolve_person(p_account_id, p_contact_id, v_wa, v_user, NULL, 'trial_request', NULL);
  IF (v_r->>'result') <> 'ok' THEN
    -- same wire result as 061 so existing flows keep working
    v_res := jsonb_build_object('result','username_linked_elsewhere','review',true);
  ELSE
    v_person := (v_r->>'person_id')::uuid;
    SELECT person_id INTO v_tv_owner FROM ttc_identifier WHERE account_id=p_account_id AND kind='tradingview' AND value_norm=v_user AND valid_to IS NULL;
    SELECT * INTO v_trial FROM ttc_trial WHERE account_id=p_account_id AND person_id=v_person AND product=v_product AND superseded_by IS NULL;
    IF FOUND THEN
      IF v_trial.access_status IN ('pending','under_review','approved','active') THEN
        v_res := jsonb_build_object('result','in_progress','access_status',v_trial.access_status,'end_date',v_trial.end_date,'trial_id',v_trial.id);
      ELSE v_res := jsonb_build_object('result','already_used','trial_id',v_trial.id); END IF;
    ELSIF EXISTS (SELECT 1 FROM ttc_trial WHERE account_id=p_account_id AND username_norm=v_user AND product=v_product AND superseded_by IS NULL) THEN
      -- Username already consumed a trial under another person record.
      INSERT INTO ttc_duplicate_review (account_id, reason, contact_id, person_id, username_norm)
      VALUES (p_account_id,'username_already_has_trial',p_contact_id,v_person,v_user) ON CONFLICT DO NOTHING;
      PERFORM ttc_action_open(p_account_id,'duplicate_review','high','person',v_person,'Username already used for a trial by someone else',
        jsonb_build_object('username',v_user),'dup:trialuser:'||p_account_id||':'||v_user,NULL,v_person);
      v_res := jsonb_build_object('result','username_linked_elsewhere','review',true);
    ELSE
      s := ttc_settings_get(p_account_id);
      INSERT INTO ttc_trial (account_id, person_id, username_norm, product, access_status, duration_days)
      VALUES (p_account_id, v_person, v_user, v_product, 'pending', s.trial_days) RETURNING * INTO v_trial;
      INSERT INTO ttc_trial_event (account_id, trial_id, event, to_status, detail, idempotency_key)
      VALUES (p_account_id, v_trial.id, 'requested','pending', jsonb_build_object('contact_id',p_contact_id), p_idempotency_key);
      PERFORM ttc_action_open(p_account_id,'trial_approval','normal','trial',v_trial.id,'Approve TradingView trial for '||v_user,
        jsonb_build_object('username',v_user),'trial:'||v_trial.id||':approval',NULL,v_person);
      PERFORM ttc_emit_event(p_account_id,'trial_requested',v_person,'trial',v_trial.id,'{}'::jsonb,'trial_requested:'||v_trial.id);
      v_res := jsonb_build_object('result','reserved','trial_id',v_trial.id);
      IF COALESCE(s.trial_auto_approve, FALSE) THEN
        PERFORM ttc_trial_transition(p_account_id, v_trial.id, 'approved', NULL, 'auto-approved by settings');
      END IF;
    END IF;
  END IF;
  INSERT INTO ttc_action_log (account_id, idempotency_key, action, result) VALUES (p_account_id, p_idempotency_key, 'request_trial', v_res);
  RETURN v_res;
END $$;

CREATE OR REPLACE FUNCTION public.ttc_trial_transition(
  p_account_id UUID, p_trial_id UUID, p_to TEXT, p_actor UUID, p_note TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE t ttc_trial%ROWTYPE; v_ok BOOLEAN; g JSONB;
BEGIN
  SELECT * INTO t FROM ttc_trial WHERE id=p_trial_id AND account_id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  v_ok := (t.access_status='pending'      AND p_to IN ('under_review','approved','rejected'))
       OR (t.access_status='under_review' AND p_to IN ('approved','rejected'))
       OR (t.access_status='approved'     AND p_to IN ('rejected','revoked'))
       OR (t.access_status='active'       AND p_to IN ('revoked','expired'));
  IF NOT v_ok THEN RETURN jsonb_build_object('result','invalid_transition','from',t.access_status,'to',p_to); END IF;
  -- 'active' is reached only through confirmed external access (ttc_access_confirm).
  UPDATE ttc_trial SET access_status=p_to, decision_note=COALESCE(p_note,decision_note),
    approved_at = CASE WHEN p_to='approved' THEN now() ELSE approved_at END,
    rejected_at = CASE WHEN p_to='rejected' THEN now() ELSE rejected_at END,
    revoked_at  = CASE WHEN p_to='revoked'  THEN now() ELSE revoked_at END,
    expired_at  = CASE WHEN p_to='expired'  THEN now() ELSE expired_at END WHERE id=t.id;
  INSERT INTO ttc_trial_event (account_id, trial_id, event, actor_id, from_status, to_status, detail)
  VALUES (p_account_id, t.id, p_to, p_actor, t.access_status, p_to, jsonb_build_object('note',p_note));
  IF p_to IN ('approved','rejected','revoked','expired') THEN
    PERFORM ttc_action_close_subject(p_account_id,'trial',t.id,ARRAY['trial_approval','trial_expiring'],p_actor);
  END IF;
  IF p_to IN ('rejected','revoked') THEN
    -- A grant never confirmed externally is simply cancelled.
    PERFORM ttc__access_log(p_account_id, ag.id, 'cancelled_before_grant', p_actor, 'pending_grant', 'revoked', jsonb_build_object('trial_id',t.id))
      FROM ttc_access_grant ag WHERE ag.account_id=p_account_id AND ag.source_type='trial' AND ag.source_id=t.id AND ag.status='pending_grant';
    PERFORM ttc_action_close_subject(p_account_id,'access_grant',ag.id,ARRAY['access_manual_step'],p_actor)
      FROM ttc_access_grant ag WHERE ag.account_id=p_account_id AND ag.source_type='trial' AND ag.source_id=t.id AND ag.status='pending_grant';
    UPDATE ttc_access_grant SET status='revoked', pending_action=NULL, updated_at=now()
     WHERE account_id=p_account_id AND source_type='trial' AND source_id=t.id AND status='pending_grant';
  END IF;
  IF p_to = 'approved' THEN
    g := ttc_access_grant_request(p_account_id, t.person_id, t.product, 'tradingview_manual', 'trial', t.id, NULL, p_actor);
    PERFORM ttc_emit_event(p_account_id,'trial_approved',t.person_id,'trial',t.id,'{}'::jsonb,'trial_approved:'||t.id);
  ELSIF p_to = 'rejected' THEN
    PERFORM ttc_emit_event(p_account_id,'trial_rejected',t.person_id,'trial',t.id,'{}'::jsonb,'trial_rejected:'||t.id);
  ELSIF p_to = 'revoked' THEN
    -- Revoke external access too, when a grant exists.
    PERFORM ttc_access_request_change(p_account_id, ag.id, 'revoke', NULL, p_actor, 'trial revoked')
       FROM ttc_access_grant ag WHERE ag.account_id=p_account_id AND ag.source_type='trial' AND ag.source_id=t.id AND ag.status IN ('active','suspended');
  END IF;
  RETURN jsonb_build_object('result','ok','status',p_to,'access_grant',g);
END $$;

-- Maintenance: expire due trials, queue reminders for ones about to expire.
CREATE OR REPLACE FUNCTION public.ttc_process_trials(p_account_id UUID DEFAULT NULL) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE t RECORD; v_exp INTEGER := 0; v_rem INTEGER := 0; s ttc_settings%ROWTYPE;
BEGIN
  FOR t IN SELECT * FROM ttc_trial WHERE access_status='active' AND expires_at < now()
            AND (p_account_id IS NULL OR account_id = p_account_id) FOR UPDATE SKIP LOCKED LOOP
    UPDATE ttc_trial SET access_status='expired', expired_at=now() WHERE id=t.id;
    INSERT INTO ttc_trial_event (account_id, trial_id, event, from_status, to_status) VALUES (t.account_id,t.id,'expired','active','expired');
    PERFORM ttc_action_close_subject(t.account_id,'trial',t.id,ARRAY['trial_expiring'],NULL);
    PERFORM ttc_emit_event(t.account_id,'trial_expired',t.person_id,'trial',t.id,'{}'::jsonb,'trial_expired:'||t.id);
    PERFORM ttc_access_request_change(t.account_id, ag.id, 'revoke', NULL, NULL, 'trial expired')
       FROM ttc_access_grant ag WHERE ag.account_id=t.account_id AND ag.source_type='trial' AND ag.source_id=t.id AND ag.status IN ('active','suspended') AND ag.pending_action IS NULL;
    v_exp := v_exp + 1;
  END LOOP;
  FOR t IN SELECT tr.* FROM ttc_trial tr JOIN ttc_settings st ON st.account_id = tr.account_id
            WHERE tr.access_status='active' AND tr.reminder_sent_at IS NULL AND st.trial_reminder_days > 0
              AND tr.expires_at - make_interval(days => st.trial_reminder_days) <= now()
              AND (p_account_id IS NULL OR tr.account_id = p_account_id) FOR UPDATE OF tr SKIP LOCKED LOOP
    UPDATE ttc_trial SET reminder_sent_at = now() WHERE id = t.id;
    PERFORM ttc_emit_event(t.account_id,'trial_expiring',t.person_id,'trial',t.id,jsonb_build_object('expires_at',t.expires_at),'trial_expiring:'||t.id);
    PERFORM ttc_action_open(t.account_id,'trial_expiring','normal','trial',t.id,'Trial expiring soon',
      jsonb_build_object('expires_at',t.expires_at),'trial:'||t.id||':expiring',t.expires_at,t.person_id);
    v_rem := v_rem + 1;
  END LOOP;
  RETURN jsonb_build_object('expired',v_exp,'reminders',v_rem,'access_expired',ttc_access_expire_due(p_account_id));
END $$;

-- ---------- C. BOOKINGS ----------
CREATE TABLE IF NOT EXISTS ttc_booking_type (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (key ~ '^[a-z0-9_-]{2,30}$'),
  name TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 5 AND 480),
  buffer_minutes INTEGER NOT NULL DEFAULT 0 CHECK (buffer_minutes BETWEEN 0 AND 240),
  slot_step_minutes INTEGER NOT NULL DEFAULT 30 CHECK (slot_step_minutes BETWEEN 5 AND 240),
  requires_payment BOOLEAN NOT NULL DEFAULT FALSE,
  price_minor BIGINT CHECK (price_minor IS NULL OR price_minor >= 0),
  currency TEXT CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (account_id, key)
);
CREATE TABLE IF NOT EXISTS ttc_business_hours (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),  -- 0 = Sunday
  start_time TIME NOT NULL, end_time TIME NOT NULL,
  CHECK (end_time > start_time),
  UNIQUE (account_id, weekday, start_time)
);
CREATE TABLE IF NOT EXISTS ttc_availability_exception (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  on_date DATE NOT NULL, closed BOOLEAN NOT NULL DEFAULT TRUE,
  start_time TIME, end_time TIME, reason TEXT,
  CHECK (closed OR (start_time IS NOT NULL AND end_time > start_time)),
  UNIQUE (account_id, on_date)
);
CREATE TABLE IF NOT EXISTS ttc_booking (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  person_id UUID REFERENCES ttc_person(id),
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  type_id UUID NOT NULL REFERENCES ttc_booking_type(id),
  resource TEXT NOT NULL DEFAULT 'default',
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  blocked_until TIMESTAMPTZ NOT NULL,           -- ends_at + buffer
  customer_timezone TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled','completed','no_show')),
  source TEXT NOT NULL DEFAULT 'admin' CHECK (source IN ('admin','whatsapp','wordpress','api')),
  external_ref TEXT,
  idempotency_key TEXT,
  payment_required BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ, reminder_sent_at TIMESTAMPTZ,
  CHECK (ends_at > starts_at AND blocked_until >= ends_at),
  -- Database-level double-booking protection (live statuses only).
  CONSTRAINT ttc_booking_no_overlap EXCLUDE USING gist (
    account_id WITH =, resource WITH =, tstzrange(starts_at, blocked_until, '[)') WITH &&)
    WHERE (status IN ('pending','confirmed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_booking_idem ON ttc_booking (account_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_booking_external ON ttc_booking (account_id, source, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ttc_booking_range ON ttc_booking (account_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_ttc_booking_person ON ttc_booking (person_id, starts_at);
CREATE TABLE IF NOT EXISTS ttc_booking_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  booking_id UUID NOT NULL REFERENCES ttc_booking(id) ON DELETE CASCADE,
  event TEXT NOT NULL, actor_id UUID, from_status TEXT, to_status TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ttc_booking_event ON ttc_booking_event (booking_id, created_at);

-- True if [p_start, p_end) lies fully inside business hours (account timezone) and not on a closed day.
CREATE OR REPLACE FUNCTION public.ttc__within_hours(p_account_id UUID, p_start TIMESTAMPTZ, p_end TIMESTAMPTZ, p_tz TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE ls TIMESTAMP := p_start AT TIME ZONE p_tz; le TIMESTAMP := p_end AT TIME ZONE p_tz; ex ttc_availability_exception%ROWTYPE;
BEGIN
  IF ls::date <> le::date THEN RETURN FALSE; END IF;
  SELECT * INTO ex FROM ttc_availability_exception WHERE account_id=p_account_id AND on_date=ls::date;
  IF FOUND THEN
    IF ex.closed THEN RETURN FALSE; END IF;
    RETURN ls::time >= ex.start_time AND le::time <= ex.end_time;
  END IF;
  RETURN EXISTS (SELECT 1 FROM ttc_business_hours h WHERE h.account_id=p_account_id
    AND h.weekday = EXTRACT(DOW FROM ls)::int AND ls::time >= h.start_time AND le::time <= h.end_time);
END $$;

CREATE OR REPLACE FUNCTION public.ttc_create_booking(
  p_account_id UUID, p_type_key TEXT, p_starts_at TIMESTAMPTZ, p_contact_id UUID, p_person_id UUID,
  p_source TEXT, p_external_ref TEXT, p_idempotency_key TEXT, p_actor UUID, p_customer_tz TEXT,
  p_notes TEXT, p_admin_override BOOLEAN DEFAULT FALSE
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE ty ttc_booking_type%ROWTYPE; s ttc_settings%ROWTYPE; b ttc_booking%ROWTYPE; v_end TIMESTAMPTZ; v_person UUID := p_person_id;
BEGIN
  SELECT * INTO ty FROM ttc_booking_type WHERE account_id=p_account_id AND key=p_type_key AND active;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','unknown_booking_type'); END IF;
  s := ttc_settings_get(p_account_id);
  IF p_customer_tz IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_customer_tz) THEN
    RETURN jsonb_build_object('result','invalid_timezone'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bk:'||p_account_id, 0));
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO b FROM ttc_booking WHERE account_id=p_account_id AND idempotency_key=p_idempotency_key;
    IF FOUND THEN RETURN jsonb_build_object('result','ok','replayed',true,'booking_id',b.id,'status',b.status); END IF;
  END IF;
  IF p_external_ref IS NOT NULL THEN
    SELECT * INTO b FROM ttc_booking WHERE account_id=p_account_id AND source=COALESCE(p_source,'admin') AND external_ref=p_external_ref;
    IF FOUND THEN RETURN jsonb_build_object('result','ok','replayed',true,'booking_id',b.id,'status',b.status); END IF;
  END IF;
  v_end := p_starts_at + make_interval(mins => ty.duration_minutes);
  IF NOT p_admin_override THEN
    IF p_starts_at < now() + make_interval(mins => s.min_notice_minutes) THEN RETURN jsonb_build_object('result','too_soon'); END IF;
    IF p_starts_at > now() + make_interval(days => s.max_days_ahead) THEN RETURN jsonb_build_object('result','too_far'); END IF;
    IF NOT ttc__within_hours(p_account_id, p_starts_at, v_end, s.timezone) THEN RETURN jsonb_build_object('result','outside_hours'); END IF;
  END IF;
  IF v_person IS NULL AND p_contact_id IS NOT NULL THEN
    SELECT person_id INTO v_person FROM ttc_contact_person WHERE account_id=p_account_id AND contact_id=p_contact_id;
  END IF;
  IF p_contact_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contacts WHERE id=p_contact_id AND account_id=p_account_id) THEN
    RETURN jsonb_build_object('result','contact_not_found'); END IF;
  IF v_person IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ttc_person WHERE id=v_person AND account_id=p_account_id AND status='active') THEN
    RETURN jsonb_build_object('result','person_not_found'); END IF;
  BEGIN
    INSERT INTO ttc_booking (account_id, person_id, contact_id, type_id, starts_at, ends_at, blocked_until, customer_timezone,
                             status, source, external_ref, idempotency_key, payment_required, notes, created_by)
    VALUES (p_account_id, v_person, p_contact_id, ty.id, p_starts_at, v_end, v_end + make_interval(mins => ty.buffer_minutes), p_customer_tz,
            'pending', COALESCE(p_source,'admin'), p_external_ref, p_idempotency_key, ty.requires_payment, p_notes, p_actor)
    RETURNING * INTO b;
  EXCEPTION WHEN exclusion_violation THEN
    RETURN jsonb_build_object('result','slot_taken');
  END;
  INSERT INTO ttc_booking_event (account_id, booking_id, event, actor_id, to_status, detail)
  VALUES (p_account_id, b.id, 'created', p_actor, 'pending', jsonb_build_object('source',b.source));
  PERFORM ttc_action_open(p_account_id,'booking_confirmation','normal','booking',b.id,'Confirm booking',
    jsonb_build_object('starts_at',b.starts_at),'booking:'||b.id||':confirm',b.starts_at,v_person);
  RETURN jsonb_build_object('result','ok','booking_id',b.id,'status',b.status);
END $$;

CREATE OR REPLACE FUNCTION public.ttc_booking_transition(
  p_account_id UUID, p_booking_id UUID, p_to TEXT, p_actor UUID, p_note TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE b ttc_booking%ROWTYPE; v_ok BOOLEAN; v_paid BOOLEAN;
BEGIN
  SELECT * INTO b FROM ttc_booking WHERE id=p_booking_id AND account_id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  v_ok := (b.status='pending' AND p_to IN ('confirmed','cancelled'))
       OR (b.status='confirmed' AND p_to IN ('cancelled','completed','no_show'));
  IF NOT v_ok THEN RETURN jsonb_build_object('result','invalid_transition','from',b.status,'to',p_to); END IF;
  IF p_to = 'confirmed' AND b.payment_required THEN
    SELECT EXISTS (SELECT 1 FROM ttc_payment WHERE booking_id=b.id AND status IN ('paid','partially_refunded')) INTO v_paid;
    IF NOT v_paid THEN RETURN jsonb_build_object('result','payment_required'); END IF;
  END IF;
  UPDATE ttc_booking SET status=p_to, updated_at=now(), cancelled_at=CASE WHEN p_to='cancelled' THEN now() ELSE cancelled_at END WHERE id=b.id;
  INSERT INTO ttc_booking_event (account_id, booking_id, event, actor_id, from_status, to_status, detail)
  VALUES (p_account_id, b.id, p_to, p_actor, b.status, p_to, jsonb_build_object('note',p_note));
  PERFORM ttc_action_close_subject(p_account_id,'booking',b.id,ARRAY['booking_confirmation'],p_actor);
  IF p_to = 'confirmed' THEN
    PERFORM ttc_emit_event(p_account_id,'booking_confirmed',b.person_id,'booking',b.id,jsonb_build_object('starts_at',b.starts_at),'booking_confirmed:'||b.id);
    PERFORM ttc_emit_event(p_account_id,'booking_reminder',b.person_id,'booking',b.id,jsonb_build_object('starts_at',b.starts_at),
      'booking_reminder:'||b.id||':'||extract(epoch FROM b.starts_at)::bigint, GREATEST(now(), b.starts_at - interval '24 hours'));
  ELSIF p_to = 'cancelled' THEN
    PERFORM ttc_emit_event(p_account_id,'booking_cancelled',b.person_id,'booking',b.id,'{}'::jsonb,'booking_cancelled:'||b.id);
  END IF;
  RETURN jsonb_build_object('result','ok','status',p_to);
END $$;

CREATE OR REPLACE FUNCTION public.ttc_reschedule_booking(
  p_account_id UUID, p_booking_id UUID, p_new_starts_at TIMESTAMPTZ, p_actor UUID, p_admin_override BOOLEAN DEFAULT FALSE
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE b ttc_booking%ROWTYPE; ty ttc_booking_type%ROWTYPE; s ttc_settings%ROWTYPE; v_end TIMESTAMPTZ;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('bk:'||p_account_id, 0));
  SELECT * INTO b FROM ttc_booking WHERE id=p_booking_id AND account_id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF b.status NOT IN ('pending','confirmed') THEN RETURN jsonb_build_object('result','invalid_transition','from',b.status); END IF;
  SELECT * INTO ty FROM ttc_booking_type WHERE id=b.type_id;
  s := ttc_settings_get(p_account_id);
  v_end := p_new_starts_at + make_interval(mins => ty.duration_minutes);
  IF NOT p_admin_override THEN
    IF p_new_starts_at < now() + make_interval(mins => s.min_notice_minutes) THEN RETURN jsonb_build_object('result','too_soon'); END IF;
    IF p_new_starts_at > now() + make_interval(days => s.max_days_ahead) THEN RETURN jsonb_build_object('result','too_far'); END IF;
    IF NOT ttc__within_hours(p_account_id, p_new_starts_at, v_end, s.timezone) THEN RETURN jsonb_build_object('result','outside_hours'); END IF;
  END IF;
  BEGIN
    UPDATE ttc_booking SET starts_at=p_new_starts_at, ends_at=v_end, blocked_until=v_end + make_interval(mins => ty.buffer_minutes),
           reminder_sent_at=NULL, updated_at=now() WHERE id=b.id;
  EXCEPTION WHEN exclusion_violation THEN
    RETURN jsonb_build_object('result','slot_taken');
  END;
  INSERT INTO ttc_booking_event (account_id, booking_id, event, actor_id, from_status, to_status, detail)
  VALUES (p_account_id, b.id, 'rescheduled', p_actor, b.status, b.status,
          jsonb_build_object('old_starts_at',b.starts_at,'new_starts_at',p_new_starts_at));
  IF b.status = 'confirmed' THEN
    PERFORM ttc_emit_event(p_account_id,'booking_rescheduled',b.person_id,'booking',b.id,jsonb_build_object('starts_at',p_new_starts_at),
      'booking_rescheduled:'||b.id||':'||extract(epoch FROM p_new_starts_at)::bigint);
    PERFORM ttc_emit_event(p_account_id,'booking_reminder',b.person_id,'booking',b.id,jsonb_build_object('starts_at',p_new_starts_at),
      'booking_reminder:'||b.id||':'||extract(epoch FROM p_new_starts_at)::bigint, GREATEST(now(), p_new_starts_at - interval '24 hours'));
  END IF;
  RETURN jsonb_build_object('result','ok','starts_at',p_new_starts_at,'ends_at',v_end);
END $$;

-- Free slots for a date range (UTC instants; display tz is the caller's job).
CREATE OR REPLACE FUNCTION public.ttc_get_availability(p_account_id UUID, p_type_key TEXT, p_from DATE, p_to DATE)
RETURNS TABLE (slot_start TIMESTAMPTZ, slot_end TIMESTAMPTZ) LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE ty ttc_booking_type%ROWTYPE; s ttc_settings%ROWTYPE; d DATE; i INTEGER; w RECORD; cur TIMESTAMP; lim TIMESTAMP; v_tz TEXT;
        st TIMESTAMPTZ; en TIMESTAMPTZ; ex ttc_availability_exception%ROWTYPE;
BEGIN
  SELECT * INTO ty FROM ttc_booking_type WHERE account_id=p_account_id AND key=p_type_key AND active;
  IF NOT FOUND THEN RETURN; END IF;
  s := ttc_settings_get(p_account_id);
  v_tz := s.timezone;
  IF p_to - p_from > 62 THEN RETURN; END IF;
  FOR i IN 0..(p_to - p_from) LOOP
    d := p_from + i;
    SELECT * INTO ex FROM ttc_availability_exception WHERE account_id=p_account_id AND on_date=d;
    IF FOUND AND ex.closed THEN CONTINUE; END IF;
    FOR w IN SELECT start_time, end_time FROM (
               SELECT ex.start_time, ex.end_time WHERE ex.on_date IS NOT NULL
               UNION ALL
               SELECT h.start_time, h.end_time FROM ttc_business_hours h
                WHERE ex.on_date IS NULL AND h.account_id=p_account_id AND h.weekday=EXTRACT(DOW FROM d)::int) x LOOP
      cur := d + w.start_time; lim := d + w.end_time;
      WHILE cur + make_interval(mins => ty.duration_minutes) <= lim LOOP
        st := cur AT TIME ZONE v_tz; en := st + make_interval(mins => ty.duration_minutes);
        IF st >= now() + make_interval(mins => s.min_notice_minutes)
           AND st <= now() + make_interval(days => s.max_days_ahead)
           AND NOT EXISTS (SELECT 1 FROM ttc_booking b WHERE b.account_id=p_account_id AND b.status IN ('pending','confirmed')
                 AND tstzrange(b.starts_at, b.blocked_until,'[)') && tstzrange(st, en + make_interval(mins => ty.buffer_minutes),'[)')) THEN
          slot_start := st; slot_end := en; RETURN NEXT;
        END IF;
        cur := cur + make_interval(mins => ty.slot_step_minutes);
      END LOOP;
    END LOOP;
  END LOOP;
END $$;

-- ---------- D. PAYMENTS (provider-independent; live mode impossible) ----------
CREATE TABLE IF NOT EXISTS ttc_payment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  person_id UUID REFERENCES ttc_person(id),
  booking_id UUID REFERENCES ttc_booking(id),
  provider TEXT NOT NULL CHECK (provider IN ('razorpay','stripe')),
  mode TEXT NOT NULL DEFAULT 'test' CHECK (mode = 'test'),
  provider_order_id TEXT,
  provider_payment_id TEXT,
  link_id TEXT, link_url TEXT,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  refunded_minor BIGINT NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND refunded_minor <= amount_minor),
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','pending','paid','failed','cancelled','refunded','partially_refunded')),
  description TEXT,
  idempotency_key TEXT,
  paid_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_payment_provider_txn ON ttc_payment (account_id, provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_payment_provider_order ON ttc_payment (provider, provider_order_id) WHERE provider_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_payment_idem ON ttc_payment (account_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ttc_payment_person ON ttc_payment (person_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ttc_payment_status ON ttc_payment (account_id, status, created_at);

CREATE TABLE IF NOT EXISTS ttc_payment_event (   -- raw webhook storage
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID REFERENCES accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payment_id UUID REFERENCES ttc_payment(id),
  payload JSONB NOT NULL,                       -- redacted by the app before storing
  state TEXT NOT NULL DEFAULT 'received' CHECK (state IN ('received','processed','ignored','failed')),
  error TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  UNIQUE (provider, provider_event_id)          -- duplicate delivery => no second effect
);
CREATE TABLE IF NOT EXISTS ttc_payment_refund (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL REFERENCES ttc_payment(id) ON DELETE CASCADE,
  provider_refund_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (payment_id, provider_refund_id)
);
CREATE TABLE IF NOT EXISTS ttc_payment_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL REFERENCES ttc_payment(id) ON DELETE CASCADE,
  event TEXT NOT NULL, actor_id UUID, from_status TEXT, to_status TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ttc_payment_audit ON ttc_payment_audit (payment_id, created_at);

CREATE OR REPLACE FUNCTION public.ttc_payment_create(
  p_account_id UUID, p_person_id UUID, p_booking_id UUID, p_provider TEXT, p_amount_minor BIGINT, p_tax_minor BIGINT,
  p_currency TEXT, p_description TEXT, p_idempotency_key TEXT, p_actor UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE p ttc_payment%ROWTYPE;
BEGIN
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO p FROM ttc_payment WHERE account_id=p_account_id AND idempotency_key=p_idempotency_key;
    IF FOUND THEN RETURN jsonb_build_object('result','ok','replayed',true,'payment_id',p.id,'status',p.status); END IF;
  END IF;
  IF p_booking_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ttc_booking WHERE id=p_booking_id AND account_id=p_account_id) THEN
    RETURN jsonb_build_object('result','booking_not_found'); END IF;
  IF p_person_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ttc_person WHERE id=p_person_id AND account_id=p_account_id AND status='active') THEN
    RETURN jsonb_build_object('result','person_not_found'); END IF;
  INSERT INTO ttc_payment (account_id, person_id, booking_id, provider, amount_minor, tax_minor, currency, description, idempotency_key, created_by)
  VALUES (p_account_id, p_person_id, p_booking_id, p_provider, p_amount_minor, COALESCE(p_tax_minor,0), upper(p_currency), p_description, p_idempotency_key, p_actor)
  RETURNING * INTO p;
  INSERT INTO ttc_payment_audit (account_id, payment_id, event, actor_id, to_status) VALUES (p_account_id, p.id, 'created', p_actor, 'created');
  RETURN jsonb_build_object('result','ok','payment_id',p.id,'status',p.status);
END $$;

-- Attach provider references after the (server-side, test-mode) link is created.
CREATE OR REPLACE FUNCTION public.ttc_payment_attach_link(
  p_account_id UUID, p_payment_id UUID, p_order_id TEXT, p_link_id TEXT, p_link_url TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  UPDATE ttc_payment SET provider_order_id=COALESCE(p_order_id,provider_order_id), link_id=p_link_id, link_url=p_link_url,
         status = CASE WHEN status='created' THEN 'pending' ELSE status END, updated_at=now()
   WHERE id=p_payment_id AND account_id=p_account_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  INSERT INTO ttc_payment_audit (account_id, payment_id, event, detail) VALUES (p_account_id, p_payment_id, 'link_attached', jsonb_build_object('link_id',p_link_id));
  RETURN jsonb_build_object('result','ok');
END $$;

-- Idempotent application of a signature-verified provider event.
-- p_kind: paid | failed | cancelled | refund. Only this function can set 'paid'.
CREATE OR REPLACE FUNCTION public.ttc_payment_apply_event(
  p_provider TEXT, p_event_id TEXT, p_event_type TEXT, p_kind TEXT, p_payment_ref UUID, p_provider_order_id TEXT,
  p_provider_payment_id TEXT, p_amount_minor BIGINT, p_currency TEXT, p_refund_id TEXT, p_refund_minor BIGINT, p_payload JSONB
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE ev ttc_payment_event%ROWTYPE; p ttc_payment%ROWTYPE; v_from TEXT; v_to TEXT; v_new_refunded BIGINT; bk ttc_booking%ROWTYPE; g JSONB;
BEGIN
  INSERT INTO ttc_payment_event (provider, provider_event_id, event_type, payload)
  VALUES (p_provider, p_event_id, p_event_type, COALESCE(p_payload,'{}'::jsonb))
  ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING * INTO ev;
  IF ev.id IS NULL THEN
    SELECT * INTO ev FROM ttc_payment_event WHERE provider=p_provider AND provider_event_id=p_event_id FOR UPDATE;
    IF ev.state IN ('processed','ignored') THEN RETURN jsonb_build_object('result','duplicate_event','state',ev.state); END IF;
  END IF;

  SELECT * INTO p FROM ttc_payment WHERE provider=p_provider AND (
       (p_payment_ref IS NOT NULL AND id=p_payment_ref)
    OR (p_provider_order_id IS NOT NULL AND provider_order_id=p_provider_order_id)
    OR (p_provider_payment_id IS NOT NULL AND provider_payment_id=p_provider_payment_id)) LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE ttc_payment_event SET state='ignored', error='no matching payment', processed_at=now() WHERE id=ev.id;
    RETURN jsonb_build_object('result','unmatched');
  END IF;
  UPDATE ttc_payment_event SET account_id=p.account_id, payment_id=p.id WHERE id=ev.id;

  IF p_kind IN ('paid') AND (p_amount_minor IS DISTINCT FROM p.amount_minor OR upper(COALESCE(p_currency,'')) <> p.currency) THEN
    UPDATE ttc_payment_event SET state='failed', error='amount/currency mismatch', processed_at=now() WHERE id=ev.id;
    PERFORM ttc_action_open(p.account_id,'payment_reconciliation','urgent','payment',p.id,'Payment event amount/currency does not match',
      jsonb_build_object('event_id',p_event_id),'pay:'||p.id||':mismatch',NULL,p.person_id);
    RETURN jsonb_build_object('result','amount_mismatch');
  END IF;
  IF p_provider_payment_id IS NOT NULL AND p.provider_payment_id IS NULL THEN
    BEGIN UPDATE ttc_payment SET provider_payment_id = p_provider_payment_id WHERE id = p.id;
    EXCEPTION WHEN unique_violation THEN
      UPDATE ttc_payment_event SET state='failed', error='duplicate provider transaction', processed_at=now() WHERE id=ev.id;
      PERFORM ttc_action_open(p.account_id,'payment_reconciliation','urgent','payment',p.id,'Provider transaction id already used by another payment',
        jsonb_build_object('event_id',p_event_id),'pay:'||p.id||':dup_txn',NULL,p.person_id);
      RETURN jsonb_build_object('result','duplicate_transaction');
    END;
  END IF;

  v_from := p.status; v_to := p.status;
  IF p_kind = 'paid' AND p.status IN ('created','pending','failed') THEN v_to := 'paid';
  ELSIF p_kind = 'failed' AND p.status IN ('created','pending') THEN v_to := 'failed';
  ELSIF p_kind = 'cancelled' AND p.status IN ('created','pending') THEN v_to := 'cancelled';
  ELSIF p_kind = 'refund' AND p.status IN ('paid','partially_refunded') AND p_refund_id IS NOT NULL AND p_refund_minor > 0 THEN
    INSERT INTO ttc_payment_refund (account_id, payment_id, provider_refund_id, amount_minor)
    VALUES (p.account_id, p.id, p_refund_id, p_refund_minor) ON CONFLICT (payment_id, provider_refund_id) DO NOTHING;
    SELECT COALESCE(sum(amount_minor),0) INTO v_new_refunded FROM ttc_payment_refund WHERE payment_id = p.id;
    IF v_new_refunded > p.amount_minor THEN
      UPDATE ttc_payment_event SET state='failed', error='refunds exceed amount', processed_at=now() WHERE id=ev.id;
      PERFORM ttc_action_open(p.account_id,'payment_reconciliation','urgent','payment',p.id,'Refund total exceeds payment amount',
        '{}'::jsonb,'pay:'||p.id||':overrefund',NULL,p.person_id);
      RETURN jsonb_build_object('result','refund_exceeds_amount');
    END IF;
    UPDATE ttc_payment SET refunded_minor = v_new_refunded WHERE id = p.id;
    v_to := CASE WHEN v_new_refunded = p.amount_minor THEN 'refunded' ELSE 'partially_refunded' END;
  END IF;

  IF v_to <> v_from THEN
    UPDATE ttc_payment SET status=v_to, updated_at=now(), paid_at=CASE WHEN v_to='paid' THEN now() ELSE paid_at END WHERE id=p.id;
    INSERT INTO ttc_payment_audit (account_id, payment_id, event, from_status, to_status, detail)
    VALUES (p.account_id, p.id, 'provider_event', v_from, v_to, jsonb_build_object('event_id',p_event_id,'type',p_event_type));
    IF v_to = 'paid' THEN
      PERFORM ttc_action_close_subject(p.account_id,'payment',p.id,ARRAY['payment_reconciliation'],NULL);
      PERFORM ttc_emit_event(p.account_id,'payment_verified',p.person_id,'payment',p.id,'{}'::jsonb,'payment_verified:'||p.id);
      IF p.booking_id IS NOT NULL THEN
        SELECT * INTO bk FROM ttc_booking WHERE id=p.booking_id AND status='pending';
        IF FOUND THEN PERFORM ttc_booking_transition(p.account_id, p.booking_id, 'confirmed', NULL, 'payment verified'); END IF;
      END IF;
    ELSIF v_to = 'failed' THEN
      PERFORM ttc_action_open(p.account_id,'payment_reconciliation','normal','payment',p.id,'Payment failed',
        jsonb_build_object('event_id',p_event_id),'pay:'||p.id||':failed',NULL,p.person_id);
    END IF;
  END IF;
  UPDATE ttc_payment_event SET state='processed', processed_at=now() WHERE id=ev.id;
  RETURN jsonb_build_object('result','ok','payment_id',p.id,'status',v_to,'changed',v_to<>v_from);
END $$;

-- Reconciliation sweep: pending payments with no provider confirmation after N hours, failed events.
CREATE OR REPLACE FUNCTION public.ttc_payment_reconcile_sweep(p_account_id UUID DEFAULT NULL, p_stale_hours INTEGER DEFAULT 24) RETURNS INTEGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE n INTEGER := 0; p RECORD;
BEGIN
  FOR p IN SELECT id, account_id, person_id FROM ttc_payment
            WHERE status='pending' AND updated_at < now() - make_interval(hours => p_stale_hours)
              AND (p_account_id IS NULL OR account_id = p_account_id) LOOP
    PERFORM ttc_action_open(p.account_id,'payment_reconciliation','normal','payment',p.id,'Pending payment has no provider confirmation',
      '{}'::jsonb,'pay:'||p.id||':stale',NULL,p.person_id);
    n := n + 1;
  END LOOP;
  FOR p IN SELECT e.id, e.account_id, e.payment_id FROM ttc_payment_event e
            WHERE e.state='failed' AND e.payment_id IS NOT NULL AND (p_account_id IS NULL OR e.account_id = p_account_id) LOOP
    PERFORM ttc_action_open(p.account_id,'payment_reconciliation','high','payment',p.payment_id,'Payment webhook event failed to apply',
      jsonb_build_object('event_row',p.id),'pay:'||p.payment_id||':evfail',NULL,NULL);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- ---------- F. unified timeline ----------
CREATE OR REPLACE FUNCTION public.ttc_person_timeline(p_account_id UUID, p_person_id UUID, p_limit INTEGER DEFAULT 50, p_before TIMESTAMPTZ DEFAULT NULL)
RETURNS TABLE (occurred_at TIMESTAMPTZ, category TEXT, event TEXT, subject_id UUID, summary TEXT, actor_id UUID, detail JSONB)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT * FROM (
    SELECT m.created_at, 'whatsapp'::text, m.sender_type, m.conversation_id,
           left(COALESCE(m.content_text, '['||m.content_type||']'), 200), NULL::uuid, jsonb_build_object('status', m.status)
      FROM ttc_contact_person cp JOIN conversations c ON c.contact_id = cp.contact_id AND c.account_id = cp.account_id
      JOIN messages m ON m.conversation_id = c.id
     WHERE cp.account_id = p_account_id AND cp.person_id = p_person_id
    UNION ALL
    SELECT e.created_at, 'trial', e.event, e.trial_id, COALESCE(e.from_status||' → ','')||COALESCE(e.to_status,e.event), e.actor_id, e.detail
      FROM ttc_trial_event e JOIN ttc_trial t ON t.id = e.trial_id WHERE t.account_id = p_account_id AND t.person_id = p_person_id
    UNION ALL
    SELECT e.created_at, 'booking', e.event, e.booking_id, COALESCE(e.from_status||' → ','')||COALESCE(e.to_status,e.event), e.actor_id, e.detail
      FROM ttc_booking_event e JOIN ttc_booking b ON b.id = e.booking_id WHERE b.account_id = p_account_id AND b.person_id = p_person_id
    UNION ALL
    SELECT e.created_at, 'payment', e.event, e.payment_id, COALESCE(e.from_status||' → ','')||COALESCE(e.to_status,e.event), e.actor_id, e.detail
      FROM ttc_payment_audit e JOIN ttc_payment p ON p.id = e.payment_id WHERE p.account_id = p_account_id AND p.person_id = p_person_id
    UNION ALL
    SELECT e.created_at, 'access', e.event, e.grant_id, COALESCE(e.from_status||' → ','')||COALESCE(e.to_status,e.event), e.actor_id, e.detail
      FROM ttc_access_event e JOIN ttc_access_grant g ON g.id = e.grant_id WHERE g.account_id = p_account_id AND g.person_id = p_person_id
    UNION ALL
    SELECT n.created_at, 'note', 'note', n.id, left(n.body, 200), n.author_id, '{}'::jsonb
      FROM ttc_person_note n WHERE n.account_id = p_account_id AND n.person_id = p_person_id
    UNION ALL
    SELECT a.created_at, 'identity', a.event, a.person_id, a.event, a.actor_id, a.detail
      FROM ttc_person_audit a WHERE a.account_id = p_account_id AND a.person_id = p_person_id
    UNION ALL
    SELECT ae.created_at, 'action_queue', ae.event, ae.item_id, i.title, ae.actor_id, ae.detail
      FROM ttc_action_item_event ae JOIN ttc_action_item i ON i.id = ae.item_id WHERE i.account_id = p_account_id AND i.person_id = p_person_id
    UNION ALL
    SELECT COALESCE(o.completed_at, o.created_at), 'automation', o.event_type||':'||o.state, o.subject_id, o.event_type, NULL::uuid, jsonb_build_object('state',o.state,'error',o.last_error)
      FROM ttc_event_outbox o WHERE o.account_id = p_account_id AND o.person_id = p_person_id
  ) t(occurred_at, category, event, subject_id, summary, actor_id, detail)
  WHERE p_before IS NULL OR occurred_at < p_before
  ORDER BY occurred_at DESC LIMIT LEAST(GREATEST(p_limit,1),200);
$$;

-- ---------- A. merge (reviewed, transactional, audited) ----------
CREATE OR REPLACE FUNCTION public.ttc_merge_persons(
  p_account_id UUID, p_keep UUID, p_drop UUID, p_actor UUID, p_review_id UUID, p_note TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE k ttc_person%ROWTYPE; d ttc_person%ROWTYPE; t RECORD; v_moved JSONB;
BEGIN
  IF p_keep = p_drop THEN RETURN jsonb_build_object('result','same_person'); END IF;
  PERFORM 1 FROM ttc_person WHERE id IN (p_keep, p_drop) AND account_id = p_account_id ORDER BY id FOR UPDATE;
  SELECT * INTO k FROM ttc_person WHERE id=p_keep AND account_id=p_account_id;
  SELECT * INTO d FROM ttc_person WHERE id=p_drop AND account_id=p_account_id;
  IF k.id IS NULL OR d.id IS NULL THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF k.status <> 'active' OR d.status <> 'active' THEN RETURN jsonb_build_object('result','already_merged'); END IF;

  -- Trials: if both have one for the same product, keep the earlier as primary, supersede the other (history kept).
  FOR t IN SELECT dt.id AS drop_id, kt.id AS keep_id, dt.requested_at AS d_at, kt.requested_at AS k_at
             FROM ttc_trial dt JOIN ttc_trial kt ON kt.account_id=dt.account_id AND kt.product=dt.product AND kt.person_id=p_keep AND kt.superseded_by IS NULL
            WHERE dt.person_id=p_drop AND dt.superseded_by IS NULL LOOP
    IF t.d_at < t.k_at THEN
      UPDATE ttc_trial SET superseded_by = t.drop_id WHERE id = t.keep_id;  -- frees partial unique slots first
      UPDATE ttc_trial SET superseded_by = NULL WHERE id = t.drop_id;
    ELSE
      UPDATE ttc_trial SET superseded_by = t.keep_id WHERE id = t.drop_id;
    END IF;
  END LOOP;
  UPDATE ttc_trial SET person_id = p_keep WHERE person_id = p_drop;
  -- A live access grant per product/provider must stay unique.
  UPDATE ttc_access_grant SET status='revoked', pending_action=NULL, updated_at=now()
   WHERE person_id=p_drop AND status IN ('pending_grant','active','suspended','pending_revoke')
     AND EXISTS (SELECT 1 FROM ttc_access_grant kg WHERE kg.person_id=p_keep AND kg.product=ttc_access_grant.product
                  AND kg.provider=ttc_access_grant.provider AND kg.status IN ('pending_grant','active','suspended','pending_revoke'));
  UPDATE ttc_access_grant SET person_id = p_keep WHERE person_id = p_drop;
  UPDATE ttc_identifier SET person_id = p_keep WHERE person_id = p_drop;
  UPDATE ttc_contact_person SET person_id = p_keep WHERE person_id = p_drop;   -- conversations hang off contacts: untouched
  UPDATE ttc_booking SET person_id = p_keep WHERE person_id = p_drop;
  UPDATE ttc_payment SET person_id = p_keep WHERE person_id = p_drop;
  UPDATE ttc_person_note SET person_id = p_keep WHERE person_id = p_drop;
  UPDATE ttc_action_item SET person_id = p_keep WHERE person_id = p_drop;
  UPDATE ttc_action_item SET subject_id = p_keep WHERE subject_type='person' AND subject_id = p_drop;
  UPDATE ttc_event_outbox SET person_id = p_keep WHERE person_id = p_drop;
  UPDATE ttc_duplicate_review SET status='resolved', resolved_at=now()
   WHERE account_id=p_account_id AND status='open' AND ((person_id=p_keep AND other_person_id=p_drop) OR (person_id=p_drop AND other_person_id=p_keep));
  FOR t IN SELECT id FROM ttc_duplicate_review WHERE account_id=p_account_id AND status='open' AND (person_id=p_drop OR other_person_id=p_drop) LOOP
    BEGIN
      UPDATE ttc_duplicate_review SET person_id = CASE WHEN person_id=p_drop THEN p_keep ELSE person_id END,
             other_person_id = CASE WHEN other_person_id=p_drop THEN p_keep ELSE other_person_id END WHERE id = t.id;
    EXCEPTION WHEN unique_violation THEN
      UPDATE ttc_duplicate_review SET status='resolved', resolved_at=now() WHERE id = t.id;
    END;
  END LOOP;
  UPDATE ttc_person SET
    tags = (SELECT COALESCE(array_agg(DISTINCT x), '{}') FROM unnest(k.tags || d.tags) x),
    custom_fields = d.custom_fields || k.custom_fields,   -- keep wins on conflict
    display_name = COALESCE(k.display_name, d.display_name), updated_at = now() WHERE id = p_keep;
  UPDATE ttc_person SET status='merged', merged_into_id=p_keep, updated_at=now() WHERE id = p_drop;
  v_moved := jsonb_build_object('keep',p_keep,'drop',p_drop,'drop_snapshot',to_jsonb(d),'note',p_note,'review_id',p_review_id);
  INSERT INTO ttc_person_audit (account_id, person_id, event, actor_id, detail) VALUES
    (p_account_id, p_keep, 'merged_in', p_actor, v_moved), (p_account_id, p_drop, 'merged_into', p_actor, v_moved);
  UPDATE ttc_duplicate_review SET status='resolved', resolved_at=now() WHERE account_id=p_account_id AND status='open' AND id = p_review_id;
  PERFORM ttc_action_close_subject(p_account_id,'person',p_keep,ARRAY['duplicate_review'],p_actor);
  RETURN jsonb_build_object('result','ok','kept',p_keep);
END $$;

CREATE OR REPLACE FUNCTION public.ttc_dismiss_review(p_account_id UUID, p_review_id UUID, p_actor UUID, p_note TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE r ttc_duplicate_review%ROWTYPE;
BEGIN
  UPDATE ttc_duplicate_review SET status='dismissed', resolved_at=now() WHERE id=p_review_id AND account_id=p_account_id AND status='open' RETURNING * INTO r;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF r.person_id IS NOT NULL THEN
    INSERT INTO ttc_person_audit (account_id, person_id, event, actor_id, detail) VALUES (p_account_id, r.person_id, 'review_dismissed', p_actor, jsonb_build_object('review_id',r.id,'note',p_note));
    PERFORM ttc_action_close_subject(p_account_id,'person',r.person_id,ARRAY['duplicate_review'],p_actor);
  END IF;
  RETURN jsonb_build_object('result','ok');
END $$;

-- ---------- RLS ----------
-- Members read operational data; admins read payment/webhook data. NO write policies:
-- every mutation is a service_role function called by an authorised API route.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['ttc_settings','ttc_action_item','ttc_action_item_event','ttc_event_outbox','ttc_notification_config',
    'ttc_person_note','ttc_person_audit','ttc_access_grant','ttc_access_event','ttc_booking_type','ttc_business_hours',
    'ttc_availability_exception','ttc_booking','ttc_booking_event'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (is_account_member(account_id))', t || '_select', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ttc_payment','ttc_payment_event','ttc_payment_refund','ttc_payment_audit'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (account_id IS NOT NULL AND is_account_member(account_id, ''admin''))', t || '_select', t);
  END LOOP;
END $$;

-- Lock every new function to service_role.
DO $$
DECLARE f RECORD;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND (p.proname LIKE 'ttc\_%' ESCAPE '\')
              AND p.proname NOT IN ('ttc_set_optout') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
  END LOOP;
END $$;
