-- 068_ttc_wordpress_booking_sync.sql
-- Forward-only, additive. DEV first. Requires 061 + 062 (+ 063..067) to be applied.
-- Purpose: mirror WordPress bookings into ttc_booking (WordPress stays authoritative),
-- track WhatsApp booking journey sessions and post-training trial interest.
-- No drops, no deletes, no RLS weakening.

-- ---------- ttc_booking: WordPress / payment / journey columns ----------
ALTER TABLE ttc_booking
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_email TEXT,
  ADD COLUMN IF NOT EXISTS customer_phone TEXT,
  ADD COLUMN IF NOT EXISTS program_id TEXT,
  ADD COLUMN IF NOT EXISTS program_title TEXT,
  ADD COLUMN IF NOT EXISTS training_format TEXT,
  ADD COLUMN IF NOT EXISTS amount_minor BIGINT CHECK (amount_minor IS NULL OR amount_minor >= 0),
  ADD COLUMN IF NOT EXISTS mrp_minor BIGINT CHECK (mrp_minor IS NULL OR mrp_minor >= 0),
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('free','unpaid','pending','paid','failed','refunded','venue')),
  ADD COLUMN IF NOT EXISTS payment_mode TEXT,
  ADD COLUMN IF NOT EXISTS payment_ref TEXT,
  ADD COLUMN IF NOT EXISTS wp_status TEXT,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS journey TEXT NOT NULL DEFAULT 'admin'
    CHECK (journey IN ('admin','website','whatsapp_flow','whatsapp_buttons','api')),
  ADD COLUMN IF NOT EXISTS contact_resolution TEXT NOT NULL DEFAULT 'not_applicable'
    CHECK (contact_resolution IN ('linked','created','needs_review','not_applicable')),
  ADD COLUMN IF NOT EXISTS contact_review_reason TEXT,
  ADD COLUMN IF NOT EXISTS sync_version BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wp_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS wp_created_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trial_interest TEXT CHECK (trial_interest IS NULL OR trial_interest IN ('interested','not_interested')),
  ADD COLUMN IF NOT EXISTS trial_interest_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ttc_booking_payment ON ttc_booking (account_id, payment_status);
CREATE INDEX IF NOT EXISTS idx_ttc_booking_review ON ttc_booking (account_id) WHERE contact_resolution = 'needs_review';
CREATE INDEX IF NOT EXISTS idx_ttc_booking_created ON ttc_booking (account_id, created_at DESC);

-- ---------- sync event ledger (idempotency + diagnostics) ----------
CREATE TABLE IF NOT EXISTS ttc_wp_sync_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  wp_booking_id TEXT NOT NULL,
  event TEXT NOT NULL,
  version BIGINT NOT NULL DEFAULT 0,
  booking_id UUID,
  result JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_ttc_wp_sync_event_wp ON ttc_wp_sync_event (account_id, wp_booking_id, created_at DESC);

-- Journey tags may arrive before or after the WordPress sync event; both orders converge.
CREATE TABLE IF NOT EXISTS ttc_wp_booking_journey (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  wp_booking_id TEXT NOT NULL,
  journey TEXT NOT NULL CHECK (journey IN ('website','whatsapp_flow','whatsapp_buttons')),
  training_format TEXT,
  flow_token TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, wp_booking_id)
);

-- ---------- WhatsApp booking journey sessions (Flow + buttons fallback) ----------
CREATE TABLE IF NOT EXISTS ttc_wa_booking_session (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('flow','buttons')),
  session_key TEXT NOT NULL,                      -- flow_token, or 'btn:<contact_id>'
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  step TEXT NOT NULL DEFAULT 'start',
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','abandoned','expired')),
  wp_booking_id TEXT,
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '24 hours',
  UNIQUE (account_id, session_key)
);

