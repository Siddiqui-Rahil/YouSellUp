// The product catalog, read from the database (products + product_variants +
// product_images + inventory). This replaced an old hard-coded product list, so
// prices, stock and photos can be changed from the /admin portal.
//
// Variants: a product can have selectable options (sizes, shades …). Each
// variant has its own SKU and its own inventory row, and that variant SKU is
// what goes in the cart and on orders — so getProduct()/getProducts() below
// resolve either kind of SKU into one "thing you can buy". A product that has
// variants is not sold under its own SKU.
const { query } = require('./db');

// Fixed SQL (no user input): the product row, its first photo, its stock and its variants.
const SELECT_PRODUCT = `
  SELECT p.*,
         (SELECT COALESCE(pi.url, '/api/images/' || pi.id) FROM product_images pi
           WHERE pi.product_id = p.id ORDER BY pi.position, pi.id LIMIT 1) AS image,
         COALESCE(i.quantity, 0) AS quantity,
         COALESCE(i.reserved, 0) AS reserved,
         COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'slug', c.slug, 'active', c.active)
                                   ORDER BY c.sort_order, c.id)
                     FROM product_categories pc JOIN categories c ON c.id = pc.category_id
                    WHERE pc.product_id = p.id), '[]'::json) AS categories,
         COALESCE((SELECT json_agg(json_build_object('id', v.id, 'sku', v.sku, 'label', v.label, 'price', v.price,
                                                     'active', v.active,
                                                     'quantity', COALESCE(vi.quantity, 0), 'reserved', COALESCE(vi.reserved, 0))
                                   ORDER BY v.sort_order, v.id)
                     FROM product_variants v LEFT JOIN inventory vi ON vi.product_id = v.sku
                    WHERE v.product_id = p.id), '[]'::json) AS variants
  FROM products p LEFT JOIN inventory i ON i.product_id = p.sku
`;

function shapeVariant(v, r) {
  const quantity = Number(v.quantity);
  const reserved = Number(v.reserved);
  return {
    id: Number(v.id),
    sku: v.sku,
    label: v.label,
    ownPrice: v.price == null ? null : Number(v.price), // null = same as the product's price
    price: v.price == null ? (r.price == null ? null : Number(r.price)) : Number(v.price),
    active: v.active,
    quantity,
    reserved,
    // What a customer can buy right now (0 if the variant or the product is hidden).
    available: r.active && v.active ? Math.max(quantity - reserved, 0) : 0
  };
}

function shape(r) {
  const variants = (r.variants || []).map((v) => shapeVariant(v, r));
  const hasVariants = variants.length > 0;
  const live = variants.filter((v) => v.active);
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
    variants,
    hasVariants,
    // What a customer can buy right now (0 for a hidden product). With variants, the total across them.
    available: hasVariants
      ? live.reduce((sum, v) => sum + v.available, 0)
      : (r.active ? Math.max(r.quantity - r.reserved, 0) : 0)
  };
}

// One variant of a product as a buyable item: the product's name and photo,
// the variant's SKU, price and stock.
function unitOf(product, variant) {
  return {
    ...product,
    sku: variant.sku,
    name: `${product.name} — ${variant.label}`,
    price: variant.price,
    quantity: variant.quantity,
    reserved: variant.reserved,
    available: variant.available,
    variant: variant.label,
    productSku: product.sku,
    variants: [],
    hasVariants: false
  };
}

// Products (shown as listings) for these SKUs, including ones with variants —
// no resolving of variant SKUs. Hidden products are left out.
async function getListings(skus) {
  const unique = [...new Set(skus.filter((s) => typeof s === 'string'))];
  if (!unique.length) return new Map();
  const { rows } = await query(`${SELECT_PRODUCT} WHERE p.sku = ANY($1) AND p.active`, [unique]);
  return new Map(rows.map((r) => [r.sku, shape(r)]));
}

// Things on sale by SKU (e.g. 'Fresh Fusion-018' or a variant's 'Fresh Fusion-018-V2')
// → Map(sku → buyable item). Unknown, hidden, or "has variants so not sold as itself" SKUs are absent.
async function getProducts(skus) {
  const unique = [...new Set(skus.filter((s) => typeof s === 'string'))];
  const out = new Map();
  if (!unique.length) return out;

  const plain = await getListings(unique);
  plain.forEach((p, sku) => { if (!p.hasVariants) out.set(sku, p); });

  const rest = unique.filter((s) => !plain.has(s));
  if (rest.length) {
    const { rows } = await query(
      `SELECT p.id FROM products p JOIN product_variants v ON v.product_id = p.id WHERE v.sku = ANY($1) AND p.active AND v.active`,
      [rest]
    );
    const ids = [...new Set(rows.map((r) => r.id))];
    if (ids.length) {
      const parents = (await query(`${SELECT_PRODUCT} WHERE p.id = ANY($1)`, [ids])).rows.map(shape);
      for (const product of parents) {
        for (const v of product.variants) {
          if (v.active && rest.includes(v.sku)) out.set(v.sku, unitOf(product, v));
        }
      }
    }
  }
  return out;
}

// One thing on sale, by SKU. null if unknown or hidden.
async function getProduct(sku) {
  if (typeof sku !== 'string') return null;
  return (await getProducts([sku])).get(sku) || null;
}

// One product on sale, by slug (for its page).
async function getProductBySlug(slug) {
  const { rows } = await query(`${SELECT_PRODUCT} WHERE p.slug = $1 AND p.active`, [slug]);
  return rows[0] ? shape(rows[0]) : null;
}

// Everything on sale, in the order set from /admin (the shop grid).
async function listCatalog() {
  const { rows } = await query(`${SELECT_PRODUCT} WHERE p.active AND p.sku IS NOT NULL ORDER BY p.sort_order NULLS LAST, p.sku`);
  return rows.map(shape);
}

// Everything, including hidden products (admin portal).
async function listAll() {
  const { rows } = await query(`${SELECT_PRODUCT} ORDER BY p.sort_order NULLS LAST, p.sku NULLS LAST, p.id`);
  return rows.map(shape);
}

module.exports = { getProduct, getProducts, getListings, getProductBySlug, listCatalog, listAll };
