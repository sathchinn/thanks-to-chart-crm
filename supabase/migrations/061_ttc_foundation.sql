-- ============================================================
-- 061_ttc_foundation.sql — TTC CRM 2.0 foundation (DEV PROJECT ONLY)
--
-- 1. Durable inbound inbox (one row per message/status/template change)
-- 2. Outbound intent ledger (idempotent sends, explicit 'uncertain')
-- 3. TTC domain: person, identifiers, trials, duplicate review, opt-out
-- 4. flow_nodes.node_type gains 'ttc_action'
--
-- Additive. Reverse with 061_ttc_foundation.down.sql (see docs).
-- TTC production schema was NOT supplied: ttc_* tables are PROPOSED and
-- reproduce only the request_trial() result contract observed in the
-- TTC webhook source (reserved / in_progress / already_used /
-- username_linked_elsewhere / invalid_username).
-- ============================================================

-- ---------- 1. inbound inbox ----------
CREATE TABLE IF NOT EXISTS wa_inbound_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('message','status','template','other')),
  waba_id TEXT,
  phone_number_id TEXT,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  claim_token UUID,
  claimed_until TIMESTAMPTZ,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  dead_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_wa_inbound_claim ON wa_inbound_events (status, next_attempt_at, created_at)
  WHERE status IN ('pending','running');
ALTER TABLE wa_inbound_events ENABLE ROW LEVEL SECURITY;  -- no policies: service role only

CREATE OR REPLACE FUNCTION public.claim_inbound_events(
  p_limit INTEGER, p_lease_seconds INTEGER, p_max_attempts INTEGER
) RETURNS TABLE (id UUID, event_key TEXT, kind TEXT, payload JSONB, attempts INTEGER, claim_token UUID)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  -- Expired leases that already used all attempts become dead letters.
  UPDATE wa_inbound_events e
     SET status = 'dead', dead_at = now(),
         last_error = COALESCE(e.last_error, 'lease expired after max attempts')
   WHERE e.status = 'running' AND e.claimed_until < now() AND e.attempts >= p_max_attempts;

  RETURN QUERY
  WITH picked AS (
    SELECT w.id FROM wa_inbound_events w
     WHERE (w.status = 'pending' AND w.next_attempt_at <= now())
        OR (w.status = 'running' AND w.claimed_until < now() AND w.attempts < p_max_attempts)
     ORDER BY w.created_at
     LIMIT LEAST(GREATEST(p_limit, 1), 100)
     FOR UPDATE SKIP LOCKED
  )
  UPDATE wa_inbound_events e
     SET status = 'running', attempts = e.attempts + 1,
         claim_token = gen_random_uuid(),
         claimed_until = now() + make_interval(secs => p_lease_seconds)
    FROM picked
   WHERE e.id = picked.id
  RETURNING e.id, e.event_key, e.kind, e.payload, e.attempts, e.claim_token;
END $$;
REVOKE ALL ON FUNCTION public.claim_inbound_events(INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_inbound_events(INTEGER, INTEGER, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.inbound_queue_stats()
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'pending', count(*) FILTER (WHERE status = 'pending'),
    'running', count(*) FILTER (WHERE status = 'running'),
    'dead',    count(*) FILTER (WHERE status = 'dead'),
    'oldest_pending_seconds',
      COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at) FILTER (WHERE status = 'pending')))::int, 0))
  FROM wa_inbound_events;
$$;
REVOKE ALL ON FUNCTION public.inbound_queue_stats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inbound_queue_stats() TO service_role;

