# TTC CRM 2.0 — Implementation Status

## Phase 2 progress (section 3: central outbound sending)

| Phase 2 section | State |
|---|---|
| 1. Resumable inbound stages | **NOT STARTED** |
| 2. Swallowed errors | **NOT STARTED** (only ledger markRejected/markUncertain now throw) |
| 3. Central outbound sending | **Implemented**; Vitest/build/real DB not run |
| 4. Flow Builder `ttc_action` UI | **NOT STARTED** |
| 5. Flow versioning | **NOT STARTED** |
| 6. Full verification | **Partial** (below) |

**Correction:** the supplied source had only Flow `send_message` text guarded. Flow media, buttons, lists,
collect_input prompts and reprompts were not; they are now.

### Design
`lib/outbound/transport.ts` is the only module that calls Meta send functions. Logic is in `transport-core.ts`:
ledger lookup → STOP + 24h/template policy → claim → send once. `engine-guard.ts` was replaced by it.

| Path | Idempotency key |
|---|---|
| Flows (text, media, buttons, list, prompts, reprompts) | run + node + transition_seq |
| Automations (text, template, interactive; incl. wait resumes) | automation + inbound message id (else log id) + tag + step |
| AI reply | inbound message id, content-strict |
| Inbox / contact view | `client_request_id`, reused while outcome unknown (until page reload); content-strict |
| Public API `/api/v1/messages` | optional `Idempotency-Key` header, scoped to conversation; without it every request is new |
| Both broadcast paths + resume | broadcast_recipients.id |
| Reactions | new per request (no replay protection) |

No separate scheduled-message sender was found; delayed sends are Automation wait steps.
The typing indicator / read receipt is not gated (not a message).

### Behaviour changes to check
- Templates need a locally synced row with status APPROVED, even inside the 24h window. **Run "Sync from Meta" first.**
- `/api/whatsapp/broadcast` now requires `broadcast_recipient_id` per recipient and sends to the stored contact phone (UI updated).
- Inbox send errors include `code`; policy block = `send_blocked` (409), unknown outcome = `send_uncertain` (409).
- A recipient Meta definitely rejects 3 times under one key is not tried again under it.

### Known limitations
- No operator screen to reconcile `uncertain` intents or rows left in `sending` after a crash. They are never auto-resent.
- Errors raised while building a payload (e.g. a missing template variable) are conservatively recorded as `uncertain`,
  so that logical send (e.g. that broadcast recipient) stays blocked after the data is fixed.
- An uncertain/blocked broadcast recipient shows as `failed` with the reason; one in flight stays pending in server delivery.
- A retried inbound event may start a new Flow run (new keys), so duplicate protection across retries depends on section 1.
- AI auto-reply and Automation dispatch still catch and log errors (section 2).

### Checks run for this change
- `npm run test:node`: **41 passed, 0 failed** (includes STOP/window/template/replay/concurrency tests and a source scan against bypasses).
- `tsc --noEmit` with a global compiler and **no node_modules**: compared before/after only. Not a passing typecheck.
- NOT RUN: Vitest, full typecheck, ESLint, `next build` (dependencies not installed), SQL checks (no new migration; 061 still unexecuted).
- Existing Vitest tests for flows, automations, send-message, broadcasts and AI reply are **likely to need updates**:
  their mock DBs may lack `wa_outbound_intents`, `ttc_optout`, `last_inbound_at` or approved template rows.

### Files (this change)
- Created (`src/lib/outbound/`): transport.ts, transport-core.ts, broadcast-recipient.ts, client-send.ts, transport.nodetest.ts, boundary.nodetest.ts
- Removed: `src/lib/outbound/engine-guard.ts`
- Modified: ledger.ts, supabase-store.ts; flows/{engine,meta-send}.ts; automations/{engine,meta-send,meta-send.test}.ts;
  ai/auto-reply.ts; whatsapp/{send-message,broadcast-core,broadcast-resume,inbound-processor}.ts;
  app/api/whatsapp/{send,broadcast,react}/route.ts; app/api/v1/messages/route.ts; hooks/use-broadcast-sending.ts;
  components/inbox/message-thread.tsx; components/contacts/contact-detail-view.tsx; this file
- Migrations added: none (uses the ledger from 061; apply steps are below).

---

# Earlier status (Phase 1; superseded above where they differ)

Branch intent: `feature/ttc-crm2-foundation` (the uploaded ZIP is not a git repo, so no branch/commit was created — run `git init`/import and create it yourself).
Foundation: WACRM 0.8.0 (MIT, LICENSE untouched). Production TTC, live Supabase, Meta and Razorpay: **not touched**.

## Checks actually run
| Check | Result |
|---|---|
| `npm run test:node` (new Node-runner tests, pure modules) | **25 passed / 0 failed** |
| Syntax parse of every edited/new TS file | OK (10 files) |
| `npm ci`, `tsc --noEmit`, `eslint`, `vitest`, `next build` | **NOT RUN** — no network, no node_modules |
| Migration 061 applied to Postgres | **NOT RUN** — no Postgres available; SQL unreviewed by a DB |
| Existing `webhook/route.test.ts` (vitest) | **Expected to need updating**: POST now persists to `wa_inbound_events` and drains via RPC, which its mock Supabase does not provide. Not run. |

