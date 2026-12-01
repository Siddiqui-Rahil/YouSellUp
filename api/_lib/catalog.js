// The product catalog, read from the database (products + product_images +
// inventory). This replaced an old hard-coded product list, so prices,
// stock and photos can be changed from the /admin portal.
const { query } = require('./db');
const { companyId } = require('./tenant');

// Fixed SQL (no user input): the product row, its first photo and its stock.
const SELECT_PRODUCT = `
  SELECT p.*,
         (SELECT COALESCE(pi.url, '/api/images/' || pi.id) FROM product_images pi
           WHERE pi.product_id = p.id ORDER BY pi.position, pi.id LIMIT 1) AS image,
         COALESCE(i.quantity, 0) AS quantity,
         COALESCE(i.reserved, 0) AS reserved,
         COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'slug', c.slug, 'active', c.active)
                                   ORDER BY c.sort_order, c.id)
                     FROM product_categories pc JOIN categories c ON c.id = pc.category_id
                    WHERE pc.product_id = p.id), '[]'::json) AS categories
  FROM products p LEFT JOIN inventory i ON i.product_id = p.sku AND i.company_id = p.company_id
`;
// Every read is limited to the current store. $1 is always the company id.

function shape(r) {
  return {
    id: Number(r.id),
    sku: r.sku,
    slug: r.slug,
    name: r.product_name,
    price: r.price == null ? null : Number(r.price),
    description: r.description || '',
    category: r.category, // legacy text copy of the category names
    categories: r.categories, // [{ id, name, slug, active }] — a product can be in several
    colour: r.colour,
    size: r.size,
    group: r.product_group,
    active: r.active,
    image: r.image,
    quantity: r.quantity,
    reserved: r.reserved,
    // What a customer can buy right now (0 for a hidden product).
    available: r.active ? Math.max(r.quantity - r.reserved, 0) : 0
  };
}

// One product on sale, by SKU (e.g. 'FF-018'). null if unknown or hidden.
async function getProduct(sku) {
  if (typeof sku !== 'string') return null;
  const { rows } = await query(`${SELECT_PRODUCT} WHERE p.company_id = $1 AND p.sku = $2 AND p.active`, [companyId(), sku]);
  return rows[0] ? shape(rows[0]) : null;
}

// Several products on sale at once → Map(sku → product).
async function getProducts(skus) {
  const unique = [...new Set(skus.filter((s) => typeof s === 'string'))];
  if (!unique.length) return new Map();
  const { rows } = await query(`${SELECT_PRODUCT} WHERE p.company_id = $1 AND p.sku = ANY($2) AND p.active`, [companyId(), unique]);
  return new Map(rows.map((r) => [r.sku, shape(r)]));
}

// One product on sale, by slug (for its page).
async function getProductBySlug(slug) {
  const { rows } = await query(`${SELECT_PRODUCT} WHERE p.company_id = $1 AND p.slug = $2 AND p.active`, [companyId(), slug]);
  return rows[0] ? shape(rows[0]) : null;
}

// Everything on sale, in the order set from /admin (the shop grid).
async function listCatalog() {
  const { rows } = await query(`${SELECT_PRODUCT} WHERE p.company_id = $1 AND p.active AND p.sku IS NOT NULL ORDER BY p.sort_order NULLS LAST, p.sku`, [companyId()]);
  return rows.map(shape);
}

// Everything, including hidden products (admin portal).
async function listAll() {
  const { rows } = await query(`${SELECT_PRODUCT} WHERE p.company_id = $1 ORDER BY p.sort_order NULLS LAST, p.sku NULLS LAST, p.id`, [companyId()]);
  return rows.map(shape);
}

module.exports = { getProduct, getProducts, getProductBySlug, listCatalog, listAll };
