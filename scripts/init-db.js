// Sets up (or upgrades) the database for the multi-tenant platform: every store
// shares these tables, told apart by a company_id column.
//
// Usage:
//   set -a; . ./.env.local; set +a; npm run init-db
//
// Safe to run more than once. On a database that already holds a single-store
// install it adopts all existing rows into one company (LEGACY_STORE_SLUG /
// LEGACY_STORE_NAME, default "fresh-fusion" / "Fresh Fusion") instead of losing them.
const { sql } = require('../api/_lib/db');

// One-time: turn the free-text "category" typed on each product (e.g.
// "Skincare, Makeup") into real categories. Only runs while there are none.
async function seedCategories() {
  if ((await sql`SELECT 1 FROM categories LIMIT 1`).rows[0]) return;
  const { rows } = await sql`SELECT id, category FROM products WHERE category IS NOT NULL AND trim(category) <> ''`;

  const alias = {};
  const tokensOf = (text) => text.split(',').map((t) => t.trim()).filter(Boolean);
  const keyOf = (t) => alias[t.toLowerCase()] || t.toLowerCase();

  const all = new Set(rows.flatMap((r) => tokensOf(r.category).map(keyOf)));
  // "serums" and "serum" are the same thing when both are in use.
  const canon = (key) => (key.endsWith('s') && !key.endsWith('ss') && all.has(key.slice(0, -1)) ? key.slice(0, -1) : key);

  const byKey = new Map(); // key -> { name, productIds }
  for (const r of rows) {
    for (const token of tokensOf(r.category)) {
      const key = canon(keyOf(token));
      if (!byKey.has(key)) byKey.set(key, { name: key.charAt(0).toUpperCase() + key.slice(1), ids: new Set() });
      byKey.get(key).ids.add(r.id);
    }
  }
  // Most-used first, then A–Z.
  const ordered = [...byKey.entries()].sort((a, b) => b[1].ids.size - a[1].ids.size || a[0].localeCompare(b[0]));
  let rank = 1;
  for (const [key, cat] of ordered) {
    const slug = key.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'category';
    const made = await sql`INSERT INTO categories (name, slug, sort_order) VALUES (${cat.name}, ${slug}, ${rank++}) ON CONFLICT (slug) DO NOTHING RETURNING id`;
    if (!made.rows[0]) continue;
    for (const productId of cat.ids) {
      await sql`INSERT INTO product_categories (product_id, category_id) VALUES (${productId}, ${made.rows[0].id}) ON CONFLICT DO NOTHING`;
    }
  }
  console.log(`Seeded ${ordered.length} categories from the existing product categories.`);
}

const TENANT_TABLES = ['users', 'products', 'orders', 'payments', 'inventory', 'categories', 'product_categories',
  'product_images', 'price_log', 'inventory_log', 'notify_requests', 'site_content', 'settings', 'auth_attempts',
  'onboarding_state'];

// The homepage wording the single-store site had built into its HTML. The pages
// are neutral now, so an adopted store gets these as saved content and looks
// exactly as before (only for keys the owner hadn't already edited).
const LEGACY_CONTENT = {
  hero_title: 'Glow, naturally',
  hero_subtitle: 'Clean, cruelty-free skincare and cosmetics.',
  hero_button: 'Shop the Collection',
  story_title: 'Our Story',
  story_text: 'Fresh Fusion started with a simple idea: beauty should be gentle on skin and kind to the planet. Every formula is plant-based, cruelty-free and made in small batches, so it feels as good as it looks.',
  story_button: 'Discover More',
  shop_title: 'Shop Our Collection',
  shop_subtitle: 'Our best-loved skincare, makeup and fragrance, made with clean, skin-loving ingredients.',
  contact_title: 'Get in Touch',
  contact_text: "Have a question about an order, a shade or an ingredient? Reach out — we'd love to hear from you.",
  contact_email: 'hello@freshfusion.store',
  contact_instagram: 'freshfusion',
  footer_text: '© 2026 Fresh Fusion. All rights reserved.'
};

const exists = async (q) => !!(await sql([q])).rows[0];

