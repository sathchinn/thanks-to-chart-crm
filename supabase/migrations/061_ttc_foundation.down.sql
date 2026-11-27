-- Reverse of 061 (DEV ONLY). Drops TTC + inbox/ledger objects; restores node_type check.
DELETE FROM flow_nodes WHERE node_type = 'ttc_action';
ALTER TABLE flow_nodes DROP CONSTRAINT IF EXISTS flow_nodes_node_type_check;
ALTER TABLE flow_nodes ADD CONSTRAINT flow_nodes_node_type_check
  CHECK (node_type IN ('start','send_buttons','send_list','send_message','send_media',
    'collect_input','condition','set_tag','handoff','http_fetch','end'));
DROP FUNCTION IF EXISTS public.ttc_request_trial(UUID, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.ttc_set_optout(UUID, UUID, BOOLEAN, TEXT);
DROP TABLE IF EXISTS ttc_optout_audit, ttc_optout, ttc_action_log, ttc_duplicate_review,
  ttc_trial_event, ttc_trial, ttc_contact_person, ttc_identifier, ttc_person CASCADE;
DROP FUNCTION IF EXISTS public.expire_stale_sending_intents(INTEGER);
DROP TABLE IF EXISTS wa_outbound_intents CASCADE;
DROP FUNCTION IF EXISTS public.wa_outbound_bump_attempts();
DROP FUNCTION IF EXISTS public.inbound_queue_stats();
DROP FUNCTION IF EXISTS public.claim_inbound_events(INTEGER, INTEGER, INTEGER);
DROP TABLE IF EXISTS wa_inbound_events CASCADE;