-- ---------- 2. outbound ledger ----------
CREATE TABLE IF NOT EXISTS wa_outbound_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL UNIQUE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id UUID,
  contact_id UUID,
  kind TEXT NOT NULL CHECK (kind IN ('session','template')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','rejected','uncertain')),
  attempts INTEGER NOT NULL DEFAULT 0,
  provider_message_id TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sending_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_wa_outbound_account_state ON wa_outbound_intents (account_id, state, created_at);

CREATE OR REPLACE FUNCTION public.wa_outbound_bump_attempts() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.state = 'sending' AND OLD.state IS DISTINCT FROM 'sending' THEN
    NEW.attempts := OLD.attempts + 1;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_wa_outbound_attempts ON wa_outbound_intents;
CREATE TRIGGER trg_wa_outbound_attempts BEFORE UPDATE ON wa_outbound_intents
  FOR EACH ROW EXECUTE FUNCTION public.wa_outbound_bump_attempts();

ALTER TABLE wa_outbound_intents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wa_outbound_select ON wa_outbound_intents;
CREATE POLICY wa_outbound_select ON wa_outbound_intents FOR SELECT USING (is_account_member(account_id));

-- Crash while 'sending' => outcome unknown. NEVER auto-resend.
CREATE OR REPLACE FUNCTION public.expire_stale_sending_intents(p_older_than_seconds INTEGER)
RETURNS INTEGER LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE n INTEGER;
BEGIN
  UPDATE wa_outbound_intents
     SET state = 'uncertain', last_error = 'process stopped while sending; outcome unknown'
   WHERE state = 'sending' AND sending_at < now() - make_interval(secs => p_older_than_seconds);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.expire_stale_sending_intents(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_sending_intents(INTEGER) TO service_role;

-- ---------- 3. TTC domain ----------
CREATE TABLE IF NOT EXISTS ttc_person (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ttc_person_account ON ttc_person(account_id);

CREATE TABLE IF NOT EXISTS ttc_identifier (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES ttc_person(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('whatsapp','tradingview','email')),
  value_norm TEXT NOT NULL CHECK (length(value_norm) > 0),
  source TEXT NOT NULL DEFAULT 'unknown',
  valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_to TIMESTAMPTZ
);
-- One LIVE owner per identifier per account. This (not person_id alone) is
-- what stops two people claiming the same TradingView username.
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_identifier_live
  ON ttc_identifier (account_id, kind, value_norm) WHERE valid_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_ttc_identifier_person ON ttc_identifier(person_id);

CREATE TABLE IF NOT EXISTS ttc_contact_person (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES ttc_person(id) ON DELETE CASCADE,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_ttc_contact_person_person ON ttc_contact_person(person_id);

CREATE TABLE IF NOT EXISTS ttc_trial (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  person_id UUID NOT NULL REFERENCES ttc_person(id) ON DELETE CASCADE,
  username_norm TEXT NOT NULL,
  -- PROPOSED status set (TTC production statuses unverified)
  access_status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (access_status IN ('reserved','pending','granted','expired','revoked')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  granted_at TIMESTAMPTZ,
  end_date DATE,
  UNIQUE (account_id, person_id),          -- one trial per person
  UNIQUE (account_id, username_norm)       -- one trial per username, across people
);

CREATE TABLE IF NOT EXISTS ttc_trial_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  trial_id UUID NOT NULL REFERENCES ttc_trial(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_trial_event_idem
  ON ttc_trial_event (account_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS ttc_duplicate_review (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  person_id UUID REFERENCES ttc_person(id) ON DELETE SET NULL,
  other_person_id UUID REFERENCES ttc_person(id) ON DELETE SET NULL,
  username_norm TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ttc_review_open
  ON ttc_duplicate_review (account_id, reason, COALESCE(person_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(other_person_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(username_norm, ''))
  WHERE status = 'open';

CREATE TABLE IF NOT EXISTS ttc_action_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  action TEXT NOT NULL,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS ttc_optout (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  opted_out BOOLEAN NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, contact_id)
);
CREATE TABLE IF NOT EXISTS ttc_optout_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL,
  opted_out BOOLEAN NOT NULL,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- RLS: members read; ALL writes via service-role functions (no write policies).
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['ttc_person','ttc_identifier','ttc_contact_person','ttc_trial',
    'ttc_trial_event','ttc_duplicate_review','ttc_action_log','ttc_optout','ttc_optout_audit'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (is_account_member(account_id))', t || '_select', t);
  END LOOP;
END $$;

-- ---------- opt-out function ----------
CREATE OR REPLACE FUNCTION public.ttc_set_optout(
  p_account_id UUID, p_contact_id UUID, p_opted_out BOOLEAN, p_source TEXT
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE prev BOOLEAN;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM contacts WHERE id = p_contact_id AND account_id = p_account_id) THEN
    RAISE EXCEPTION 'contact not in account';
  END IF;
  SELECT opted_out INTO prev FROM ttc_optout
   WHERE account_id = p_account_id AND contact_id = p_contact_id FOR UPDATE;
  IF FOUND AND prev = p_opted_out THEN RETURN FALSE; END IF;
  INSERT INTO ttc_optout (account_id, contact_id, opted_out) VALUES (p_account_id, p_contact_id, p_opted_out)
  ON CONFLICT (account_id, contact_id) DO UPDATE SET opted_out = EXCLUDED.opted_out, updated_at = now();
  INSERT INTO ttc_optout_audit (account_id, contact_id, opted_out, source)
  VALUES (p_account_id, p_contact_id, p_opted_out, p_source);
  RETURN TRUE;
END $$;
REVOKE ALL ON FUNCTION public.ttc_set_optout(UUID, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ttc_set_optout(UUID, UUID, BOOLEAN, TEXT) TO service_role;

-- ---------- trial request (transactional, idempotent, race-safe) ----------
CREATE OR REPLACE FUNCTION public.ttc_request_trial(
  p_account_id UUID, p_contact_id UUID, p_whatsapp TEXT, p_username TEXT, p_idempotency_key TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_user TEXT := lower(regexp_replace(btrim(COALESCE(p_username,'')), '^@', ''));
  v_wa TEXT := regexp_replace(COALESCE(p_whatsapp,''), '\D', '', 'g');
  v_wa_person UUID; v_tv_person UUID; v_person UUID;
  v_trial ttc_trial%ROWTYPE; v_res JSONB; v_prev JSONB;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM contacts WHERE id = p_contact_id AND account_id = p_account_id) THEN
    RAISE EXCEPTION 'contact not in account';
  END IF;
  IF v_user !~ '^[a-z0-9_-]{2,30}$' THEN RETURN jsonb_build_object('result','invalid_username'); END IF;
  IF length(v_wa) < 8 THEN RAISE EXCEPTION 'invalid whatsapp number'; END IF;

  -- Serialise on BOTH identifiers (sorted order => no deadlock).
  PERFORM pg_advisory_xact_lock(hashtextextended(least('tv:'||p_account_id||v_user, 'wa:'||p_account_id||v_wa), 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(greatest('tv:'||p_account_id||v_user, 'wa:'||p_account_id||v_wa), 0));

  SELECT result INTO v_prev FROM ttc_action_log
   WHERE account_id = p_account_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN RETURN v_prev || jsonb_build_object('replayed', true); END IF;

  SELECT person_id INTO v_wa_person FROM ttc_identifier
   WHERE account_id = p_account_id AND kind = 'whatsapp' AND value_norm = v_wa AND valid_to IS NULL;
  SELECT person_id INTO v_tv_person FROM ttc_identifier
   WHERE account_id = p_account_id AND kind = 'tradingview' AND value_norm = v_user AND valid_to IS NULL;

  IF v_tv_person IS NOT NULL AND v_wa_person IS NOT NULL AND v_tv_person <> v_wa_person THEN
    INSERT INTO ttc_duplicate_review (account_id, reason, contact_id, person_id, other_person_id, username_norm)
    VALUES (p_account_id, 'identifiers_belong_to_different_people', p_contact_id, v_wa_person, v_tv_person, v_user)
    ON CONFLICT DO NOTHING;
    v_res := jsonb_build_object('result','username_linked_elsewhere','review',true);
  ELSIF v_tv_person IS NOT NULL AND v_wa_person IS NULL THEN
    -- Same username, different phone: never merge silently; send to review.
    INSERT INTO ttc_duplicate_review (account_id, reason, contact_id, person_id, username_norm)
    VALUES (p_account_id, 'username_used_from_new_number', p_contact_id, v_tv_person, v_user)
    ON CONFLICT DO NOTHING;
    v_res := jsonb_build_object('result','username_linked_elsewhere','review',true);
  ELSE
    v_person := v_wa_person;
    IF v_person IS NULL THEN
      INSERT INTO ttc_person (account_id) VALUES (p_account_id) RETURNING id INTO v_person;
      INSERT INTO ttc_identifier (account_id, person_id, kind, value_norm, source)
      VALUES (p_account_id, v_person, 'whatsapp', v_wa, 'trial_request');
    END IF;
    INSERT INTO ttc_contact_person (account_id, contact_id, person_id)
    VALUES (p_account_id, p_contact_id, v_person) ON CONFLICT DO NOTHING;

    SELECT * INTO v_trial FROM ttc_trial WHERE account_id = p_account_id AND person_id = v_person;
    IF FOUND THEN
      IF v_trial.access_status IN ('reserved','pending','granted') THEN
        v_res := jsonb_build_object('result','in_progress','access_status',v_trial.access_status,'end_date',v_trial.end_date);
      ELSE
        v_res := jsonb_build_object('result','already_used');
      END IF;
    ELSE
      INSERT INTO ttc_identifier (account_id, person_id, kind, value_norm, source)
      VALUES (p_account_id, v_person, 'tradingview', v_user, 'trial_request');
      INSERT INTO ttc_trial (account_id, person_id, username_norm)
      VALUES (p_account_id, v_person, v_user) RETURNING * INTO v_trial;
      INSERT INTO ttc_trial_event (account_id, trial_id, event, detail, idempotency_key)
      VALUES (p_account_id, v_trial.id, 'requested', jsonb_build_object('contact_id', p_contact_id), p_idempotency_key);
      v_res := jsonb_build_object('result','reserved','trial_id',v_trial.id);
    END IF;
  END IF;

  INSERT INTO ttc_action_log (account_id, idempotency_key, action, result)
  VALUES (p_account_id, p_idempotency_key, 'request_trial', v_res);
  RETURN v_res;
END $$;
REVOKE ALL ON FUNCTION public.ttc_request_trial(UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ttc_request_trial(UUID, UUID, TEXT, TEXT, TEXT) TO service_role;

-- ---------- 4. flow node type ----------
ALTER TABLE flow_nodes DROP CONSTRAINT IF EXISTS flow_nodes_node_type_check;
ALTER TABLE flow_nodes ADD CONSTRAINT flow_nodes_node_type_check
  CHECK (node_type IN ('start','send_buttons','send_list','send_message','send_media',
    'collect_input','condition','set_tag','handoff','http_fetch','ttc_action','end'));
