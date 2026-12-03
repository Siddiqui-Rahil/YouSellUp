# YouSellUp — multi-tenant store platform

Anyone can sign up, name a store and get their own storefront + admin. Every store
uses the same theme and the **same database**; rows are told apart by a
`company_id` column on every table.

> **Prepaid only:** there is no cash on delivery. Checkout is Razorpay-only; when a store has connected Delhivery, PIN codes that only support COD are treated as undeliverable.

## The home page of the site
**One store at a time is what visitors see at the site's root address** (e.g. `https://yousellupnow.vercel.app/`). The first store to finish the setup wizard gets it automatically and the wizard's last screen says so. Everyone else's store lives at its own address (`/s/<store>` or `<store>.<domain>`).
- It is never taken from another store: a second store finishing setup does not replace the first. The owner can release it, or claim it when it is free, in **Admin → Settings → Home page**; an operator can hand it to any store with `node scripts/set-home-page.js <store-slug | none>`.
- `companies.is_primary` marks it; a unique index lets the database hold at most one. Routing: a store chosen with `/s/<store>` in the browser wins; otherwise the primary store; otherwise `DEFAULT_STORE_SLUG`; otherwise the platform.
- The platform is never hidden: `/platform.html` (your stores, create a store), `/setup.html` and the admin's **My stores** link keep working, and `/api/platform/*` is unaffected. With no home-page store the root address is the platform's landing page, as before.
- Changes reach every visitor within about 15 seconds (the store lookup is cached that long).

## Look and feel
The whole theme is dark, with glass cards and a frosted header. `js/fx.js` (loaded by `js/store.js`) adds the scroll effects: blurred colour glows that drift behind the page, sections that fade in out of a blur, a hero that blurs away as you scroll, and a pointer highlight on cards. They switch off for visitors who prefer reduced motion. A store's accent colour (admin → Site content → Branding) recolours buttons and glows.

## Themes
A new owner picks a look in the **setup wizard (step 2, "Pick a look")**: the same twelve themes, applied to the store straight away (`PUT /api/platform/stores/:id/theme`, owner-scoped). It can be customized or swapped later in Admin → Themes, where the look it replaced is available under "Restore the previous theme".

Each store chooses a storefront theme in **Admin → Themes**: a gallery (search, light/dark and layout filters), a live preview that uses the store's own products, a customizer, and **Save draft / Publish / Restore previous theme**.

- A theme only changes presentation: colours, fonts, corner roundness, card style, products per row, banner size, which homepage sections show, and an optional announcement bar. Products, cart, checkout, orders and payments are the same code for every theme.
- **The default theme, Aurora, is the original dark design.** A store that never picks one is unchanged.
- Themes are built into the platform (`api/_lib/themes.js` for the list and the allowed settings, `css/style.css` "THEMES" for the styling). They are original designs: nothing is scraped, and **nothing uploaded is ever executed** (theme uploads are deliberately not supported). Every setting is validated against fixed lists on the server (hex colours, a short font list, fixed choices, text only for the announcement).
- **Reset to original look** (button in Themes) puts the store back to Aurora with no customizations and deletes the draft and the previous-theme history. It needs the owner to type `delete` in a dialog, and the server (`POST /api/admin/themes/reset`) refuses without it too. It removes only that store's three theme rows: products, orders, logo, accent colour and homepage text are untouched.
- State per store lives in the existing `settings` table (`theme_published`, `theme_draft`, `theme_previous`), so there is no schema change and tenant isolation is the same as everything else.
- `js/store.js` applies the published theme on every storefront page through `<html data-theme data-mode …>` and CSS variables, and remembers the last theme in `localStorage` to avoid a flash on repeat visits. The owner's preview is the real storefront in an iframe (`name="ys-preview"`) that asks `/api/store?preview=1` for the draft (honoured only for a logged-in admin of the same store) and takes live changes by `postMessage`.
- Because the preview is an iframe, pages may be framed by their **own origin** (`X-Frame-Options: SAMEORIGIN`); no other site can frame them.
- To add a theme: add an entry to `THEMES` in `api/_lib/themes.js` and a `html[data-theme="id"]{…}` block in the THEMES section of `css/style.css`.

## Delete everything in a store
**Admin → Settings → Danger zone → "Delete everything in my store…"** empties a store and starts it again from scratch. It is irreversible, so it has the strongest confirmation in the product:

- a dialog with **live counts** of what will be deleted, and a **backup download** (`GET /api/admin/export`: products, orders and customers as JSON, no password hashes, no photos);
- the owner must type the store's **exact name**, enter their **admin password**, and tick **"I understand this cannot be undone"**. The server (`POST /api/admin/wipe`) enforces all three, plus CSRF, a login, and the rate limit used for logins (so the password can't be brute-forced through it);
- it is **refused while a customer is part-way through paying** (an unpaid hold lasts 5 minutes), and runs as **one transaction** (all or nothing) scoped to that store's `company_id`.

