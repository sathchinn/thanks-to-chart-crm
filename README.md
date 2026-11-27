# Thanks To Chart CRM 2.0

**The customer relationship and operations platform for Thanks To Chart.**

Thanks To Chart CRM 2.0 is being developed to manage the complete customer journey across WhatsApp conversations, TradingView trial requests, bookings, payments, training sessions, and customer access.

This repository is the private development home for TTC CRM 2.0.

## Product direction

The CRM is being shaped around the actual Thanks To Chart business workflow:

- **WhatsApp inbox** — manage customer conversations and team follow-up through the official WhatsApp Business Platform.
- **People and customer history** — maintain a consistent customer record and see interactions across the journey.
- **TradingView trials** — capture trial requests, identify duplicate requests, track trial status and history, and support access lifecycle operations.
- **Bookings and training** — manage demo sessions, training bookings, scheduling, confirmations, and follow-up.
- **Payments** — build payment tracking and gateway integration foundations, with live paid checkout kept disabled until explicitly configured and approved.
- **Automations and flows** — support WhatsApp menus, buttons, customer journeys, reminders, and operational workflows.
- **Broadcasts and templates** — manage approved WhatsApp templates and outbound campaigns within Meta's messaging rules.
- **Operations dashboard** — bring customer, trial, booking, payment, and messaging activity into one workspace.

Features are being delivered in phases. This list describes the product direction; it does not mean every module is already complete.

## Current development status

The repository currently contains the **Phase 2A development baseline**.

Phase 2A focuses on reliable inbound event processing and centralized outbound WhatsApp sending, including retry handling, idempotency protections, and safeguards against blindly resending messages when delivery outcomes are uncertain.

The next planned work is:

1. **Phase 3 — TTC business modules:** people and identity, TradingView trials, bookings, payment foundations, access lifecycle, and customer history.
2. **Phase 4 — Product UI:** integrate the approved Thanks To Chart Figma design into the CRM screens.
3. **Phase 5 — Verification and release preparation:** end-to-end checks, security review, and controlled integration/deployment work.

Implementation status and known limitations are tracked in [TTC_IMPLEMENTATION_STATUS.md](./TTC_IMPLEMENTATION_STATUS.md).

## Technical stack

- **Application:** Next.js 16, React 19, TypeScript, Tailwind CSS.
- **Database and authentication:** Supabase (PostgreSQL, Auth, Storage, and Row Level Security).
- **Messaging:** Meta WhatsApp Cloud API.
- **Testing:** Node-based tests and the project's configured test tooling.

## Development setup

1. Clone this private repository:
   `git clone https://github.com/sathchinn/thanks-to-chart-crm.git`
2. Enter the project directory:
   `cd thanks-to-chart-crm`
3. Install dependencies:
   `npm ci`
4. Copy `.env.example` to `.env.local` and configure **development-only** Supabase and Meta credentials.
5. Start the local development server:
   `npm run dev`

Open [http://localhost:3000](http://localhost:3000).

> Never commit `.env`, `.env.local`, service-role keys, Meta access tokens, webhook secrets, or production credentials. Use a separate development Supabase project and test WhatsApp configuration for development.

## Important environment and release boundary

- This repository is the development source for TTC CRM 2.0.
- The existing production TTC CRM, production Supabase project, live WhatsApp configuration, WordPress booking flow, and payment setup must not be changed as part of ordinary development.
- Razorpay/live payment processing must remain disabled until credentials, webhook handling, reconciliation, and explicit production approval are in place.
- Do not apply database migrations to production. Develop and verify migrations against a separate development project first.

## Ownership and licensing

This repository is maintained for the **Thanks To Chart** product and its development roadmap.

The project retains the upstream MIT license file and applicable third-party notices. See [LICENSE](./LICENSE) before redistributing code.

---

**Thanks To Chart CRM 2.0**  
*One workspace for customer conversations, trials, bookings, payments, and training operations.*
