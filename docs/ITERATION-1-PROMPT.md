# YouSellUp — Iteration 1: "Your store in 5 minutes"

## Role
You are a senior full-stack engineer working inside the existing repo (`YouSellUp/YouSellUp`).
Read `README.md`, `api/_lib/tenant.js`, `api/_lib/platform.js`, `api/index.js`, `js/admin.js`,
`platform.html`, `scripts/init-db.js` before changing anything. Do not rewrite what works.

## Goal
Anyone should go from landing page to a live, good-looking, ready-to-sell store in under
5 minutes, with no technical knowledge. Today sign-up creates an empty store and the owner has to
find their way around the admin. Make the first run guided, opinionated and hard to get wrong.

## Hard constraints (do not break)
- Single shared backend; every row carries `company_id`; every query filters on `companyId()`.
  No new code path may run a store query without it. Extend `scripts/test-platform.js` to prove isolation for every new table/endpoint.
- Stack stays: static HTML/CSS/JS + one Express API (`api/index.js`) on Vercel + Supabase Postgres.
  No frontend framework, no build step. Keep `init-db.js` idempotent (re-runnable, `IF NOT EXISTS`).
- Existing security model stays: bcrypt, bind params, CSRF on writes, `ffEscapeHtml()` on user text,
  encrypted per-store secrets, RLS on. Dark glass theme + `fx.js` stays; store accent colour still applies.
- Prepaid/Razorpay checkout must keep working exactly as now.

## Part A — Frictionless onboarding (the main work)
1. **Signup → wizard in one flow.** After owner signup, go straight into a 4-step setup wizard
   (progress bar, skippable steps, resumable; state saved server-side per company):
   1. *Name & address*: store name; address auto-suggested from the name via `slugFromName`, live `slug-check`, shows the final URL.
   2. *Pick a look*: 6–8 starter **templates/themes** (e.g. Fashion, Beauty, Stationery, Food, Electronics, Home, Minimal, Bold) — each sets accent colour, hero copy, About text, category set, and sample-product set. Live preview thumbnail. Applies via existing `site_content` + branding settings.
   3. *Add products*: three ways — (a) add one manually with drag-and-drop photos, (b) **CSV/Excel import** with downloadable template and row-level error report, (c) "Add sample products" from the chosen template (clearly flagged `is_sample`, one click to delete all).
   4. *Get paid & ship*: choose a **checkout mode** (see Part B), enter payment key / WhatsApp number, set delivery charges. Every field has a "where do I find this?" help link and a **Test connection** button.
2. **Launch checklist** replaces the plain "Get started" tab: items auto-tick from real data (product added, stock set, payment connected, delivery set, logo uploaded, domain connected). A store can be "Published" or "Draft"; Draft shows a "coming soon" page to the public but stays previewable by the owner (use `companies.status`). One-click **Publish**.
3. **Owner dashboard on the platform page**: store cards with status, today's orders/revenue, quick links (open store, admin, share), "Create another store", and a **duplicate store** action (copies settings/content/categories, optionally products).
4. **Sharing**: after publish show store URL, copy button, QR code (generated client-side, no new dependency if possible), and ready-made WhatsApp/Instagram share text.
5. **Custom domain helper**: in Settings, enter a domain → show exact DNS records to add, a **Verify** button (DNS lookup), and status (pending/active). Reuse `companies.custom_domain`.
6. **Zero-dead-ends UX**: empty states with a primary action everywhere, inline validation, friendly error messages (no raw server errors), mobile-first admin (owners run stores from phones), and a global "?" help drawer with short guides drawn from `docs/store-owner-guide.md`.
7. **Email verification + password reset** for owners (SMTP fallback already exists). Known gap in README; close it.

## Part B — Bring every existing feature into the platform (as per-store options)
The folder `Documents/YouSellUp` holds three projects. The platform repo must end up with the union of
their features, each switchable per store (store `settings`), none hard-wired:

| Feature | Source | Required behaviour |
|---|---|---|
| Razorpay prepaid checkout, webhook, 5-min stock hold, refund-needed flag, reconcile | `YouSellUp/` | Already present; keep. |
| Delhivery PIN serviceability, state-based delivery charges, tracking + shipped email | `YouSellUp/` | Already present; keep. |
| Variants, categories, shop ordering, price/inventory logs, site content CMS, branding | `YouSellUp/` | Already present; keep. |
| **Label maker** (A4 two-per-page delivery labels as PDF, CSV import, logo, fonts, "Send selected orders to label maker") | `fusion fresh/label-maker/` + admin Orders checkboxes | Port into `/label-maker/` and the admin **Labels** tab for all stores. Pre-fill sender from store settings and logo from branding; pass selected orders' name/address/phone via `sessionStorage` (never the server). Add jsPDF vendored file. |
| **WhatsApp ordering** (no payment gateway; order saved, stock reserved, WhatsApp opens to owner with pre-written order) | `stationary/` | New checkout mode `whatsapp`. Owner sets number in Settings. Admin order flow: **Chat** link → **Mark paid** → **Fulfil** or **Cancel** (stock restored). |
| Checkout mode switch | new | Per store: `razorpay` \| `whatsapp` \| both (customer picks). Store can't be Published until one mode is fully configured. |
| Restricted DB role / hardening notes | `stationary/db/security.sql` | Document and optionally script an `app_worker`-style role for the platform DB. |
| Instagram link/UTM guidance, Brevo email, weekly routine | `docs/store-owner-guide.md` | Surface as in-app help. **Also implement the UTM capture the guide says is missing**: store `utm_source/medium` on first visit into the cart/order and show "Orders by source" in admin. |

Do **not** port `stationary`'s Cloudflare/Hono runtime; take its behaviour, not its stack.

## Part C — Data model changes (all in `init-db.js`, additive)
Add (each with `company_id`, indexed): `onboarding_state` (step, completed_at, template), `templates` is
code-defined (no table), `products.is_sample`, `companies.published_at`, `companies.domain_status`,
`platform_owners.email_verified_at` + token tables, `orders.source`/`utm_*`, `orders.payment_mode`.
Never drop or rewrite existing columns; migrations must be safe on the live DB.

## Part D — Quality bar
- Tests: extend `npm test` (local Postgres only) — tenant isolation for each new endpoint, wizard resume,
  CSV import (valid/invalid/duplicate SKU per store), WhatsApp order stock reservation + cancel restore, publish gating.
- Accessibility basics (labels, focus, contrast) and `prefers-reduced-motion` respected.
- No secrets in client code or logs. Update `README.md` and `.env.example`; add `docs/onboarding.md`.
- Performance: wizard steps must not trigger full page reloads; keep JS small.

## Working method
1. First output a short plan: files to touch, new endpoints (method + path + auth), schema diff. Wait for my "go" only if something is ambiguous; otherwise proceed.
2. Build in this order, committing after each: (1) schema + tests scaffold, (2) wizard shell + step 1, (3) templates + step 2, (4) product import + samples, (5) checkout modes incl. WhatsApp, (6) checklist + publish/draft, (7) label maker port, (8) platform dashboard + sharing + QR, (9) domain helper, (10) email verification/reset, (11) UTM tracking.
3. After each step run the dev server and tests and tell me what you verified. Flag anything you could not verify.
4. Finish with a manual QA script I can follow: signup → live store → test order, in both checkout modes.

## Out of scope for iteration 1
Subscription billing for owners, theme marketplace/page builder, multi-language, apps/plugins, discount codes, reviews.