**Deleted:** products, photos, categories, stock and the price/stock logs, orders and payments, saved carts, homepage text and images, logo, accent colour, theme, delivery charges, "notify me" sign-ups. The homepage returns to the starter wording and SKUs restart at `SKU-001`.
**Kept:** the store itself (name, address, domain, setup record), **every login** (the owner's and all customers', so nobody has to register again; saved carts are emptied), and, unless the owner ticks "also disconnect", the payment / delivery / email connections.
**Afterwards the store is as it was when first created:** it is no longer the home page of the site (so the root address is the platform again), the setup wizard is back at its start (the owner dashboard offers "Continue setup"), and the browser is **signed out of that store's admin** (the login itself is kept, so the owner can sign in again) and has forgotten the remembered store. The dialog shows progress, then "Everything has been deleted", then sends the browser to the YouSellUp home page (the site root if the store was the home page, otherwise `/platform.html`). The platform login is separate and stays signed in.
For only the look, use **Themes → Reset to original look** (type `delete`); it leaves everything else alone.

## How tenancy works
| Address | What it is |
|---|---|
| `PLATFORM_DOMAIN` (e.g. `yousellup.com`) | Platform page (`/platform.html`): owner sign-up / log-in, "create a store". |
| `<slug>.PLATFORM_DOMAIN` | One store: its shop, `/login`, `/admin` and `/api/*`. |
| a store's own domain | Same store, if set in admin → Settings (`companies.custom_domain`). |

- **No wildcard DNS yet?** On `*.vercel.app` (or whenever `PLATFORM_DOMAIN` is unset, or `STORE_URL_MODE=path`)
  stores are entered at `https://<platform>/s/<slug>` (and `/s/<slug>/admin`): that remembers the store in a
  cookie and shows it (so the home page shows that store, not the platform, until you leave it). Good for trying things out and small setups; only one store per browser at a time.
  **`/s/exit`** forgets the remembered store and goes back to the platform page; the platform page also offers it, and a store's admin has a **My stores** link back to the platform.
  The platform login (`ys.platform` cookie, `/api/platform/*`) and the store logins (`ys.sid` cookie) are separate sessions, so opening your store does not log you out of the platform.
  For production use wildcard subdomains (`STORE_URL_MODE=subdomain`) or a custom domain per store.
- `api/_lib/tenant.js` maps the request hostname to a `companies` row and keeps it for the rest
  of the request (`companyId()`); there is **no code path that runs a store query without it**.
  Every query in `api/index.js` and `api/_lib/*` filters on `company_id`.
- Uniqueness is per company: the same email, SKU, product slug or category slug can exist in
  several stores. Customers, carts, orders, payments, stock, photos, content and settings are
  all per store. A login cookie only works on the store it was issued for.
- **Store owners** (`platform_owners`) sign up on the platform page and create stores. Creating
  one also creates that store's admin login (same email and password), so the owner logs in at
  `https://<slug>.PLATFORM_DOMAIN/login` and opens `/admin`.
