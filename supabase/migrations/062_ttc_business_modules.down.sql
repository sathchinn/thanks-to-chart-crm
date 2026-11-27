-- Reverse of 062. DESTROYS Phase 3 data. Dev only. Trial status vocabulary is mapped back; 061 ttc_request_trial is restored by re-running its CREATE OR REPLACE.
DROP FUNCTION IF EXISTS ttc_person_timeline(UUID,UUID,INTEGER,TIMESTAMPTZ), ttc_merge_persons(UUID,UUID,UUID,UUID,UUID,TEXT), ttc_dismiss_review(UUID,UUID,UUID,TEXT),
  ttc_payment_reconcile_sweep(UUID,INTEGER), ttc_payment_apply_event(TEXT,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,BIGINT,TEXT,TEXT,BIGINT,JSONB),
  ttc_payment_attach_link(UUID,UUID,TEXT,TEXT,TEXT), ttc_payment_create(UUID,UUID,UUID,TEXT,BIGINT,BIGINT,TEXT,TEXT,TEXT,UUID),
  ttc_get_availability(UUID,TEXT,DATE,DATE), ttc_reschedule_booking(UUID,UUID,TIMESTAMPTZ,UUID,BOOLEAN), ttc_booking_transition(UUID,UUID,TEXT,UUID,TEXT),
  ttc_create_booking(UUID,TEXT,TIMESTAMPTZ,UUID,UUID,TEXT,TEXT,TEXT,UUID,TEXT,TEXT,BOOLEAN), ttc__within_hours(UUID,TIMESTAMPTZ,TIMESTAMPTZ,TEXT),
  ttc_process_trials(UUID), ttc_trial_transition(UUID,UUID,TEXT,UUID,TEXT), ttc_access_expire_due(UUID), ttc_access_fail(UUID,UUID,UUID,TEXT,BOOLEAN),
  ttc_access_confirm(UUID,UUID,UUID,TEXT), ttc_access_request_change(UUID,UUID,TEXT,TIMESTAMPTZ,UUID,TEXT),
  ttc_access_grant_request(UUID,UUID,TEXT,TEXT,TEXT,UUID,TIMESTAMPTZ,UUID), ttc__access_log(UUID,UUID,TEXT,UUID,TEXT,TEXT,JSONB),
  ttc_remove_identifier(UUID,UUID,UUID), ttc_add_identifier(UUID,UUID,TEXT,TEXT,UUID), ttc_backfill_people(UUID),
  ttc_resolve_person(UUID,UUID,TEXT,TEXT,TEXT,TEXT,UUID), ttc_emit_event(UUID,TEXT,UUID,TEXT,UUID,JSONB,TEXT,TIMESTAMPTZ),
  ttc_action_close_subject(UUID,TEXT,UUID,TEXT[],UUID), ttc_action_update(UUID,UUID,UUID,TEXT,UUID,BOOLEAN,TEXT,TEXT),
  ttc_action_open(UUID,TEXT,TEXT,TEXT,UUID,TEXT,JSONB,TEXT,TIMESTAMPTZ,UUID), ttc_settings_get(UUID);
DROP TABLE IF EXISTS ttc_payment_audit, ttc_payment_refund, ttc_payment_event, ttc_payment, ttc_booking_event, ttc_booking, ttc_availability_exception,
  ttc_business_hours, ttc_booking_type, ttc_access_event, ttc_access_grant, ttc_notification_config, ttc_event_outbox,
  ttc_action_item_event, ttc_action_item, ttc_person_audit, ttc_person_note, ttc_settings CASCADE;
DROP TRIGGER IF EXISTS trg_ttc_identifier_guard ON ttc_identifier;
DROP FUNCTION IF EXISTS ttc_identifier_guard();
DROP INDEX IF EXISTS ux_ttc_trial_person_product, ux_ttc_trial_username_product;
ALTER TABLE ttc_trial DROP CONSTRAINT IF EXISTS ttc_trial_access_status_check;
UPDATE ttc_trial SET access_status='reserved' WHERE access_status IN ('pending','under_review','approved','rejected');
UPDATE ttc_trial SET access_status='granted' WHERE access_status='active';
ALTER TABLE ttc_trial ADD CONSTRAINT ttc_trial_access_status_check CHECK (access_status IN ('reserved','pending','granted','expired','revoked'));
ALTER TABLE ttc_trial ALTER COLUMN access_status SET DEFAULT 'reserved';
ALTER TABLE ttc_trial DROP COLUMN IF EXISTS superseded_by, DROP COLUMN IF EXISTS decision_note, DROP COLUMN IF EXISTS reminder_sent_at,
  DROP COLUMN IF EXISTS expired_at, DROP COLUMN IF EXISTS revoked_at, DROP COLUMN IF EXISTS rejected_at, DROP COLUMN IF EXISTS expires_at,
  DROP COLUMN IF EXISTS activated_at, DROP COLUMN IF EXISTS approved_at, DROP COLUMN IF EXISTS duration_days, DROP COLUMN IF EXISTS product;
-- NOTE: restoring the one-per-person/username UNIQUE constraints fails if Phase 3 produced superseded duplicates; resolve first.
ALTER TABLE ttc_trial ADD CONSTRAINT ttc_trial_account_id_person_id_key UNIQUE (account_id, person_id);
ALTER TABLE ttc_trial ADD CONSTRAINT ttc_trial_account_id_username_norm_key UNIQUE (account_id, username_norm);
ALTER TABLE ttc_trial_event DROP COLUMN IF EXISTS actor_id, DROP COLUMN IF EXISTS from_status, DROP COLUMN IF EXISTS to_status;
ALTER TABLE ttc_person DROP COLUMN IF EXISTS status, DROP COLUMN IF EXISTS merged_into_id, DROP COLUMN IF EXISTS tags, DROP COLUMN IF EXISTS custom_fields, DROP COLUMN IF EXISTS updated_at;

-- Restore the 061 ttc_request_trial.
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