## Phase 1 vertical slice
| Step | Status |
|---|---|
| Meta webhook verifies signature, caps payload | existing, kept |
| Durable inbox: one row per message/status/template change, `event_key` UNIQUE, ack only after persist, 503 on persist failure | **Implemented** (`route.ts`, `inbound/split-payload.ts`, `inbound/store.ts`, migration 061) — unit-tested split/dedupe keys; DB behaviour untested |
| Atomic claim (`FOR UPDATE SKIP LOCKED`), lease, attempts, backoff+jitter, dead-letter, fenced completion | **Implemented** (`claim_inbound_events`, `inbound/worker.ts`) — worker logic tested against an in-memory fake of the SQL semantics, **not real Postgres** |
| Authenticated worker + queue health | **Implemented** `/api/inbound/worker`, `/api/health/queues` (cron secret, timing-safe) — untested |
| Existing processing reused unchanged | `processWebhook` moved to `lib/whatsapp/inbound-processor.ts`; per-event wrapper `processInboundEvent` |
| Contact resolution / duplicate message guard | existing WACRM logic (unique `whatsapp_message_id`) |
| Flow execution | existing engine, all existing node types retained |
| TTC adapter boundary | **Implemented**: `lib/ttc/actions.ts` + new flow node `ttc_action` (backend: types, validation, engine, DB check) |
| Outbound intent ledger, idempotent key, `uncertain` state, no blind resend | **Implemented** (`outbound/ledger.ts`, `supabase-store.ts`, `engine-guard.ts`) — logic tested with mocks (accepted/rejected/timeout/5xx/crash/concurrent) |
| Ledger wired into real sends | **Partial**: only Flow `send_message` text. Media, collect_input prompt, buttons, list, automations, broadcasts, manual sends are **NOT yet wrapped** |
| Persisted result + history | ledger row + existing `flow_run_events` |

## Other implemented
- Central send policy (24h window / template / opt-out) — `outbound/send-policy.ts`, tested. Enforced only on the wired path above.
- Opt-out: STOP/START recognised (whole-message), persisted via `ttc_set_optout` (audited), consumed **before** flow/automation/AI dispatch in the inbound processor.
- TTC identity/trial schema + `ttc_request_trial()` (advisory locks on both identifiers, unique live identifier index, one trial per person and per username, review queue, idempotency log).
- TTC username parsing ported from the TTC webhook (`extractUsername`), parity-tested.

## NOT implemented (do not assume)
- Flow definition **versioning**, safe handling of edited/deleted nodes for in-flight runs.
- Flow Builder **editor UI** for `ttc_action` (palette/form/canvas) — backend only; builders can't add it yet.
- Opt-out gate on broadcasts, automations, manual sends, template sends.
- TTC actions: `check_trial_eligibility`, `create_booking`, `get_booking_availability`, `cancel_booking`, `reschedule_booking`, `create_payment_link`.
- Trial reminders/expiry, access grant/revoke audit, duplicate-review UI.
- Bookings, WordPress integration, Razorpay webhook/payments (TTC `booking-handler.ts`/`booking-deps.ts` reviewed in outline only; not ported).
- Automation-engine hardening (rate limits, response-size limits on webhook step, manual retry, DNS-pinning).
- TTC pages (People, Trials, Bookings, Action queue, Ads, Commerce) and Figma design (Figma is not reachable; need exported frames/tokens).
- Cross-account/RLS SQL tests, migration dry-run/reconciliation script.

## Known open risks
1. **Replay gap:** `processMessage` returns early when the message row already exists. If a worker crashed *after* inserting the message but *before* flow dispatch, the retry is treated as a duplicate and the flow never runs. Needs a per-message processing-stage marker.
2. Parts of the existing processor log-and-return instead of throwing, so some failures are marked `done` (no retry).
3. `ttc_*` statuses and `ttc_request_trial` rules are **reconstructed from the result codes** seen in the TTC webhook source; TTC's real `request_trial` SQL, `person`/`identifier`/`booking` schema were not supplied. Verify before relying on them.
4. `engineSendText` inserts the message row after Meta accepts; a DB failure there surfaces as `uncertain` (intentional, conservative).
5. All SQL is unexecuted.

## Apply to a NEW dev Supabase project
1. Apply migrations `001`…`060`, then `061_ttc_foundation.sql` (rollback: `061_ttc_foundation.down.sql`).
2. Copy `.env.example` → `.env.local` with dev-project values; set `AUTOMATION_CRON_SECRET`.
3. Schedule `GET /api/inbound/worker` (e.g. every minute) with header `x-cron-secret`.
4. `npm ci && npm run typecheck && npm run lint && npm test && npm run test:node && npm run build` — fix whatever surfaces (not run here).
