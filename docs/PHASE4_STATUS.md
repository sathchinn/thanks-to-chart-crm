# Phase 4 status — Figma UI integration (branch feature/phase-4-figma-ui-integration)

UI lives under `/ttc/*` (route group `src/app/(ttc)`), shell `src/components/ttc/`. Legacy app untouched. Tokens scoped in `components/ttc/ttc.css`.
All data via existing `/api/ttc/*`; no new endpoints, no migrations.

## Figma inventory (file E1GWMp08Afla6Ya5OhiUmY)
Dashboard 7:379 · Inbox 7:426 (+Manual Questions 7:473, History 7:520) · Visual Builder 7:614 · Sequences 7:661 · Exec Logs 7:708 · Exec detail 7:755
People 7:990 · Profile 7:1037 · Duplicate Review 7:1084 · Comparison 7:1131 · Trials 7:1178 · Bookings 7:1225 · Booking detail 7:1272
Payments 7:1836 · Payment detail 7:1883 · Settings Workspace 7:2024 · WhatsApp 7:2071 · Assignment 7:2118 · Mobile variants 7:4147+ · Foundations 7:2 (no variables defined; tokens taken from frames)
Not built (no Phase 3 backend / out of listed scope): Campaigns, Action Queue UI, Ads & Sales, Commerce products/orders/invoices.

## Milestones
- [x] M1 shell + nav · [x] M2 Dashboard, People · [x] M3 Trials, Bookings
- [x] M4 Payments (list/detail/refunds/audit/reconciliation, read-only, test mode), Inbox (embeds existing Phase 2A inbox)
- [x] M5 Flow Builder (/ttc/flow-builder -> existing flows module), Automation Builder (/ttc/automation-builder -> existing automations module)
- [x] M6 Settings (business, booking, payments, + existing Team/WhatsApp/Templates components); role gating via useAuth; mobile nav drawer
- [x] M7-8 tsc, eslint (new code), next build pass; node tests 52/52

## Known gaps / next tasks
1. **Figma fidelity for Inbox, Flow Builder, Automation Builder, Team/WhatsApp/Templates**: these embed the existing legacy components (functional, central transport preserved) but use the legacy theme, not the Figma look (frames 7:426, 7:614, 7:2071). NEXT: restyle, or rebuild the Visual Builder canvas to match 7:614.
2. Embedded modules link to legacy routes (/flows/[id], /automations/new) which leave the TTC shell.
3. Dashboard: unread chats, failed messages, expiring trials, new-today, access-removed, paid subscribers have no TTC API -> "Not tracked yet".
4. Trials: no create/extend endpoint in Phase 3 (shown as unavailable). Access grant confirmation (/api/ttc/access) has no UI.
5. Action Queue, Campaigns, Ads & Sales, Commerce frames: not built (outside the nine requested modules / no backend).
6. Sidebar order follows the requested module list, not Figma's 10-item nav.
7. Not browser-tested against a live DEV session; verified by tsc/eslint/build only. Response fields for timeline/events were taken from SQL definitions.

## Checks
- tsc: clean for Phase 4 files. eslint: clean for Phase 4 files. next build: pass.
- vitest: 5 files / 61 tests fail in WhatsApp send/webhook, meta-send, send-message, invitation migration — none touched by Phase 4 (pre-existing, not baseline-diffed).
- node:test: 52/52.