// Iteration 1 (guided onboarding). Everything here is additive: no existing column is
// changed or dropped, so it is safe on a live database and safe to re-run.
async function onboardingSchema() {
  const hasColumn = (table, col) => exists(`SELECT 1 FROM information_schema.columns WHERE table_name = '${table}' AND column_name = '${col}'`);
  const fresh = {
    published: !(await hasColumn('companies', 'published_at')),
    verified: !(await hasColumn('platform_owners', 'email_verified_at'))
  };

  // Where each store is in the setup wizard (one row per store being set up).
  await sql`
    CREATE TABLE IF NOT EXISTS onboarding_state (
      company_id INTEGER PRIMARY KEY,
      step INTEGER NOT NULL DEFAULT 1,
      template TEXT,
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      completed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;

  await sql`ALTER TABLE companies ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ`;
  await sql`ALTER TABLE companies ADD COLUMN IF NOT EXISTS domain_status TEXT NOT NULL DEFAULT 'none'`;  // none | pending | active
  await sql`ALTER TABLE companies ADD COLUMN IF NOT EXISTS domain_verified_at TIMESTAMPTZ`;
  // The store shown at the home page of the site (at most one: the unique index allows a single TRUE).
  await sql`ALTER TABLE companies ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT false`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS companies_one_home_page_idx ON companies ((is_primary)) WHERE is_primary`;
  await sql`ALTER TABLE platform_owners ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS is_sample BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_mode TEXT NOT NULL DEFAULT 'razorpay'`; // razorpay | whatsapp
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS source TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_source TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_medium TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS utm_campaign TEXT`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS instagram TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS guest_instagram TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS details_edited_at TIMESTAMPTZ`;

  // One-off, only the run that adds the column: stores that already existed are live, and
  // owners that already existed predate email verification, so neither should be locked out.
  if (fresh.published) await sql`UPDATE companies SET published_at = created_at WHERE status = 'active' AND published_at IS NULL`;
  if (fresh.verified) await sql`UPDATE platform_owners SET email_verified_at = created_at WHERE email_verified_at IS NULL`;

  // Email verification and password-reset links for store owners. Only a hash of the
  // token is stored. (Platform-level, so no company_id.)
  await sql`
    CREATE TABLE IF NOT EXISTS owner_tokens (
      id BIGSERIAL PRIMARY KEY,
      owner_id INTEGER NOT NULL REFERENCES platform_owners(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,              -- 'verify' | 'reset'
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS owner_tokens_owner_idx ON owner_tokens (owner_id, kind)`;
}

