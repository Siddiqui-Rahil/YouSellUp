// Adds a demo catalog (placeholder art, stock and categories) to ONE store. Safe to re-run.
// The store is created if it doesn't exist yet.
//   set -a; . ./.env.local; set +a; npm run seed -- <store-slug>      (default: demo)
const fs = require('fs');
const path = require('path');
const { sql } = require('../api/_lib/db');
const { validateSlug } = require('../api/_lib/tenant');

const slugArg = (process.argv[2] || 'demo').toLowerCase();

const CATS = ['Skincare', 'Makeup', 'Fragrance', 'Hair Care'];
const ITEMS = [
  ['Radiance Vitamin C Serum', 'Skincare', 34, '#e8defa', 'A brightening daily serum with 10% vitamin C.', 25],
  ['Cloud Hydrating Cream', 'Skincare', 28, '#f1ebfb', 'Lightweight 48-hour moisture for all skin types.', 30],
  ['Gentle Rose Cleanser', 'Skincare', 19, '#f9d9e6', 'A soft gel cleanser with rose water.', 40],
  ['Hyaluronic Dew Toner', 'Skincare', 22, '#dfe8fb', 'A hydrating mist-toner that preps skin for serum.', 35],
  ['Overnight Lilac Sleeping Mask', 'Skincare', 31, '#e9e4fb', 'Wake up to plump, calm skin. Lavender and ceramides.', 20],
  ['SPF 50 Sheer Sunscreen', 'Skincare', 21, '#fbeedb', 'No white cast, no grease. Daily broad-spectrum protection.', 45],
  ['Lilac Velvet Lip Tint', 'Makeup', 18, '#fbdbe8', 'Buildable colour with a soft velvet finish.', 50],
  ['Petal Glow Highlighter', 'Makeup', 24, '#fde9f1', 'A silky powder for a natural lit-from-within glow.', 20],
  ['Soft Focus Skin Tint', 'Makeup', 29, '#f6e3d5', 'Light, breathable coverage with a satin finish.', 28],
  ['Lash Lift Mascara', 'Makeup', 17, '#d9d2e9', 'Length and curl that lasts all day, smudge-free.', 40],
  ['Rosewood Blush Duo', 'Makeup', 23, '#f7cfdc', 'Two flattering shades in a silky, blendable formula.', 25],
  ['Midnight Bloom Eau de Parfum', 'Fragrance', 62, '#dfe8fb', 'Jasmine, amber and warm musk. 50 ml.', 15],
  ['Soft Musk Body Mist', 'Fragrance', 26, '#e9e4fb', 'A light everyday mist. 100 ml.', 35],
  ['Fresh Fig Roll-On Perfume', 'Fragrance', 20, '#e3ecd9', 'Green fig and cedar in a pocket-sized roller. 10 ml.', 30],
  ['Silk Repair Hair Oil', 'Hair Care', 22, '#fbeedb', 'Smooths frizz and adds shine without weight.', 30],
  ['Lavender Scalp Shampoo', 'Hair Care', 18, '#e8defa', 'Sulphate-free cleanse that soothes the scalp.', 38]
];
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function main() {
  const bad = validateSlug(slugArg);
  if (bad) throw new Error(bad);
  let company = (await sql`SELECT id FROM companies WHERE slug = ${slugArg}`).rows[0];
  if (!company) {
    const name = slugArg.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    company = (await sql`INSERT INTO companies (slug, name) VALUES (${slugArg}, ${name}) RETURNING id`).rows[0];
    console.log(`Created store "${slugArg}".`);
  }
  const cid = company.id;
  const dir = path.join(__dirname, '..', 'media', 'products');
  fs.mkdirSync(dir, { recursive: true });
  const catId = {};
  for (let i = 0; i < CATS.length; i++) {
    const r = await sql`INSERT INTO categories (company_id, name, slug, sort_order) VALUES (${cid}, ${CATS[i]}, ${slugify(CATS[i])}, ${i + 1})
      ON CONFLICT (company_id, slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
    catId[CATS[i]] = r.rows[0].id;
  }
  let n = 0;
  for (const [name, cat, price, bg, desc, qty] of ITEMS) {
    n++;
    const slug = slugify(name);
    const sku = 'FF-' + String(n).padStart(3, '0');
    fs.writeFileSync(path.join(dir, slug + '.svg'),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="${bg}"/><rect x="170" y="90" width="60" height="44" rx="8" fill="#2b2438"/><rect x="135" y="134" width="130" height="190" rx="28" fill="#fff" opacity=".92"/><text x="200" y="232" font-family="Georgia,serif" font-size="16" fill="#7d5fbf" text-anchor="middle">Fresh Fusion</text></svg>`);
    const p = await sql`INSERT INTO products (company_id, sku, slug, product_name, category, price, description, active, sort_order)
      VALUES (${cid}, ${sku}, ${slug}, ${name}, ${cat}, ${price}, ${desc}, true, ${n})
      ON CONFLICT (company_id, slug) DO UPDATE SET product_name = EXCLUDED.product_name, price = EXCLUDED.price RETURNING id`;
    const id = p.rows[0].id;
    await sql`INSERT INTO inventory (company_id, product_id, product_name, product_slug, quantity) VALUES (${cid}, ${sku}, ${name}, ${slug}, ${qty})
      ON CONFLICT (company_id, product_id) DO NOTHING`;
    if (!(await sql`SELECT 1 FROM product_images WHERE company_id = ${cid} AND product_id = ${id}`).rows[0]) {
      await sql`INSERT INTO product_images (company_id, product_id, url, position) VALUES (${cid}, ${id}, ${'/media/products/' + slug + '.svg'}, 0)`;
    }
    await sql`INSERT INTO product_categories (company_id, product_id, category_id) VALUES (${cid}, ${id}, ${catId[cat]}) ON CONFLICT DO NOTHING`;
  }
  console.log(`Seeded ${ITEMS.length} products in ${CATS.length} categories into store "${slugArg}".`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
