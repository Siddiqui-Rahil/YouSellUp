// Adds a starter catalog (placeholder art, stock and categories). Safe to re-run.
//   set -a; . ./.env.local; set +a; npm run seed
const fs = require('fs');
const path = require('path');
const { sql } = require('../api/_lib/db');

const CATS = ['Skincare', 'Makeup', 'Fragrance', 'Hair Care'];
const ITEMS = [
  ['Radiance Vitamin C Serum', 'Skincare', 34, '#e8defa', 'A brightening daily serum with 10% vitamin C.', 25],
  ['Cloud Hydrating Cream', 'Skincare', 28, '#f1ebfb', 'Lightweight 48-hour moisture for all skin types.', 30],
  ['Gentle Rose Cleanser', 'Skincare', 19, '#f9d9e6', 'A soft gel cleanser with rose water.', 40],
  ['Lilac Velvet Lip Tint', 'Makeup', 18, '#fbdbe8', 'Buildable colour with a soft velvet finish.', 50],
  ['Petal Glow Highlighter', 'Makeup', 24, '#fde9f1', 'A silky powder for a natural lit-from-within glow.', 20],
  ['Midnight Bloom Eau de Parfum', 'Fragrance', 62, '#dfe8fb', 'Jasmine, amber and warm musk. 50 ml.', 15],
  ['Soft Musk Body Mist', 'Fragrance', 26, '#e9e4fb', 'A light everyday mist. 100 ml.', 35],
  ['Silk Repair Hair Oil', 'Hair Care', 22, '#fbeedb', 'Smooths frizz and adds shine without weight.', 30]
];
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function main() {
  const dir = path.join(__dirname, '..', 'media', 'products');
  fs.mkdirSync(dir, { recursive: true });
  const catId = {};
  for (let i = 0; i < CATS.length; i++) {
    const r = await sql`INSERT INTO categories (name, slug, sort_order) VALUES (${CATS[i]}, ${slugify(CATS[i])}, ${i + 1})
      ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
    catId[CATS[i]] = r.rows[0].id;
  }
  let n = 0;
  for (const [name, cat, price, bg, desc, qty] of ITEMS) {
    n++;
    const slug = slugify(name);
    const sku = 'FF-' + String(n).padStart(3, '0');
    fs.writeFileSync(path.join(dir, slug + '.svg'),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="${bg}"/><rect x="170" y="90" width="60" height="44" rx="8" fill="#2b2438"/><rect x="135" y="134" width="130" height="190" rx="28" fill="#fff" opacity=".92"/><text x="200" y="232" font-family="Georgia,serif" font-size="16" fill="#7d5fbf" text-anchor="middle">Fresh Fusion</text></svg>`);
    const p = await sql`INSERT INTO products (sku, slug, product_name, category, price, description, active, sort_order)
      VALUES (${sku}, ${slug}, ${name}, ${cat}, ${price}, ${desc}, true, ${n})
      ON CONFLICT (slug) DO UPDATE SET product_name = EXCLUDED.product_name, price = EXCLUDED.price RETURNING id`;
    const id = p.rows[0].id;
    await sql`INSERT INTO inventory (product_id, product_name, product_slug, quantity) VALUES (${sku}, ${name}, ${slug}, ${qty})
      ON CONFLICT (product_id) DO NOTHING`;
    if (!(await sql`SELECT 1 FROM product_images WHERE product_id = ${id}`).rows[0]) {
      await sql`INSERT INTO product_images (product_id, url, position) VALUES (${id}, ${'/media/products/' + slug + '.svg'}, 0)`;
    }
    await sql`INSERT INTO product_categories (product_id, category_id) VALUES (${id}, ${catId[cat]}) ON CONFLICT DO NOTHING`;
  }
  console.log(`Seeded ${ITEMS.length} products in ${CATS.length} categories.`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