- **Credentials are per store** (admin → Settings): Razorpay key id/secret/webhook secret
  (required to take orders; deliberately no platform-wide fallback), Delhivery token and SMTP login
  (optional; fall back to the platform's `DELHIVERY_TOKEN` / `SMTP_*`). Secrets are AES-256-GCM
  encrypted in `settings` (key from `SECRETS_KEY`) and never sent back to the browser.
- A store's Razorpay webhook URL is its own `https://<its address>/api/razorpay-webhook`.

## Quick start
1. Create a Supabase project → **Connect → Transaction pooler**; put the host and user
   (`postgres.<ref>`) and the DB password in `.env.local` (see `.env.example`).
2. `npm install && set -a; . ./.env.local; set +a; npm run init-db`
   - On a fresh database this creates everything. On a database from the old single-store
     version it **adopts all existing rows into one company** (`LEGACY_STORE_SLUG`, default
     `fresh-fusion`) and keeps that store looking exactly as before. Safe to re-run.
3. Optional demo data: `npm run seed -- demo` (creates the store `demo` with 16 sample products).
4. `npm run dev` (no Vercel CLI needed; or `npm run local` to use it), open `http://localhost:3000` (platform page), sign up and
   create a store, then open `http://<slug>.localhost:3000/admin` (modern browsers resolve `*.localhost`).
   Set `STORE_URL_MODE=path` to use `/s/<slug>` instead.
5. `npm test` runs the end-to-end isolation tests against a **local** Postgres (it refuses remote databases).
6. Deploy: import the GitHub repo in Vercel, add the variables from `.env.example`, set
   `PLATFORM_DOMAIN`, and add **both** the domain and the wildcard `*.PLATFORM_DOMAIN` to the Vercel
   project (wildcards need the domain's DNS on Vercel's nameservers). Each store then works at
   `https://<slug>.PLATFORM_DOMAIN` with no further setup.

Static HTML/CSS/JS storefront plus one Express API (`api/index.js`) running as a Vercel
serverless function, backed by Supabase Postgres.

- Pages: `platform.html` (platform), `index.html`, `product.html` (served at `/products/<slug>`),
  `cart.html`, `checkout.html`, `account.html`, `login.html`, `signup.html`,
  `order-confirmation.html`, `admin.html` (served at `/admin`). `js/store.js` (loaded first on every
  page) asks `/api/store` who the page belongs to, sends the platform address to `/platform.html` and puts
  the store's name wherever a page says "YouSellUp".
- API: everything under `/api/*` (see `vercel.json`); `/api/platform/*` only on the platform address.
- Products, prices, stock and photos live in the database and are managed from each store's `/admin`.

## Environment variables
Set these in Vercel (Project Settings → Environment Variables) and, for local runs, in
`.env.local` (git-ignored). Never commit them.

| Variable | Purpose |
|---|---|
| `SUPABASE_DB_HOST`, `SUPABASE_DB_USER`, `SUPABASE_DB_PASSWORD` | Supabase connection (Connect → Transaction pooler). The password is used as-is, so special characters are fine. Optional: `SUPABASE_DB_PORT` (6543), `SUPABASE_DB_NAME` (postgres). A `localhost` host connects without TLS (local Postgres). |
| `SUPABASE_DB_URL` | Alternative to the three above: a full connection string (password must be URL-encoded). |
| `SESSION_SECRET` | Long random string that signs session cookies. Required on Vercel. |
| `SECRETS_KEY` | Encrypts stores' saved API keys. Defaults to `SESSION_SECRET`; if it changes, saved keys must be re-entered. |
| `PLATFORM_DOMAIN` | The platform's domain (see "How tenancy works"). `localhost` for local development. |
| `STORE_URL_MODE` | `subdomain` or `path` (see above). Default: `path` on `*.vercel.app` or without `PLATFORM_DOMAIN`, otherwise `subdomain`. |
| `MAX_PRODUCTS_PER_STORE` | Product cap per store (default 500). |
| `DEFAULT_STORE_SLUG` | Optional: serve this store for any other host (handy for a single-store deployment or preview URLs). |
| `DELHIVERY_TOKEN`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT` | Optional platform-wide fallbacks for stores that haven't set their own. |

Razorpay keys are **not** environment variables any more; every store enters its own in admin → Settings.

## Database setup
**Use Supabase's _transaction_ pooler (port `6543`), not the session pooler (`5432`) or the direct host.**
- The direct host (`db.<ref>.supabase.co`) is IPv6-only unless you pay for the IPv4 add-on, so it fails from Vercel and from most home networks. Both poolers work over IPv4 at no extra cost (`aws-<n>-<region>.pooler.supabase.com`, user `postgres.<ref>`).
- The session pooler gives each serverless instance its own slot and caps them (15 on the free tier). Under load it answers `EMAXCONNSESSION` and the site starts failing; the transaction pooler shares connections between instances. The app only uses single statements and short transactions, so it is built for it (it was load-tested live with 60 simultaneous requests).
- The app also tolerates the database being briefly unavailable: a dropped connection is logged and reconnected, and the home-page lookup keeps its last answer instead of switching the site to the platform.
```
set -a; . ./.env.local; set +a
npm install
npm run init-db
```
`init-db` is safe to re-run; it creates or updates every table, adds `company_id` everywhere,
swaps global uniqueness for per-company uniqueness, and turns on row-level security so Supabase's
public API can't read any table. **Run it after pulling changes.**

The connection verifies Supabase's certificate against the root CA in
`api/_lib/supabase-ca.js` (valid until April 2031; replace it with Supabase's new root CA before then).

## Admin scripts
```
node scripts/make-admin.js <store-slug> you@example.com [--remove]     # grant / revoke /admin on a store
node scripts/create-admin.js <store-slug> admin@example.com [--reset]  # new admin with a random password
node scripts/reconcile-payments.js                                     # settle paid-but-unconfirmed orders in every store
```

## Admin portal (/admin)
Each store has its own admin at `https://<store address>/admin`. The store owner's login (the email and password used to sign up on the platform) is an admin automatically. Grant others access with
`node scripts/make-admin.js <store-slug> you@example.com` (add `--remove` to take it away).

- **Get started:** a checklist for new stores (product, stock, delivery, payments, branding). A store that isn't set up yet opens here.
- **Site content → Branding:** logo and accent colour, applied across the whole storefront.
- **Settings:** store name, own domain, and the store's Razorpay / Delhivery / SMTP credentials.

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