// Adds company_id to every table, adopts pre-existing rows into one company,
// and swaps the old "unique across the whole database" rules (one email, one
// slug, one SKU …) for "unique within a company".
async function tenancy() {
  await sql`
    CREATE TABLE IF NOT EXISTS platform_owners (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS companies (
      id SERIAL PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      custom_domain TEXT UNIQUE,
      owner_id INTEGER REFERENCES platform_owners(id),
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS companies_owner_idx ON companies (owner_id)`;

  await onboardingSchema();

  for (const t of TENANT_TABLES) await sql([`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS company_id INTEGER`]);

  // Rows from before multi-tenancy belong to one company.
  let orphans = 0;
  for (const t of TENANT_TABLES) orphans += (await sql([`SELECT count(*)::int AS n FROM ${t} WHERE company_id IS NULL`])).rows[0].n;
  if (orphans > 0) {
    const slug = process.env.LEGACY_STORE_SLUG || 'fresh-fusion';
    const name = process.env.LEGACY_STORE_NAME || 'Fresh Fusion';
    let company = (await sql`SELECT id FROM companies WHERE slug = ${slug}`).rows[0];
    if (!company) {
      // The old store's admin becomes its platform owner (same login).
      const admin = (await sql`SELECT name, email, password_hash FROM users WHERE is_admin AND company_id IS NULL ORDER BY id LIMIT 1`).rows[0];
      let ownerId = null;
      if (admin) {
        ownerId = (await sql`INSERT INTO platform_owners (name, email, password_hash) VALUES (${admin.name}, ${admin.email}, ${admin.password_hash})
                             ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`).rows[0].id;
      }
      company = (await sql`INSERT INTO companies (slug, name, owner_id) VALUES (${slug}, ${name}, ${ownerId}) RETURNING id`).rows[0];
    }
    for (const t of TENANT_TABLES) await sql([`UPDATE ${t} SET company_id = ${Number(company.id)} WHERE company_id IS NULL`]);
    for (const [key, value] of Object.entries(LEGACY_CONTENT)) {
      // (NOT EXISTS rather than ON CONFLICT: the primary key is only swapped to (company_id, key) further down)
      await sql`INSERT INTO site_content (company_id, key, value) SELECT ${company.id}::int, ${key}::text, ${value}::text
                WHERE NOT EXISTS (SELECT 1 FROM site_content WHERE company_id = ${company.id}::int AND key = ${key}::text)`;
    }
    console.log(`Adopted ${orphans} existing row(s) into the store "${slug}" (company ${company.id}).`);
  }

  for (const t of TENANT_TABLES) {
    await sql([`ALTER TABLE ${t} ALTER COLUMN company_id SET NOT NULL`]);
    if (!(await exists(`SELECT 1 FROM pg_constraint WHERE conname = '${t}_company_fk'`))) {
      await sql([`ALTER TABLE ${t} ADD CONSTRAINT ${t}_company_fk FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE`]);
    }
    await sql([`CREATE INDEX IF NOT EXISTS ${t}_company_idx ON ${t} (company_id)`]);
  }

  // Uniqueness is per company now.
  await sql`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS users_company_email_key ON users (company_id, email)`;
  await sql`ALTER TABLE products DROP CONSTRAINT IF EXISTS products_sku_key`;
  await sql`ALTER TABLE products DROP CONSTRAINT IF EXISTS products_slug_key`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS products_company_sku_key ON products (company_id, sku)`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS products_company_slug_key ON products (company_id, slug)`;
  await sql`ALTER TABLE categories DROP CONSTRAINT IF EXISTS categories_slug_key`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS categories_company_slug_key ON categories (company_id, slug)`;
  await sql`ALTER TABLE notify_requests DROP CONSTRAINT IF EXISTS notify_requests_email_product_sku_key`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS notify_requests_company_key ON notify_requests (company_id, email, product_sku)`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS companies_custom_domain_lower_key ON companies (lower(custom_domain)) WHERE custom_domain IS NOT NULL`;
  for (const [table, key] of [['inventory', 'product_id'], ['site_content', 'key'], ['settings', 'key']]) {
    const def = (await sql([`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = '${table}_pkey'`])).rows[0];
    if (def && !def.d.includes('company_id')) {
      await sql([`ALTER TABLE ${table} DROP CONSTRAINT ${table}_pkey`]);
      await sql([`ALTER TABLE ${table} ADD PRIMARY KEY (company_id, ${key})`]);
    }
  }

  // Indexes for the per-store lookups every page makes.
  await sql`CREATE INDEX IF NOT EXISTS products_company_active_idx ON products (company_id, active, sort_order)`;
  await sql`CREATE INDEX IF NOT EXISTS orders_company_status_idx ON orders (company_id, status, created_at)`;
  await sql`CREATE INDEX IF NOT EXISTS product_images_company_product_idx ON product_images (company_id, product_id, position)`;
  await sql`CREATE INDEX IF NOT EXISTS auth_attempts_company_email_idx ON auth_attempts (company_id, email, created_at)`;
  await sql`CREATE INDEX IF NOT EXISTS orders_company_source_idx ON orders (company_id, utm_source)`;
  await sql`CREATE INDEX IF NOT EXISTS products_company_sample_idx ON products (company_id) WHERE is_sample`;
}

async function main() {
  // Only the very first run on a pre-multi-tenant database may seed categories
  // from the old free-text column (it can't know which store to use afterwards).
  const legacy = !(await exists(`SELECT 1 FROM information_schema.columns WHERE table_name = 'products' AND column_name = 'company_id'`))
    && (await exists(`SELECT 1 FROM information_schema.tables WHERE table_name = 'categories'`));
  // The catalog. Everything the storefront shows about a product lives here.
  await sql`
    CREATE TABLE IF NOT EXISTS products (
      id BIGSERIAL PRIMARY KEY,
      sku TEXT UNIQUE,
      slug TEXT UNIQUE NOT NULL,
      product_name TEXT NOT NULL,
      link TEXT,
      category TEXT,
      colour TEXT,
      product_group TEXT,
      price NUMERIC(10,2),
      description TEXT,
      active BOOLEAN NOT NULL DEFAULT true,
      sort_order INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      address TEXT,
      cart TEXT NOT NULL DEFAULT '[]',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS sessions (
      sid TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      expires TIMESTAMPTZ NOT NULL
    );
  `;

  await sql`CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires)`;

  await sql`
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      items TEXT NOT NULL,
      total INTEGER NOT NULL,
      address TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'placed',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;

  // Guest checkout: an order doesn't need an account. Guest orders have a
  // NULL user_id and carry the buyer's contact details instead.
  await sql`ALTER TABLE orders ALTER COLUMN user_id DROP NOT NULL`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS guest_name TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS guest_email TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS phone TEXT`;

  // Razorpay payment tracking. Orders start as 'awaiting_payment' (stock is
  // held), become 'paid' once the payment signature is verified, and are
  // 'cancelled'/'expired' if the buyer never pays.
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS orders_razorpay_order_id_key ON orders (razorpay_order_id)`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_signature TEXT`;
  // Buyer's address, used to cap unpaid checkouts per visitor (stock hoarding).
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS ip TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ`;

  // Fulfilment, set from the Orders tab in /admin. Kept separate from `status`
  // (which tracks the payment): a paid order is unfulfilled until it's shipped.
  // Used by the lapsed-payment sweep (api/index.js → sweepStale).
  await sql`CREATE INDEX IF NOT EXISTS orders_status_created_idx ON orders (status, created_at)`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfilled BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfilled_at TIMESTAMPTZ`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfilled_by TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS courier TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_number TEXT`;
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfillment_note TEXT`;
  await sql`CREATE INDEX IF NOT EXISTS orders_fulfilled_idx ON orders (fulfilled, created_at DESC)`;

  // Every payment, one row each, linked to its order. Amounts are in paise.
  await sql`
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id),
      razorpay_order_id TEXT NOT NULL,
      razorpay_payment_id TEXT NOT NULL UNIQUE,
      razorpay_signature TEXT,
      amount NUMERIC(10,2) NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      status TEXT NOT NULL,
      method TEXT,
      source TEXT NOT NULL,
      details JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments (order_id)`;

  // Money is stored in rupees with 2 decimals (Razorpay itself works in paise;
  // the code converts). Tables created earlier stored paise / whole rupees.
  await sql`
    DO $$ BEGIN
      IF (SELECT data_type FROM information_schema.columns
          WHERE table_name = 'payments' AND column_name = 'amount') = 'integer' THEN
        ALTER TABLE payments ALTER COLUMN amount TYPE NUMERIC(10,2) USING amount / 100.0;
      END IF;
    END $$;
  `;
  await sql`ALTER TABLE orders ALTER COLUMN total TYPE NUMERIC(10,2)`;

  // Delivery charge added to an order (orders.total is what the customer paid:
  // items + this). Orders placed before delivery charges existed have 0.
  await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping NUMERIC(10,2) NOT NULL DEFAULT 0`;

  await sql`
    CREATE TABLE IF NOT EXISTS inventory (
      product_id TEXT PRIMARY KEY,
      product_name TEXT NOT NULL,
      product_slug TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;

  // Stock held for payments that are still in progress. Available stock is
  // quantity - reserved; quantity only drops once the payment completes.
  await sql`ALTER TABLE inventory ADD COLUMN IF NOT EXISTS reserved INTEGER NOT NULL DEFAULT 0`;
  await sql`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_reserved_nonneg') THEN
        ALTER TABLE inventory ADD CONSTRAINT inventory_reserved_nonneg CHECK (reserved >= 0);
      END IF;
    END $$;
  `;


  // ---- Admin portal / data-driven catalog ----
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT false`;

  // The storefront reads everything about a product from here.
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS size TEXT`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS price NUMERIC(10,2)`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT`;
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true`;

  // Position in the shop grid (lower = earlier), set from /admin. Products that
  // don't have one yet get their current order: in-stock first, then by SKU.
  await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS sort_order INTEGER`;
  await sql`
    UPDATE products p SET sort_order = r.rn
    FROM (
      SELECT p2.id, ROW_NUMBER() OVER (
               ORDER BY (p2.active AND COALESCE(i.quantity, 0) - COALESCE(i.reserved, 0) > 0) DESC, p2.sku
             ) AS rn
      FROM products p2 LEFT JOIN inventory i ON i.product_id = p2.sku
      WHERE p2.sort_order IS NULL
    ) r
    WHERE p.id = r.id AND p.sort_order IS NULL
  `;

  // Product photos: either a path to a file on the site (url) or an uploaded
  // image stored right here (data). position orders the gallery.
  await sql`
    CREATE TABLE IF NOT EXISTS product_images (
      id SERIAL PRIMARY KEY,
      product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      url TEXT,
      data BYTEA,
      content_type TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK (url IS NOT NULL OR data IS NOT NULL)
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS product_images_product_idx ON product_images (product_id, position)`;

  // Categories shown as filters in the shop. A product can be in several of them
  // (Skincare + Gift Sets …), so it's a many-to-many link rather than one column.
  await sql`
    CREATE TABLE IF NOT EXISTS categories (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      active BOOLEAN NOT NULL DEFAULT true,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS product_categories (
      product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      PRIMARY KEY (product_id, category_id)
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS product_categories_category_idx ON product_categories (category_id)`;
  if (legacy) await seedCategories();

  // Every price change made from the admin portal (old -> new, who, when).
  await sql`
    CREATE TABLE IF NOT EXISTS price_log (
      id SERIAL PRIMARY KEY,
      product_id TEXT NOT NULL,
      old_price NUMERIC(10,2),
      new_price NUMERIC(10,2) NOT NULL,
      note TEXT,
      admin_email TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;

  // Every stock change made from the admin portal.
  await sql`
    CREATE TABLE IF NOT EXISTS inventory_log (
      id SERIAL PRIMARY KEY,
      product_id TEXT NOT NULL,
      change INTEGER NOT NULL,
      quantity_after INTEGER NOT NULL,
      note TEXT,
      admin_email TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;

  // "Notify me" sign-ups from sold-out product pages. One row per email per
  // product; notified_at is for you to fill in once you've emailed them.
  await sql`
    CREATE TABLE IF NOT EXISTS notify_requests (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL,
      product_sku TEXT NOT NULL,
      product_name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      notified_at TIMESTAMPTZ,
      UNIQUE (email, product_sku)
    );
  `;

  // Homepage text/images edited from /admin → Site content. Only changed
  // fields have a row; the HTML supplies the defaults.
  await sql`
    CREATE TABLE IF NOT EXISTS site_content (
      key TEXT PRIMARY KEY,
      value TEXT,
      image_data BYTEA,
      content_type TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;

  // Small admin-editable settings (currently the two delivery charges).
  await sql`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;

  // Failed logins, for a throttle that works across serverless instances
  // (the in-memory rate limiter resets on every cold start).
  await sql`
    CREATE TABLE IF NOT EXISTS auth_attempts (
      id BIGSERIAL PRIMARY KEY,
      email TEXT NOT NULL,
      ip TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS auth_attempts_email_idx ON auth_attempts (email, created_at)`;
  await sql`CREATE INDEX IF NOT EXISTS auth_attempts_ip_idx ON auth_attempts (ip, created_at)`;

  // Last, once every table exists: make them multi-tenant.
  await tenancy();

  // These tables are only ever accessed server-side with the database
  // password. Enabling RLS (with no policies) blocks Supabase's public
  // anon/authenticated API roles from reading users or password hashes.
  // As a second layer, also revoke the default grants Supabase gives those
  // roles, so access stays blocked even if someone later adds a loose policy.
  const all = await sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
  for (const { tablename: t } of all.rows) {
    await sql([`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY`]);
    await sql([`REVOKE ALL ON TABLE "${t}" FROM anon, authenticated`]);
  }
  // Tables created in future start locked too.
  await sql([`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated`]);
  await sql([`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated`]);

  console.log('Database ready (multi-tenant: every table is scoped by company_id).');
  process.exit(0);
}

main().catch((err) => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});
