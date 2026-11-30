// One-time setup script: creates the users/sessions/orders/inventory tables
// in your Supabase Postgres database.
//
// Usage:
//   SUPABASE_DB_URL="postgresql://postgres.xxx:PASSWORD@aws-0-REGION.pooler.supabase.com:6543/postgres" npm run init-db
//
// Safe to run more than once — every statement is IF NOT EXISTS.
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

async function main() {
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

  // Variants: selectable options of one product (e.g. 100 ml / 200 ml, or shades),
  // each with its own SKU, stock (an inventory row keyed by the variant's SKU)
  // and optionally its own price. A NULL price means "same as the product".
  await sql`
    CREATE TABLE IF NOT EXISTS product_variants (
      id BIGSERIAL PRIMARY KEY,
      product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      sku TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      price NUMERIC(10,2),
      active BOOLEAN NOT NULL DEFAULT true,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  await sql`CREATE INDEX IF NOT EXISTS product_variants_product_idx ON product_variants (product_id, sort_order)`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS product_variants_label_key ON product_variants (product_id, lower(label))`;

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
  await seedCategories();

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

  console.log('Tables ready: users, sessions, orders, payments, inventory.');
  process.exit(0);
}

main().catch((err) => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});
