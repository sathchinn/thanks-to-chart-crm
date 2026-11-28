-- 064: TTC alerts on the EXISTING notifications table (history, unread count, realtime, RLS all reused).
-- Adds types 'new_customer' / 'trial_requested', a per-recipient dedupe key and creation triggers.
DO $$ DECLARE c TEXT; BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'notifications'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%conversation_assigned%'
  LOOP EXECUTE format('ALTER TABLE notifications DROP CONSTRAINT %I', c); END LOOP;
END $$;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned','new_customer','trial_requested'));
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS dedupe_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_notifications_dedupe ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Fan out one alert per agent+ member. Idempotent per (recipient, key); a bulk import cannot flood a user
-- (max 10 alerts/minute/type/recipient; the dashboard counters still show everything).
CREATE OR REPLACE FUNCTION public.ttc_fanout_notification(p_account UUID, p_type TEXT, p_key TEXT, p_title TEXT, p_body TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO notifications (account_id, user_id, type, title, body, dedupe_key)
  SELECT p_account, p.user_id, p_type, p_title, left(p_body, 300), p_key
    FROM profiles p
   WHERE p.account_id = p_account AND p.account_role IN ('owner','admin','agent')
     AND (SELECT count(*) FROM notifications n WHERE n.user_id = p.user_id AND n.type = p_type AND n.created_at > now() - interval '1 minute') < 10
  ON CONFLICT DO NOTHING;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ttc_fanout_notification failed: %', SQLERRM;   -- never block the business write
END $$;

CREATE OR REPLACE FUNCTION public.ttc_notify_new_person() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM ttc_fanout_notification(NEW.account_id, 'new_customer', 'new_customer:' || NEW.id, 'New customer', COALESCE(NULLIF(NEW.display_name, ''), 'A new customer') || ' was added');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ttc_notify_new_person ON ttc_person;
CREATE TRIGGER trg_ttc_notify_new_person AFTER INSERT ON ttc_person FOR EACH ROW EXECUTE FUNCTION ttc_notify_new_person();

CREATE OR REPLACE FUNCTION public.ttc_notify_new_trial() RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM ttc_fanout_notification(NEW.account_id, 'trial_requested', 'trial_requested:' || NEW.id, 'Trial requested', 'TradingView username ' || COALESCE(NEW.username_norm, '—'));
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ttc_notify_new_trial ON ttc_trial;
CREATE TRIGGER trg_ttc_notify_new_trial AFTER INSERT ON ttc_trial FOR EACH ROW EXECUTE FUNCTION ttc_notify_new_trial();

REVOKE ALL ON FUNCTION public.ttc_fanout_notification(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ttc_fanout_notification(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;
