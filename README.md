# Fresh Fusion — beauty store

> **Prepaid only:** there is no cash on delivery. Checkout is Razorpay-only and PIN codes that only support COD are treated as undeliverable.

## Quick start
1. Create a Supabase project → **Connect → Transaction pooler**; put the host and user (`postgres.<ref>`) in `.env.local` (the DB password is already there).
2. `npm install && npm run init-db && npm run seed` (creates tables, then adds 16 sample products; or paste `supabase/seed.sql` into the Supabase SQL editor after init-db).
3. `npm run local` (needs the Vercel CLI), sign up on the site, then `set -a; . ./.env.local; set +a; node scripts/make-admin.js you@example.com` to unlock `/admin`.
4. Deploy: import the GitHub repo in Vercel and add the same variables (see `.env.example`).


Static HTML/CSS/JS storefront plus one Express API (`api/index.js`) running as
a Vercel serverless function, backed by Supabase Postgres.

- Pages: `index.html`, `product.html` (served at `/products/<slug>`), `cart.html`,
  `checkout.html`, `account.html`, `login.html`, `signup.html`,
  `order-confirmation.html`, `admin.html` (served at `/admin`).
- API: everything under `/api/*` (see `vercel.json`).
- Products, prices, stock and photos live in the database and are managed from `/admin`.

## Environment variables
Set these in Vercel (Project Settings → Environment Variables) and, for local
runs, in `.env.local` (git-ignored). Never commit them.

| Variable | Purpose |
|---|---|
| `SUPABASE_DB_HOST`, `SUPABASE_DB_USER`, `SUPABASE_DB_PASSWORD` | Supabase connection (Connect → Transaction pooler). The password is used as-is, so special characters are fine. Optional: `SUPABASE_DB_PORT` (6543), `SUPABASE_DB_NAME` (postgres). |
| `SUPABASE_DB_URL` | Alternative to the three above: a full connection string (password must be URL-encoded). |
| `SESSION_SECRET` | Long random string that signs session cookies. Required on Vercel. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Payments. |
| `RAZORPAY_WEBHOOK_SECRET` | Confirms payments even if the buyer closes the tab. Set up in Razorpay → Settings → Webhooks, events `payment.captured` and `order.paid`, URL `https://<your-site>/api/razorpay-webhook`. |
| `DELHIVERY_TOKEN` | PIN-code serviceability and state check. |
| `RESEND_API_KEY`, `EMAIL_FROM` | Order confirmation emails. `EMAIL_FROM` must be on a domain verified in Resend, or only your own address receives mail. |

## Database setup
```
export SUPABASE_DB_HOST='aws-0-<region>.pooler.supabase.com'
export SUPABASE_DB_USER='postgres.<project-ref>'
export SUPABASE_DB_PASSWORD='<password>'
npm install
npm run init-db
```
`init-db` is safe to re-run; it creates or updates every table and turns on
row-level security so Supabase's public API can't read them. **Run it after
pulling changes** — new features add columns (e.g. order fulfilment).

The connection verifies Supabase's certificate against the root CA in
`api/_lib/supabase-ca.js` (valid until April 2031; replace it with Supabase's
new root CA before then).

## Running locally
Needs the Vercel CLI (`npm i -g vercel`) and a `.env.local` with the variables above:
```
sh scripts/dev-local.sh
```

## Admin portal (/admin)
Log in with an account that has admin rights. Grant them with
`set -a; . ./.env.local; set +a; node scripts/make-admin.js you@example.com`
(add `--remove` to take them away).

- **Orders:** paid orders with items, customer, phone, address and payment ID.
  Enter courier / tracking / note and click *Mark as fulfilled* (saved on the
  order with who and when); *Undo* reverses it. Orders flagged *Refund needed*
  were paid after the item sold out — refund them in Razorpay, don't ship.
- **Inventory:** add, reduce or set the shelf count. *Reserved* units are held
  for payments in progress. Every change is logged under *Activity*.
- **Site content:** edit the homepage text and images (hero banner, About us, shop heading, contact, footer). Text saves with *Save text*; images save on upload; clearing a text box or *Use built-in image* restores the default. Add more fields in `api/_lib/cms.js` and tag the element in `index.html` with `data-cms`, `data-cms-img` or `data-cms-bg`.
- **Prices**, **Products & photos** (add, edit, hide, delete, groups, **+ Add variant** (a linked product with its own size tag, price, stock and photos), photos
  uploaded to the database), **Shop order** (drag to rank the shop grid).
- **Categories:** the filters shown above the products on the shop page
  (`/?category=skincare` is a shareable link). Add, rename, change the address,
  hide, reorder (drag or arrows) and delete them. A product can be in several —
  tick them on its card under *Products & photos*. Deleting a category keeps
  its products. Only visible categories that contain at least one product are
  shown to shoppers.

## How payments and stock work
1. Checkout reserves the stock and opens a Razorpay order (`orders.status = awaiting_payment`).
2. Payment is confirmed by the browser callback, the Razorpay webhook, or a
   lookup with Razorpay; the order becomes `paid` and the reserved units are
   subtracted from `inventory.quantity`.
3. A hold lasts **5 minutes** (`PAYMENT_HOLD_MINUTES` in `api/index.js`). Lapsed
   holds are released by whoever next browses the shop, adds to a cart or
   checks out — no cron job needed. Before releasing, Razorpay is asked whether
   the order was actually paid. If someone pays after their hold lapsed, they
   still get the item unless it sold out meanwhile (then the order is flagged
   `refund_needed`).
4. Expired login sessions are purged automatically (at most hourly).

`node scripts/reconcile-payments.js` settles any orders still marked unpaid
that Razorpay says were paid, and back-fills the `payments` table.

## Security notes
- Passwords: bcrypt, minimum 8 characters. All SQL uses bind parameters.
- Prices and totals are always recomputed on the server from the database.
- Sessions: httpOnly, `sameSite=lax`, `secure` in production, 7 days; every
  state-changing request needs a per-session CSRF token (`X-CSRF-Token`).
- User-entered text is escaped with `ffEscapeHtml()` before it's rendered.
- Rate limits use in-memory counters, which on serverless are per instance —
  treat them as a speed bump, not a hard limit.
- Known trade-offs: signup reveals whether an email is registered; no email
  verification or 2FA.
