// Ready-made sample products, so a new store can see how it looks with products in it.
// Their pictures live in /media/samples, which is also how they are recognised again for one-click removal.
const SAMPLES = [
  { name: 'Ceramic Coffee Mug', price: 499, cat: 'Home', file: 'ceramic-coffee-mug', text: 'A sturdy 300 ml ceramic mug with a comfortable handle. Dishwasher safe.' },
  { name: 'Soy Wax Candle', price: 699, cat: 'Home', file: 'soy-wax-candle', text: 'A hand-poured soy candle with a soft, calming scent. Burns for about 40 hours.' },
  { name: 'Steel Water Bottle', price: 649, cat: 'Home', file: 'steel-water-bottle', text: 'Keeps drinks cold for 24 hours or hot for 12. Leak-proof lid, 750 ml.' },
  { name: 'Desk Plant', price: 549, cat: 'Home', file: 'desk-plant', text: 'A low-maintenance plant in a simple pot. Brightens any desk or shelf.' },
  { name: 'Classic Cotton Tee', price: 799, cat: 'Fashion', file: 'classic-cotton-tee', text: 'A soft everyday t-shirt in 100% cotton with a relaxed fit.' },
  { name: 'Canvas Tote Bag', price: 899, cat: 'Fashion', file: 'canvas-tote-bag', text: 'A roomy tote in thick canvas with an inner pocket. Carries groceries, books or a laptop.' },
  { name: 'Leather Wallet', price: 1299, cat: 'Accessories', file: 'leather-wallet', text: 'A slim wallet in soft leather with six card slots and a coin pocket.' },
  { name: 'Wireless Earbuds', price: 1999, cat: 'Accessories', file: 'wireless-earbuds', text: 'Bluetooth earbuds with clear sound and a charging case. Up to 20 hours of play time.' }
];

const slugify = (name) => name.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'item';

// Sample products of a store (those whose only pictures are sample pictures). `run` is a tx or a query-tag function.
async function sampleRows(sql, cid) {
  return (await sql`SELECT DISTINCT p.id, p.sku FROM products p JOIN product_images i ON i.product_id = p.id
    WHERE p.company_id = ${cid} AND i.url LIKE '/media/samples/%'
      AND NOT EXISTS (SELECT 1 FROM product_images o WHERE o.product_id = p.id AND (o.url IS NULL OR o.url NOT LIKE '/media/samples/%'))`).rows;
}

// Adds the samples to store `cid` inside transaction `tx`. Returns how many were added.
async function addSamples(tx, cid) {
  const free = async (table, base) => {
    let slug = base;
    const taken = async (v) => (table === 'products'
      ? await tx`SELECT 1 FROM products WHERE company_id = ${cid} AND slug = ${v}`
      : await tx`SELECT 1 FROM categories WHERE company_id = ${cid} AND slug = ${v}`).rows[0];
    for (let n = 2; await taken(slug); n++) slug = `${base}-${n}`;
    return slug;
  };
  const catIds = {};
  for (const name of [...new Set(SAMPLES.map((x) => x.cat))]) {
    const found = (await tx`SELECT id FROM categories WHERE company_id = ${cid} AND lower(name) = lower(${name})`).rows[0];
    catIds[name] = found ? found.id : (await tx`INSERT INTO categories (company_id, name, slug, sort_order)
      VALUES (${cid}, ${name}, ${await free('categories', slugify(name))}, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories WHERE company_id = ${cid})) RETURNING id`).rows[0].id;
  }
  let n = (await tx`SELECT COALESCE(MAX(substring(sku from '([0-9]+)$')::int), 0) AS n FROM products WHERE company_id = ${cid} AND sku ~ '-[0-9]+$'`).rows[0].n;
  let top = (await tx`SELECT COALESCE(MIN(sort_order), 1) - 1 AS n FROM products WHERE company_id = ${cid}`).rows[0].n - SAMPLES.length;
  for (const x of SAMPLES) {
    const slug = await free('products', slugify(x.name)), sku = 'SKU-' + String(++n).padStart(3, '0');
    const row = (await tx`INSERT INTO products (company_id, product_name, slug, sku, link, price, description, active, sort_order, category)
      VALUES (${cid}, ${x.name}, ${slug}, ${sku}, ${'/products/' + slug + '.html'}, ${x.price}, ${x.text}, true, ${top++}, ${x.cat}) RETURNING id`).rows[0];
    await tx`INSERT INTO inventory (company_id, product_id, product_name, product_slug, quantity) VALUES (${cid}, ${sku}, ${x.name}, ${slug}, 25)`;
    await tx`INSERT INTO product_images (company_id, product_id, url, position) VALUES (${cid}, ${row.id}, ${'/media/samples/' + x.file + '.svg'}, 0)`;
    await tx`INSERT INTO product_categories (company_id, product_id, category_id) VALUES (${cid}, ${row.id}, ${catIds[x.cat]})`;
  }
  return SAMPLES.length;
}

module.exports = { SAMPLES, sampleRows, addSamples };