-- ---------- RLS: members read, only service_role writes ----------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['ttc_wp_sync_event','ttc_wp_booking_journey','ttc_wa_booking_session'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (is_account_member(account_id, ''admin''))', t || '_select', t);
  END LOOP;
END $$;

-- ---------- journey tag ----------
CREATE OR REPLACE FUNCTION public.ttc_wp_tag_journey(
  p_account_id UUID, p_wp_booking_id TEXT, p_journey TEXT, p_format TEXT, p_flow_token TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF p_journey NOT IN ('website','whatsapp_flow','whatsapp_buttons') THEN
    RETURN jsonb_build_object('result','invalid_journey');
  END IF;
  INSERT INTO ttc_wp_booking_journey (account_id, wp_booking_id, journey, training_format, flow_token)
  VALUES (p_account_id, p_wp_booking_id, p_journey, p_format, p_flow_token)
  ON CONFLICT (account_id, wp_booking_id) DO UPDATE
    SET journey = EXCLUDED.journey, training_format = COALESCE(EXCLUDED.training_format, ttc_wp_booking_journey.training_format),
        flow_token = COALESCE(EXCLUDED.flow_token, ttc_wp_booking_journey.flow_token);
  UPDATE ttc_booking SET journey = p_journey, training_format = COALESCE(p_format, training_format), updated_at = now()
   WHERE account_id = p_account_id AND source = 'wordpress' AND external_ref = p_wp_booking_id;
  RETURN jsonb_build_object('result','ok');
END $$;

-- ---------- main sync RPC ----------
-- p keys: wp_booking_id*, version, event, program_id*, program_title*, training_format, duration_minutes*,
--   starts_at* (ISO), timezone, customer_name, customer_email, phone_digits (normalized, may be null),
--   phone_raw, notes, amount_minor, mrp_minor, currency, status*, payment_status*, payment_mode, payment_ref,
--   wp_status, created_at, expires_at, journey, join_info
CREATE OR REPLACE FUNCTION public.ttc_wp_sync_booking(
  p_account_id UUID, p JSONB, p_idempotency_key TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
  v_wp TEXT := p->>'wp_booking_id';
  v_ver BIGINT := COALESCE((p->>'version')::bigint, 0);
  v_event TEXT := COALESCE(p->>'event', 'updated');
  v_type_key TEXT; v_type ttc_booking_type%ROWTYPE;
  v_start TIMESTAMPTZ; v_end TIMESTAMPTZ; v_dur INT;
  v_old ttc_booking%ROWTYPE; v_b ttc_booking%ROWTYPE; v_found BOOLEAN;
  v_prev JSONB;
  v_status TEXT := p->>'status'; v_pay TEXT := p->>'payment_status';
  v_digits TEXT := NULLIF(p->>'phone_digits','');
  v_email TEXT := NULLIF(lower(btrim(COALESCE(p->>'customer_email',''))),'');
  v_contact UUID; v_res TEXT := 'not_applicable'; v_reason TEXT; v_n INT; v_person UUID;
  v_owner UUID; v_tz TEXT; v_journey TEXT; v_format TEXT; v_jr ttc_wp_booking_journey%ROWTYPE;
  v_when TEXT; v_price TEXT; v_ref TEXT; v_payload JSONB; v_first_confirm BOOLEAN := FALSE;
  v_out JSONB; v_cur_pay TEXT;
BEGIN
  IF v_wp IS NULL OR v_wp !~ '^[A-Za-z0-9_-]{1,64}$' THEN RETURN jsonb_build_object('result','invalid_request','field','wp_booking_id'); END IF;
  IF v_status NOT IN ('pending','confirmed','cancelled') THEN RETURN jsonb_build_object('result','invalid_request','field','status'); END IF;
  IF v_pay NOT IN ('free','unpaid','pending','paid','failed','refunded','venue') THEN RETURN jsonb_build_object('result','invalid_request','field','payment_status'); END IF;
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) > 200 THEN RETURN jsonb_build_object('result','invalid_request','field','idempotency_key'); END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('wp:' || p_account_id || ':' || v_wp, 0));

  SELECT result INTO v_prev FROM ttc_wp_sync_event WHERE account_id = p_account_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN RETURN v_prev || jsonb_build_object('replayed', true); END IF;

  v_start := (p->>'starts_at')::timestamptz;
  v_dur := LEAST(480, GREATEST(5, COALESCE((p->>'duration_minutes')::int, 60)));
  v_end := v_start + make_interval(mins => v_dur);
  v_tz := (ttc_settings_get(p_account_id)).timezone;

  -- booking type per WordPress program (inactive: never offered by the CRM's own booking UI)
  v_type_key := 'wp-' || left(regexp_replace(lower(COALESCE(p->>'program_id','0')), '[^a-z0-9_-]', '', 'g'), 26);
  INSERT INTO ttc_booking_type (account_id, key, name, duration_minutes, active, requires_payment)
  VALUES (p_account_id, v_type_key, left(COALESCE(p->>'program_title','WordPress program'), 80), v_dur, FALSE, FALSE)
  ON CONFLICT (account_id, key) DO UPDATE SET name = EXCLUDED.name, duration_minutes = EXCLUDED.duration_minutes
  RETURNING * INTO v_type;

  SELECT * INTO v_old FROM ttc_booking WHERE account_id = p_account_id AND source = 'wordpress' AND external_ref = v_wp FOR UPDATE;
  v_found := FOUND;

  IF v_found AND v_ver < v_old.sync_version THEN
    v_out := jsonb_build_object('result','ok','stale',true,'booking_id',v_old.id,'status',v_old.status);
    INSERT INTO ttc_wp_sync_event (account_id, idempotency_key, wp_booking_id, event, version, booking_id, result)
    VALUES (p_account_id, p_idempotency_key, v_wp, v_event, v_ver, v_old.id, v_out) ON CONFLICT DO NOTHING;
    RETURN v_out;
  END IF;

  -- ---- contact resolution (never overwrites an existing link; never guesses) ----
  IF v_found AND v_old.contact_id IS NOT NULL THEN
    v_contact := v_old.contact_id; v_res := v_old.contact_resolution;
  ELSIF v_digits IS NULL OR length(v_digits) NOT BETWEEN 8 AND 15 THEN
    v_res := 'needs_review'; v_reason := 'invalid_phone';
  ELSE
    SELECT count(*) INTO v_n FROM contacts WHERE account_id = p_account_id AND phone_normalized = v_digits;
    IF v_n = 1 THEN
      SELECT id INTO v_contact FROM contacts WHERE account_id = p_account_id AND phone_normalized = v_digits;
      v_res := 'linked';
    ELSIF v_n > 1 THEN
      v_res := 'needs_review'; v_reason := 'ambiguous_phone';
    ELSIF v_email IS NOT NULL AND EXISTS (SELECT 1 FROM contacts WHERE account_id = p_account_id AND lower(email) = v_email) THEN
      v_res := 'needs_review'; v_reason := 'email_belongs_to_other_phone';
    ELSE
      SELECT owner_user_id INTO v_owner FROM accounts WHERE id = p_account_id;
      BEGIN
        INSERT INTO contacts (user_id, account_id, phone, name, email)
        VALUES (v_owner, p_account_id, '+' || v_digits, NULLIF(left(btrim(COALESCE(p->>'customer_name','')), 120), ''), v_email)
        RETURNING id INTO v_contact;
        v_res := 'created';
      EXCEPTION WHEN unique_violation THEN
        SELECT id INTO v_contact FROM contacts WHERE account_id = p_account_id AND phone_normalized = v_digits LIMIT 1;
        v_res := CASE WHEN v_contact IS NULL THEN 'needs_review' ELSE 'linked' END;
        IF v_contact IS NULL THEN v_reason := 'contact_conflict'; END IF;
      END;
    END IF;
  END IF;

  IF v_contact IS NOT NULL THEN
    SELECT person_id INTO v_person FROM ttc_contact_person WHERE account_id = p_account_id AND contact_id = v_contact;
    IF v_person IS NULL THEN
      BEGIN
        PERFORM ttc_resolve_person(p_account_id, v_contact, '+' || v_digits, NULL, NULL, 'wordpress_booking', NULL);
        SELECT person_id INTO v_person FROM ttc_contact_person WHERE account_id = p_account_id AND contact_id = v_contact;
      EXCEPTION WHEN OTHERS THEN v_person := NULL;  -- booking is kept; person link can be made later
      END;
    END IF;
  END IF;

  -- ---- journey tag (WhatsApp Flow / buttons) ----
  SELECT * INTO v_jr FROM ttc_wp_booking_journey WHERE account_id = p_account_id AND wp_booking_id = v_wp;
  v_journey := COALESCE(v_jr.journey, CASE WHEN p->>'journey' IN ('website','whatsapp_flow','whatsapp_buttons') THEN p->>'journey' END, 'website');
  v_format := COALESCE(v_jr.training_format, NULLIF(p->>'training_format',''));

  v_cur_pay := CASE WHEN v_found THEN v_old.payment_status ELSE NULL END;
  -- never downgrade a verified payment except to refunded
  IF v_cur_pay = 'paid' AND v_pay IN ('pending','unpaid','failed') THEN v_pay := 'paid'; END IF;
  -- staff outcomes are never overwritten by WordPress
  IF v_found AND v_old.status IN ('completed','no_show') THEN v_status := v_old.status; END IF;

  IF NOT v_found THEN
    INSERT INTO ttc_booking (account_id, person_id, contact_id, type_id, resource, starts_at, ends_at, blocked_until, customer_timezone,
      status, source, external_ref, payment_required, notes, customer_name, customer_email, customer_phone, program_id, program_title,
      training_format, amount_minor, mrp_minor, currency, payment_status, payment_mode, payment_ref, wp_status, expires_at, journey,
      contact_resolution, contact_review_reason, sync_version, wp_synced_at, wp_created_at, cancelled_at)
    VALUES (p_account_id, v_person, v_contact, v_type.id, 'wp:' || v_wp, v_start, v_end, v_end, NULL,
      v_status, 'wordpress', v_wp, FALSE, left(p->>'notes', 1000), left(p->>'customer_name', 120), left(v_email, 200), left(p->>'phone_raw', 40),
      left(p->>'program_id', 40), left(p->>'program_title', 160), v_format, (p->>'amount_minor')::bigint, (p->>'mrp_minor')::bigint,
      COALESCE(NULLIF(upper(p->>'currency'),''), 'INR'), v_pay, left(p->>'payment_mode', 40), left(p->>'payment_ref', 120), left(p->>'wp_status', 40),
      NULLIF(p->>'expires_at','')::timestamptz, v_journey, v_res, v_reason, v_ver, now(), NULLIF(p->>'created_at','')::timestamptz,
      CASE WHEN v_status = 'cancelled' THEN now() END)
    RETURNING * INTO v_b;
    INSERT INTO ttc_booking_event (account_id, booking_id, event, to_status, detail)
    VALUES (p_account_id, v_b.id, 'wp_created', v_b.status, jsonb_build_object('wp_booking_id', v_wp, 'journey', v_journey, 'payment_status', v_pay, 'contact_resolution', v_res));
  ELSE
    UPDATE ttc_booking SET
      person_id = COALESCE(person_id, v_person), contact_id = COALESCE(contact_id, v_contact),
      type_id = v_type.id, starts_at = v_start, ends_at = v_end, blocked_until = v_end,
      status = v_status, notes = COALESCE(left(p->>'notes', 1000), notes),
      customer_name = COALESCE(left(p->>'customer_name', 120), customer_name), customer_email = COALESCE(left(v_email, 200), customer_email),
      customer_phone = COALESCE(left(p->>'phone_raw', 40), customer_phone), program_id = COALESCE(left(p->>'program_id', 40), program_id),
      program_title = COALESCE(left(p->>'program_title', 160), program_title), training_format = COALESCE(v_format, training_format),
      amount_minor = COALESCE((p->>'amount_minor')::bigint, amount_minor), mrp_minor = COALESCE((p->>'mrp_minor')::bigint, mrp_minor),
      payment_status = v_pay, payment_mode = COALESCE(left(p->>'payment_mode', 40), payment_mode),
      payment_ref = COALESCE(left(p->>'payment_ref', 120), payment_ref), wp_status = COALESCE(left(p->>'wp_status', 40), wp_status),
      expires_at = COALESCE(NULLIF(p->>'expires_at','')::timestamptz, expires_at), journey = v_journey,
      contact_resolution = CASE WHEN contact_id IS NOT NULL THEN contact_resolution ELSE v_res END,
      contact_review_reason = CASE WHEN contact_id IS NOT NULL OR v_contact IS NOT NULL THEN NULL ELSE v_reason END,
      sync_version = GREATEST(sync_version, v_ver), wp_synced_at = now(), updated_at = now(),
      cancelled_at = CASE WHEN v_status = 'cancelled' THEN COALESCE(cancelled_at, now()) ELSE cancelled_at END
    WHERE id = v_old.id RETURNING * INTO v_b;
    IF v_old.status IS DISTINCT FROM v_b.status OR v_old.payment_status IS DISTINCT FROM v_b.payment_status OR v_old.starts_at IS DISTINCT FROM v_b.starts_at THEN
      INSERT INTO ttc_booking_event (account_id, booking_id, event, from_status, to_status, detail)
      VALUES (p_account_id, v_b.id,
        CASE WHEN v_old.payment_status IS DISTINCT FROM v_b.payment_status AND v_b.payment_status = 'paid' THEN 'wp_payment_verified'
             WHEN v_old.starts_at IS DISTINCT FROM v_b.starts_at THEN 'wp_rescheduled' ELSE 'wp_updated' END,
        v_old.status, v_b.status, jsonb_build_object('payment_from', v_old.payment_status, 'payment_to', v_b.payment_status, 'payment_ref', v_b.payment_ref));
    END IF;
  END IF;

  -- ---- staff task when the contact could not be matched safely ----
  IF v_b.contact_id IS NULL THEN
    PERFORM ttc_action_open(p_account_id, 'follow_up', 'normal', 'booking', v_b.id, 'Link a contact to a WordPress booking',
      jsonb_build_object('reason', v_reason, 'wp_booking_id', v_wp), 'wpb_contact:' || v_wp, NULL, v_b.person_id);
  END IF;

  -- ---- notifications (outbox rows are unique per key => retries never duplicate) ----
  IF v_b.contact_id IS NOT NULL THEN
    v_when := to_char(v_b.starts_at AT TIME ZONE v_tz, 'DD Mon YYYY, HH12:MI AM');
    v_price := CASE WHEN v_b.payment_status = 'free' OR COALESCE(v_b.amount_minor, 0) = 0 THEN 'FREE'
                    ELSE v_b.currency || ' ' || trim(to_char(v_b.amount_minor / 100.0, 'FM999G999G990D00')) END;
    v_ref := 'TTC-' || v_wp;
    v_payload := jsonb_build_object('name', COALESCE(v_b.customer_name, ''), 'program', COALESCE(v_b.program_title, ''), 'when', v_when,
      'reference', v_ref, 'format', COALESCE(v_b.training_format, ''), 'price', v_price, 'join_info', COALESCE(p->>'join_info', ''));
    IF v_b.status = 'confirmed' THEN
      INSERT INTO ttc_event_outbox (account_id, event_type, person_id, contact_id, subject_type, subject_id, payload, idempotency_key)
      VALUES (p_account_id, 'booking_confirmed', v_b.person_id, v_b.contact_id, 'booking', v_b.id, v_payload, 'wpb_confirmed:' || v_wp)
      ON CONFLICT (account_id, idempotency_key) DO NOTHING;
      IF v_b.starts_at - interval '2 hours' > now() THEN
        INSERT INTO ttc_event_outbox (account_id, event_type, person_id, contact_id, subject_type, subject_id, payload, idempotency_key, next_attempt_at)
        VALUES (p_account_id, 'booking_reminder', v_b.person_id, v_b.contact_id, 'booking', v_b.id, v_payload, 'wpb_reminder:' || v_wp, v_b.starts_at - interval '2 hours')
        ON CONFLICT (account_id, idempotency_key) DO NOTHING;
      END IF;
      IF v_b.payment_status = 'free' THEN
        INSERT INTO ttc_event_outbox (account_id, event_type, person_id, contact_id, subject_type, subject_id, payload, idempotency_key, next_attempt_at)
        VALUES (p_account_id, 'training_followup', v_b.person_id, v_b.contact_id, 'booking', v_b.id,
          v_payload || jsonb_build_object('booking_id', v_b.id), 'wpb_followup:' || v_wp, v_b.ends_at + interval '2 hours')
        ON CONFLICT (account_id, idempotency_key) DO NOTHING;
      END IF;
      -- keep still-pending reminder/follow-up aligned with a reschedule
      IF v_found AND v_old.starts_at IS DISTINCT FROM v_b.starts_at THEN
        UPDATE ttc_event_outbox SET next_attempt_at = v_b.starts_at - interval '2 hours'
         WHERE account_id = p_account_id AND idempotency_key = 'wpb_reminder:' || v_wp AND state = 'pending';
        UPDATE ttc_event_outbox SET next_attempt_at = v_b.ends_at + interval '2 hours'
         WHERE account_id = p_account_id AND idempotency_key = 'wpb_followup:' || v_wp AND state = 'pending';
      END IF;
    ELSIF v_b.status = 'cancelled' AND v_found AND v_old.status IS DISTINCT FROM 'cancelled' AND COALESCE(p->>'wp_status','') NOT IN ('expired','trashed') THEN
      INSERT INTO ttc_event_outbox (account_id, event_type, person_id, contact_id, subject_type, subject_id, payload, idempotency_key)
      VALUES (p_account_id, 'booking_cancelled', v_b.person_id, v_b.contact_id, 'booking', v_b.id, v_payload, 'wpb_cancelled:' || v_wp)
      ON CONFLICT (account_id, idempotency_key) DO NOTHING;
    END IF;
  END IF;
  IF v_b.status = 'cancelled' THEN
    UPDATE ttc_event_outbox SET state = 'skipped', last_error = 'booking cancelled', completed_at = now()
     WHERE account_id = p_account_id AND state = 'pending' AND idempotency_key IN ('wpb_reminder:' || v_wp, 'wpb_followup:' || v_wp);
  END IF;

  v_out := jsonb_build_object('result','ok','booking_id',v_b.id,'status',v_b.status,'payment_status',v_b.payment_status,
    'contact_id',v_b.contact_id,'contact_resolution',v_b.contact_resolution,'created',NOT v_found);
  INSERT INTO ttc_wp_sync_event (account_id, idempotency_key, wp_booking_id, event, version, booking_id, result)
  VALUES (p_account_id, p_idempotency_key, v_wp, v_event, v_ver, v_b.id, v_out);
  RETURN v_out;
EXCEPTION WHEN exclusion_violation THEN
  RETURN jsonb_build_object('result','slot_conflict');
END $$;

-- ---------- manual contact link (staff resolution) ----------
CREATE OR REPLACE FUNCTION public.ttc_booking_link_contact(
  p_account_id UUID, p_booking_id UUID, p_contact_id UUID, p_actor UUID
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE b ttc_booking%ROWTYPE; v_person UUID;
BEGIN
  SELECT * INTO b FROM ttc_booking WHERE id = p_booking_id AND account_id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF NOT EXISTS (SELECT 1 FROM contacts WHERE id = p_contact_id AND account_id = p_account_id) THEN RETURN jsonb_build_object('result','contact_not_found'); END IF;
  IF b.contact_id IS NOT NULL THEN RETURN jsonb_build_object('result','already_linked'); END IF;
  SELECT person_id INTO v_person FROM ttc_contact_person WHERE account_id = p_account_id AND contact_id = p_contact_id;
  UPDATE ttc_booking SET contact_id = p_contact_id, person_id = COALESCE(person_id, v_person), contact_resolution = 'linked',
    contact_review_reason = NULL, updated_at = now() WHERE id = b.id;
  UPDATE ttc_event_outbox SET contact_id = p_contact_id, person_id = COALESCE(person_id, v_person)
   WHERE account_id = p_account_id AND subject_type = 'booking' AND subject_id = b.id AND contact_id IS NULL AND state = 'pending';
  UPDATE ttc_action_item SET status = 'done' WHERE account_id = p_account_id AND dedupe_key = 'wpb_contact:' || b.external_ref AND status IN ('open','in_progress');
  INSERT INTO ttc_booking_event (account_id, booking_id, event, actor_id, detail)
  VALUES (p_account_id, b.id, 'contact_linked', p_actor, jsonb_build_object('contact_id', p_contact_id));
  RETURN jsonb_build_object('result','ok');
END $$;

-- ---------- post-training trial interest (idempotent) ----------
CREATE OR REPLACE FUNCTION public.ttc_record_trial_interest(
  p_account_id UUID, p_booking_id UUID, p_interest TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE b ttc_booking%ROWTYPE;
BEGIN
  IF p_interest NOT IN ('interested','not_interested') THEN RETURN jsonb_build_object('result','invalid_request'); END IF;
  SELECT * INTO b FROM ttc_booking WHERE id = p_booking_id AND account_id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','not_found'); END IF;
  IF b.trial_interest IS NOT NULL THEN RETURN jsonb_build_object('result','ok','replayed',true,'interest',b.trial_interest); END IF;
  UPDATE ttc_booking SET trial_interest = p_interest, trial_interest_at = now(), updated_at = now() WHERE id = b.id;
  INSERT INTO ttc_booking_event (account_id, booking_id, event, detail) VALUES (p_account_id, b.id, 'trial_interest', jsonb_build_object('interest', p_interest));
  IF p_interest = 'interested' THEN
    PERFORM ttc_action_open(p_account_id, 'follow_up', 'high', 'booking', b.id, '7-day trial interest: collect TradingView username and start the trial',
      jsonb_build_object('booking_id', b.id, 'customer', b.customer_name), 'trialint:' || b.id, NULL, b.person_id);
  END IF;
  RETURN jsonb_build_object('result','ok','interest',p_interest);
END $$;

-- ---------- lock functions to service_role (same policy as 062) ----------
DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'ttc_wp_tag_journey(uuid,text,text,text,text)', 'ttc_wp_sync_booking(uuid,jsonb,text)',
    'ttc_booking_link_contact(uuid,uuid,uuid,uuid)', 'ttc_record_trial_interest(uuid,uuid,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
