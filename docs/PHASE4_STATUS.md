# Phase 4 status — Figma UI integration (branch feature/phase-4-figma-ui-integration)

UI lives under `/ttc/*` (route group `src/app/(ttc)`), shell `src/components/ttc/`. Legacy app untouched. Tokens scoped in `components/ttc/ttc.css`.
All data via existing `/api/ttc/*`; no new endpoints, no migrations.

## Figma inventory (file E1GWMp08Afla6Ya5OhiUmY)
Dashboard 7:379 · Inbox 7:426 (+Manual Questions 7:473, History 7:520) · Visual Builder 7:614 · Sequences 7:661 · Exec Logs 7:708 · Exec detail 7:755
People 7:990 · Profile 7:1037 · Duplicate Review 7:1084 · Comparison 7:1131 · Trials 7:1178 · Bookings 7:1225 · Booking detail 7:1272
Payments 7:1836 · Payment detail 7:1883 · Settings Workspace 7:2024 · WhatsApp 7:2071 · Assignment 7:2118 · Mobile variants 7:4147+ · Foundations 7:2 (no variables defined; tokens taken from frames)
Not built (no Phase 3 backend / out of listed scope): Campaigns, Action Queue UI, Ads & Sales, Commerce products/orders/invoices.

## Milestones
- [x] M1 shell + nav (role shown, mobile drawer)
- [x] M2 Dashboard, People (search, pagination, profile drawer, notes, timeline, duplicates, admin merge)
- [x] M3 Trials (filter, decisions, expiry/reminder, history), Bookings (calendar+list, availability, confirm/cancel/reschedule, tz)
- [ ] M4 Payments, Inbox
- [ ] M5 Flow Builder, Automation Builder
- [ ] M6 Settings, responsive polish
- [ ] M7-8 verification, build, push

## Known gaps
- Dashboard: unread chats, failed messages, expiring trials, new-today, access-removed have no TTC API → shown "Not tracked yet".
