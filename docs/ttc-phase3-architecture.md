# TTC CRM 2.0 — Phase 3 architecture

Principle: **business rules live in transactional SQL functions (migration 062); TypeScript only authenticates, validates shape, calls them, and maps result codes to HTTP.** UI never re-implements rules.

```
API route (ttcRoute: session + min role + rate limit)  ──►  rpc() ──► SECURITY INVOKER SQL fn (service_role only, takes p_account_id)
Meta webhook ► inbound queue ► Flow `ttc_action` ► ttc_request_trial() ─┐
                                                                        ├► ttc_action_item (queue) + ttc_event_outbox
cron /api/ttc/worker ► ttc_process_trials / sweep / drainOutbox ─────────┘            │
                                                         notify-core ► engineSendText/Template ► outbound transport (ledger, STOP, 24h, approved templates)
```

## Modules → tables → functions
| Module | Tables | Functions |
|---|---|---|
| People | `ttc_person` (+status, merged_into_id, tags, custom_fields), `ttc_identifier` (history via valid_from/to), `ttc_person_note`, `ttc_person_audit`, `ttc_duplicate_review` | `ttc_resolve_person`, `ttc_add_identifier`, `ttc_remove_identifier`, `ttc_merge_persons`, `ttc_dismiss_review`, `ttc_backfill_people` |
| Trials | `ttc_trial` (+product, approved/activated/expires/rejected/revoked/expired timestamps, superseded_by), `ttc_trial_event` | `ttc_request_trial` (reconciled, same result codes), `ttc_trial_transition`, `ttc_process_trials` |
| Bookings | `ttc_booking_type`, `ttc_business_hours`, `ttc_availability_exception`, `ttc_booking`, `ttc_booking_event` | `ttc_get_availability`, `ttc_create_booking`, `ttc_booking_transition`, `ttc_reschedule_booking` |
| Payments | `ttc_payment`, `ttc_payment_event` (raw webhook store), `ttc_payment_refund`, `ttc_payment_audit` | `ttc_payment_create`, `ttc_payment_attach_link`, `ttc_payment_apply_event`, `ttc_payment_reconcile_sweep` |
| Access | `ttc_access_grant`, `ttc_access_event` | `ttc_access_grant_request`, `ttc_access_request_change`, `ttc_access_confirm`, `ttc_access_fail`, `ttc_access_expire_due` |
| History/Queue | `ttc_action_item(+_event)`, `ttc_event_outbox`, `ttc_notification_config`, `ttc_settings` | `ttc_person_timeline`, `ttc_action_open/update/close_subject`, `ttc_emit_event` |

## Key rules (all DB-enforced)
- **Identity:** WhatsApp number is the anchor. Known TradingView/email arriving from an *unknown* number, or an identifier owned by someone else, is **never auto-merged**: it opens a duplicate review + action item. Merge is manual, admin-only, transactional, audited (full snapshot), moves all child records, keeps conversations (they hang off contacts), and cannot be undone automatically (no unmerge).
- **Trials:** unique live trial per (account, person, product) **and** per (account, username, product) → changing username cannot yield a second trial. Duplicate merge keeps the earlier trial, marks the other `superseded_by`. Transitions are a fixed matrix; every change writes `ttc_trial_event` with actor. `approved` creates an **access grant** in `pending_grant` + a "grant external access, then confirm" queue item — **no TradingView API is assumed**. `active` is reached only through `ttc_access_confirm` (operator confirmation), which sets activation/expiry from configured `trial_days`.
- **Bookings:** `EXCLUDE USING gist` on `(account, resource, [starts_at, blocked_until))` for live statuses (blocked_until = end + buffer) → no double booking even under races; availability and validation use the account timezone (`ttc_settings.timezone`), storage is UTC `timestamptz`. Idempotent on `idempotency_key` and `(source, external_ref)`. `admin_override` skips hours/notice only.
- **Payments:** `payment_mode` CHECK = `'test'` (live impossible at DB level); `payments_enabled` default false; adapters refuse non-test keys. Only `ttc_payment_apply_event` can set `paid`, called from the webhook after **raw-body signature verification**; unique `(provider, event_id)` makes delivery idempotent; amount/currency mismatch, duplicate provider txn id and over-refund raise reconciliation items instead of changing state. Payloads are redacted before storage. A redirect/success page never changes status.
- **Access:** unique live grant per person/product/provider; every change recorded with actor; external steps are explicit pending actions with retry counts; failures surface as `access_failure` queue items.
- **RLS:** members can SELECT their account's TTC rows; payment tables admin+; **no write policies** — all mutations via service-role-only functions invoked by role-checked routes (viewer read, agent notes/bookings/queue, admin approvals/merge/payments/access/settings).

## API (all `/api/ttc/*`, session auth unless noted; consistent `{data}` / `{error:{code,message}}`)
people (GET list/search, POST backfill), people/[id] (GET, PATCH tags/fields), people/[id]/identifiers (POST, DELETE), people/[id]/notes, people/[id]/timeline, people/merge, duplicates(+/[id]), trials(+/[id] GET/POST transition), settings, bookings(+/[id], /availability, /types), payments(+/[id]), payments/webhook/[provider] (public, signature), access(+/[id]), action-queue(+/[id]), worker (cron secret). Additive public endpoint `/api/v1/bookings` (API key scope `bookings:write`) for external sites — **not** the existing WordPress handler's contract (not supplied; handler untouched).

## WhatsApp
Events are written to `ttc_event_outbox` inside the same transaction as the state change (`trial_requested/approved/rejected/activated/expiring/expired`, `booking_confirmed/rescheduled/cancelled/reminder`, `payment_verified`). The worker sends via `engineSendText/Template` → central transport (idempotency scope `ttc_event`, key = outbox row id), so STOP, 24h window, approved-template validation and the ledger apply. Blocked sends are `skipped` (final), uncertain → `failed` + queue item (never auto-resent). Nothing is sent unless `ttc_notification_config` enables that event. Customer-facing menus/buttons remain in the Flow Builder (unchanged).

## Not done / limits
See TTC_IMPLEMENTATION_STATUS.md.
