# TTC booking integration (WordPress ↔ CRM ↔ WhatsApp)

WordPress remains the booking system of record. The CRM mirrors it; the WhatsApp journey books **through WordPress**.

## Flow
1. Customer books on the website (unchanged) **or** in WhatsApp (Flow/buttons → WordPress `availability` + `book` REST routes).
2. `inc/ttc-crm-sync.php` queues a WP-Cron job → `POST /api/v1/wordpress/bookings` (Bearer API key, scope `bookings:write`).
3. `ttc_wp_sync_booking` (migration 068) upserts `ttc_booking` (source `wordpress`, `external_ref` = WP post ID), matches/creates the contact, writes outbox rows (confirmation, reminder, follow-up) with unique keys.
4. `/api/ttc/worker` (cron) drains the outbox via the central WhatsApp transport (approved templates / 24h rules / STOP).
5. Staff see everything under `/ttc/bookings`.

## Dev apply order
`062` → `063…067` → `068_ttc_wordpress_booking_sync.sql`. Never production. Then seed `ttc_notification_config` rows (below).

## WordPress setup
Copy `wp-files/inc/ttc-crm-sync.php` into the theme `inc/` folder and use the updated `functions.php` (one `require_once` line). `inc/booking.php` is NOT modified. It reads the real `ttc_booking` post type / `ttc_*` meta and syncs on: booking creation, Razorpay verification (`ttc_paystate=paid`), admin status/payment edits, hold expiry, trash and delete. Enable under Training Programs → CRM Sync (CRM URL + API key with `bookings:write`; prefer `define(TTC_CRM_API_KEY, …)` in wp-config.php). The Bookings list gets a "CRM sync" column and a "Retry CRM sync" row action.

## Notification config (`ttc_notification_config`, all disabled by default)
| event_type | when | payload keys for `param_keys` |
|---|---|---|
| `booking_confirmed` | WP booking confirmed | name, program, when, reference, format, price, join_info |
| `booking_reminder` | 2h before start | same |
| `booking_cancelled` | cancelled in WP | same |
| `training_followup` | 2h after a FREE session | same + booking_id. Template needs two quick-reply buttons: **Yes, I'm interested** / **Not interested** |
Templates must be created and APPROVED in Meta (Message Templates → Sync). Nothing here assumes approval.

## WhatsApp Flow (Meta setup)
1. Generate an RSA key pair; set `TTC_FLOW_PRIVATE_KEY`; sign the public key via the Graph API `whatsapp_business_encryption` endpoint.
2. Create a Flow in WhatsApp Manager, paste `docs/whatsapp-flows/ttc-free-training-booking.flow.json`, set endpoint to `https://<crm>/api/whatsapp/flows/booking`, run Meta's health check, test, then Publish.
3. Launch it from an approved template with a Flow button (or a Flow message from your Meta tooling). The CRM transport currently sends buttons/lists/templates only, not `type:flow` messages.
4. Set `TTC_JOURNEY_ENABLED=true`, `TTC_ACCOUNT_ID`, `TTC_WP_REST_BASE`, `TTC_WP_PROGRAMS` (FREE program IDs).
Fallback (no Flow capability): customers send "book" → interactive buttons/lists journey (same availability + booking path).
No brand image is embedded (no TTC asset supplied); add an Image component with your base64 logo.

## Not live until you do the above
Flow is **not** published/tested against Meta; templates are **not** approved; migration is **not** applied/tested on a database.
