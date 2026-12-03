// End-to-end test of the multi-tenant platform, run against a real Postgres.
//
//   set -a; . ./.env.local; set +a; npm run init-db; npm test
//
// It creates throw-away stores (random names) and deletes them again, but it
// still writes to the database in your env, so it only runs against a local
// Postgres unless you set ALLOW_TEST_ON_REMOTE_DB=1 (use a test project, never production).
const http = require('http');
const assert = require('assert');
const crypto = require('crypto');

const host = process.env.SUPABASE_DB_HOST || '';
if (!/^(localhost|127\.0\.0\.1)$/.test(host) && process.env.ALLOW_TEST_ON_REMOTE_DB !== '1') {
  console.error('Refusing to run the tests against a remote database. Point SUPABASE_DB_HOST at a local Postgres, or set ALLOW_TEST_ON_REMOTE_DB=1 for a dedicated test database.');
  process.exit(1);
}
process.env.PLATFORM_ENABLED = '1';
process.env.PLATFORM_DOMAIN = 'ys.test';
process.env.STORE_URL_MODE = 'subdomain';
process.env.AUTH_RATE_LIMIT = '1000';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
delete process.env.DEFAULT_STORE_SLUG;

const app = require('../api/index.js');
const { query } = require('../api/_lib/db');
const tenant = require('../api/_lib/tenant');

const run = crypto.randomBytes(3).toString('hex');
const SA = 'ta' + run, SB = 'tb' + run;      // two test stores
const mailA = `a-${run}@test.dev`, mailB = `b-${run}@test.dev`;
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, 'FAILED: ' + msg); checks++; console.log('  ✓', msg); };
const section = (s) => console.log('\n' + s);

function client(hostName) {
  let cookie = '', csrf = '';
  const setCookie = (c) => { cookie = c; };
  const call = (port, method, path, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ port, method, path, headers: { Host: hostName, 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      const sc = res.headers['set-cookie'];
      if (sc) { const jar = new Map(cookie.split('; ').filter(Boolean).map((c) => c.split(/=(.*)/s).slice(0, 2))); sc.forEach((c) => { const [k, v] = c.split(';')[0].split(/=(.*)/s); jar.set(k, v); }); cookie = [...jar].map(([k, v]) => k + '=' + v).join('; '); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* not JSON */ }
        if (json && json.csrfToken) csrf = json.csrfToken;
        resolve({ status: res.statusCode, json, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
  return { call, setCookie, getCookie: () => cookie, setCsrf: (v) => { csrf = v; } };
}

const server = http.createServer(app).listen(0, async () => {
  const port = server.address().port;
  const mk = (h) => { const c = client(h); return { ...c, call: (m, p, b) => c.call(port, m, p, b) }; };
  let prevHome = null;
  try {
    // The home page belongs to ONE store for the whole site. Set any existing one aside so these tests start clean (restored at the end).
    prevHome = (await query('SELECT id FROM companies WHERE is_primary')).rows[0] || null;
    await query('UPDATE companies SET is_primary = false'); tenant.forgetCompany();
    section('Platform');
    const pa = mk('ys.test'), pb = mk('www.ys.test');
    let r = await pa.call('GET', '/api/store'); ok(r.json.platform === true, 'platform address reports itself as the platform');
    r = await pa.call('GET', '/api/catalog'); ok(r.status === 404, 'store API is not served on the platform address');
    r = await pa.call('POST', '/api/platform/signup', { name: 'Alice', email: mailA, password: 'password-A1', confirmPassword: 'password-A1' }); ok(r.status === 200, 'owner A signs up');
    r = await pa.call('POST', '/api/platform/signup', { name: 'X', email: mailA, password: 'password-A1', confirmPassword: 'password-A1' }); ok(r.status === 409, 'duplicate owner email rejected');
    r = await pa.call('GET', '/api/platform/slug-check?slug=www'); ok(!r.json.available, 'reserved store address refused');
    delete process.env.MAX_STORES_PER_OWNER;
    r = await pa.call('POST', '/api/platform/stores', { name: 'Alpha Shop', slug: SA }); ok(r.status === 200 && r.json.store.adminUrl === `http://ys.test/admin`.replace('ys.test', `${SA}.ys.test`), 'owner A creates a store → ' + r.json.store.adminUrl);
    r = await pa.call('POST', '/api/platform/stores', { name: 'Dup', slug: SA }); ok(r.status === 409 || r.status === 400, 'duplicate store address rejected');
    await pb.call('POST', '/api/platform/signup', { name: 'Bob', email: mailB, password: 'password-B1', confirmPassword: 'password-B1' });
    r = await pb.call('POST', '/api/platform/stores', { name: 'Beta Shop', slug: SB }); ok(r.status === 200, 'owner B creates a store');
    r = await pb.call('POST', '/api/platform/stores', { name: 'Beta Two', slug: SB + 'two' }); ok(r.status === 400 && /one store/i.test(r.json.error), 'one store per account: a second store is refused by default');
    process.env.MAX_STORES_PER_OWNER = '20'; // (the rest of the suite needs several stores per test owner)
    r = await pb.call('GET', '/api/platform/me'); ok(r.json.stores.length === 1 && r.json.stores[0].slug === SB, 'owner B only sees their own stores');

    section('Schema invariants');
    // Every table that is not platform-level must carry a NOT NULL company_id with a foreign key to companies.
    // This catches a future table that someone forgets to scope.
    const PLATFORM_LEVEL = ['sessions', 'companies', 'platform_owners', 'owner_tokens'];
    const tables = (await query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).rows.map((x) => x.tablename);
    const unscoped = [];
    for (const t of tables.filter((x) => !PLATFORM_LEVEL.includes(x))) {
      const col = (await query("SELECT is_nullable FROM information_schema.columns WHERE table_name = $1 AND column_name = 'company_id'", [t])).rows[0];
      const fk = (await query("SELECT 1 FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'f' AND confrelid = 'companies'::regclass", [t])).rows[0];
      if (!col || col.is_nullable !== 'NO' || !fk) unscoped.push(t);
    }
    ok(unscoped.length === 0, 'every store table has company_id NOT NULL + foreign key' + (unscoped.length ? ' — MISSING: ' + unscoped.join(', ') : ` (${tables.length - PLATFORM_LEVEL.length} tables)`));
    const rls = (await query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity")).rows[0].n;
    ok(rls === 0, 'row-level security is on for every table');
    const newCols = (await query(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE
        (table_name = 'products' AND column_name = 'is_sample') OR (table_name = 'companies' AND column_name IN ('published_at', 'domain_status')) OR
        (table_name = 'platform_owners' AND column_name = 'email_verified_at') OR
        (table_name = 'orders' AND column_name IN ('payment_mode', 'source', 'utm_source', 'utm_medium', 'utm_campaign'))`)).rows.length;
    ok(newCols === 9, 'iteration-1 columns exist (is_sample, published_at, domain_status, email_verified_at, order source/UTM/payment_mode)');

    section('Setup wizard');
    const idA = (await query('SELECT id FROM companies WHERE slug = $1', [SA])).rows[0].id;
    const idB = (await query('SELECT id FROM companies WHERE slug = $1', [SB])).rows[0].id;
    r = await pa.call('GET', `/api/platform/stores/${idA}/onboarding`); ok(r.status === 200 && r.json.step === 2 && r.json.completed === false && r.json.store.slug === SA, 'a new store starts the wizard at step 2');
    r = await pa.call('GET', '/api/platform/me'); ok(r.json.stores.find((s) => s.id === idA).setupInProgress === true && /\{slug\}/.test(r.json.urlTemplate), 'dashboard knows setup is in progress and gets the address template');
    r = await pa.call('PUT', `/api/platform/stores/${idA}/onboarding`, { step: 3, data: { look: 'bold' } }); ok(r.status === 200 && r.json.step === 3, 'owner saves progress');
    r = await pa.call('PUT', `/api/platform/stores/${idA}/onboarding`, { data: { mode: 'both' } }); ok(r.json.data.look === 'bold' && r.json.data.mode === 'both', 'saved data is merged, not replaced');
    r = await pa.call('GET', `/api/platform/stores/${idA}/onboarding`); ok(r.json.step === 3 && r.json.data.look === 'bold', 'progress is resumable from the server');
    r = await pa.call('PUT', `/api/platform/stores/${idA}/onboarding`, { step: 9 }); ok(r.status === 400, 'invalid step rejected');
    r = await pa.call('PUT', `/api/platform/stores/${idA}/onboarding`, { template: 'Bad Template!' }); ok(r.status === 400, 'invalid template rejected');
    r = await pa.call('PUT', `/api/platform/stores/${idA}/onboarding`, { data: { x: 'y'.repeat(5000) } }); ok(r.status === 400, 'oversized setup data rejected');
    r = await pb.call('GET', `/api/platform/stores/${idA}/onboarding`); ok(r.status === 404, "owner B cannot read A's setup");
    r = await pb.call('PUT', `/api/platform/stores/${idA}/onboarding`, { step: 4 }); ok(r.status === 404, "owner B cannot change A's setup");
    r = await pb.call('PUT', `/api/platform/stores/${idA}`, { name: 'Hijacked' }); ok(r.status === 404, "owner B cannot rename A's store");
    r = await pa.call('GET', `/api/platform/stores/${idB}/onboarding`); ok(r.status === 404, "owner A cannot read B's setup");
    r = await pa.call('GET', '/api/platform/stores/abc/onboarding'); ok(r.status === 404, 'a non-numeric store id is a 404, not a crash');
    const noCsrf = mk('ys.test'); await noCsrf.call('POST', '/api/platform/login', { email: mailA, password: 'password-A1' }); noCsrf.setCsrf('wrong');
    r = await noCsrf.call('PUT', `/api/platform/stores/${idA}/onboarding`, { step: 4 }); ok(r.status === 403, 'writes need a CSRF token');
    r = await pa.call('PUT', `/api/platform/stores/${idA}`, { name: 'Alpha Shop Renamed' }); ok(r.status === 200 && r.json.store.name === 'Alpha Shop Renamed', 'owner renames the store in step 1');
    await pa.call('PUT', `/api/platform/stores/${idA}`, { name: 'Alpha Shop' }); // (the later checks expect the original name)
    const SA2 = SA + 'x';
    r = await pa.call('PUT', `/api/platform/stores/${idA}`, { slug: SB }); ok(r.status === 409, "cannot take another store's address");
    r = await pa.call('PUT', `/api/platform/stores/${idA}`, { slug: 'www' }); ok(r.status === 400, 'reserved address refused when renaming');
    r = await pa.call('PUT', `/api/platform/stores/${idA}`, { slug: SA2 }); ok(r.status === 200 && r.json.store.slug === SA2, 'address can change while setup is in progress');
    r = await mk(`${SA2}.ys.test`).call('GET', '/api/store'); ok(r.status === 404 ? false : r.json.store.slug === SA2, 'the new address works straight away');
    r = await mk(`${SA}.ys.test`).call('GET', '/api/store'); ok(r.status === 404, 'the old address stops working');
    r = await pa.call('PUT', `/api/platform/stores/${idA}`, { slug: SA }); ok(r.status === 200, 'address can be changed back');
    r = await pa.call('PUT', `/api/platform/stores/${idA}/onboarding`, { complete: true }); ok(r.json.completed === true && r.json.step === 5, 'finishing the wizard marks it complete');
    ok(r.json.homePage === true, 'the first store to finish setup becomes the home page of the site');
    await query('UPDATE companies SET is_primary = false WHERE id = $1', [idA]); tenant.forgetCompany(); // (released again so the other tests see the platform at the root)
    r = await pa.call('PUT', `/api/platform/stores/${idA}`, { slug: SA2 }); ok(r.status === 400, 'the address is locked once setup is complete');
    r = await pa.call('GET', '/api/platform/me'); ok(r.json.stores.find((s) => s.id === idA).setupInProgress === false, 'a finished store is no longer "in progress"');

    section('Wizard step 2: pick a look');
    const SX = 'tx' + run;
    r = await pa.call('POST', '/api/platform/stores', { name: 'Look Test', slug: SX }); ok(r.status === 200, 'a store is created to try the look picker on');
    const idX = r.json.store.id;
    r = await mk('ys.test').call('GET', '/api/platform/themes'); ok(r.status === 401, 'the look list needs an owner login');
    r = await pa.call('GET', '/api/platform/themes'); ok(r.status === 200 && r.json.themes.length === 12 && r.json.themes.every((t) => t.preview && t.name), 'an owner gets the twelve themes');
    r = await pa.call('GET', `/api/platform/stores/${idX}/onboarding`); ok(r.json.theme === 'aurora', 'a new store starts on the default look');
    r = await pa.call('PUT', `/api/platform/stores/${idX}/theme`, { id: 'nope' }); ok(r.status === 400, 'an unknown theme is refused');
    r = await pa.call('PUT', `/api/platform/stores/${idX}/theme`, { id: 'terra', settings: { accent: 'red' } }); ok(r.status === 400, 'an invalid setting is refused');
    r = await noCsrf.call('PUT', `/api/platform/stores/${idX}/theme`, { id: 'terra' }); ok(r.status === 403, 'choosing a look needs a CSRF token');
    r = await noCsrf.call('POST', `/api/platform/stores/${idX}/sample-products`); ok(r.status === 403, 'sample products at setup need a CSRF token');
    r = await pb.call('POST', `/api/platform/stores/${idX}/sample-products`); ok(r.status === 404, "another owner cannot fill this store with samples");
    r = await pa.call('POST', `/api/platform/stores/${idX}/sample-products`); ok(r.status === 200 && r.json.added === 8, 'the owner can start a new store with sample products');
    r = await pa.call('POST', `/api/platform/stores/${idX}/sample-products`); ok(r.status === 200 && r.json.added === 0, 'doing it twice adds nothing more');
    ok((await query('SELECT count(*)::int AS n FROM products WHERE company_id = $1', [idX])).rows[0].n === 8, 'the new store has exactly 8 products');
    r = await pb.call('PUT', `/api/platform/stores/${idX}/theme`, { id: 'terra' }); ok(r.status === 404, "another owner cannot change this store's look");
    r = await mk('ys.test').call('PUT', `/api/platform/stores/${idX}/theme`, { id: 'terra' }); ok(r.status === 401 || r.status === 403, 'a logged-out visitor cannot choose a look');
    r = await mk(`${SX}.ys.test`).call('GET', '/api/store'); ok(r.json.theme.id === 'aurora', 'the store still shows the default after all those refusals');
    r = await pa.call('PUT', `/api/platform/stores/${idX}/theme`, { id: 'terra', settings: {} }); ok(r.status === 200 && r.json.theme.id === 'terra', 'the owner picks Terra');
    r = await mk(`${SX}.ys.test`).call('GET', '/api/store'); ok(r.json.theme.id === 'terra' && r.json.theme.mode === 'light', "the store's storefront now uses Terra");
    r = await pa.call('GET', `/api/platform/stores/${idX}/onboarding`); ok(r.json.theme === 'terra' && r.json.template === 'terra', 'the wizard remembers the choice (so it is pre-selected on resume)');
    r = await pa.call('PUT', `/api/platform/stores/${idX}/theme`, { id: 'neon' }); ok(r.status === 200, 'the owner changes their mind');
    r = await mk(`${SX}.ys.test`).call('GET', '/api/store'); ok(r.json.theme.id === 'neon', 'the store now uses Neon');
    const prevRow = (await query("SELECT value FROM settings WHERE company_id = $1 AND key = 'theme_previous'", [idX])).rows[0];
    ok(prevRow && JSON.parse(prevRow.value).id === 'terra', 'the look it replaced is kept as "previous", so Admin → Themes can restore it');
    const loginX = mk(`${SX}.ys.test`); await loginX.call('POST', '/api/login', { email: mailA, password: 'password-A1' });
    r = await loginX.call('GET', '/api/admin/themes'); ok(r.json.published.id === 'neon' && r.json.previous.id === 'terra', 'Admin → Themes shows the picked look as live, with the old one restorable');

    section('Store addresses');
    const r2url = (x) => x.json.store.favicon;
    const A = mk(`${SA}.ys.test`), B = mk(`${SB}.ys.test`), X = mk('nope-' + run + '.ys.test');
    r = await X.call('GET', '/api/store'); ok(r.status === 404, 'unknown store → 404');
    r = await A.call('GET', '/api/store'); ok(r.json.store.name === 'Alpha Shop', 'store info');
    ok(r.json.platformUrl === 'http://ys.test/platform.html', 'a store page is told where the platform is (the platform domain)');
    r = await A.call('POST', '/api/platform/login', {}); ok(r.status === 404, 'platform API hidden on a store address');
    r = await A.call('POST', '/api/login', { email: mailA, password: 'password-A1' }); ok(r.status === 200 && r.json.user.isAdmin, 'owner A is admin of their store');
    r = await B.call('POST', '/api/login', { email: mailA, password: 'password-A1' }); ok(r.status === 401, "owner A's login does not work on store B");
    r = await B.call('POST', '/api/login', { email: mailB, password: 'password-B1' }); ok(r.status === 200, 'owner B is admin of their store');

    section('Catalog isolation');
    r = await A.call('POST', '/api/admin/products', { name: 'Widget', price: 100, quantity: 5 }); ok(r.status === 200 && r.json.product.sku === 'SKU-001', 'A creates Widget');
    const pidA = r.json.product.id;
    r = await B.call('POST', '/api/admin/products', { name: 'Widget', price: 999, quantity: 9 }); ok(r.status === 200 && r.json.product.sku === 'SKU-001' && r.json.product.slug === 'widget', 'B creates its own Widget with the same SKU and slug');
    const pidB = r.json.product.id;
    await A.call('POST', '/api/admin/categories', { name: 'Gadgets' });
    r = await A.call('GET', '/api/catalog'); ok(r.json.products.length === 1 && r.json.products[0].price === 100, "A's catalog has only A's product");
    r = await B.call('GET', '/api/catalog'); ok(r.json.products.length === 1 && r.json.products[0].price === 999 && r.json.categories.length === 0, "B's catalog has only B's product and none of A's categories");
    r = await B.call('PUT', '/api/admin/products/' + pidA, { price: 1 }); ok(r.status === 404, "B's admin cannot edit A's product");
    r = await B.call('DELETE', '/api/admin/products/' + pidA); ok(r.status === 404, "B's admin cannot delete A's product");
    r = await B.call('GET', '/api/admin/products'); ok(r.json.products.length === 1 && r.json.products[0].id === pidB, "B's admin lists only B's products");
    r = await B.call('POST', '/api/admin/inventory', { sku: 'SKU-001', delta: 3 }); ok(r.status === 200 && r.json.quantity === 12, "B's stock is separate from A's");
    r = await A.call('GET', '/api/admin/inventory-log'); ok(r.json.log.length === 1, "A's activity log has only A's entries");

    section('Photos, content, branding');
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]).toString('base64');
    r = await A.call('POST', `/api/admin/products/${pidA}/images`, { data: png }); ok(r.status === 200, 'A uploads a photo');
    const img = r.json.image.id;
    r = await B.call('GET', '/api/images/' + img); ok(r.status === 404, "B cannot fetch A's photo");
    r = await A.call('GET', '/api/site-content'); ok(r.json.texts.hero_title === 'Welcome to Alpha Shop', 'new store gets starter text with its name');
    await B.call('PUT', '/api/admin/site-content', { values: { hero_title: 'Beta rocks' } });
    r = await A.call('GET', '/api/site-content'); ok(r.json.texts.hero_title === 'Welcome to Alpha Shop', "B's edit does not change A");
    r = await A.call('PUT', '/api/admin/site-content', { values: { brand_color: 'red' } }); ok(r.status === 400, 'invalid accent colour rejected');
    r = await A.call('PUT', '/api/admin/site-content', { values: { brand_color: '#118844' } }); ok(r.status === 200, 'valid accent colour saved');
    r = await A.call('POST', '/api/admin/site-image/logo_image', { data: png }); ok(r.status === 200, 'logo uploaded');
    r = await A.call('GET', '/api/store'); ok(r.json.store.color === '#118844' && /logo_image/.test(r.json.store.logo), 'branding is returned to every page');
    r = await A.call('POST', '/api/admin/site-image/favicon_image', { data: png }); ok(r.status === 200, 'a browser tab icon can be uploaded');
    r = await A.call('GET', '/api/store'); ok(/favicon_image/.test(r.json.store.favicon), "the store's tab icon is returned to every page");
    r = await B.call('GET', '/api/store'); ok(!r.json.store.favicon, "another store does not get this store's tab icon");
    r = await A.call('GET', r2url(await A.call('GET', '/api/store'))); ok(r.status === 200 && /image/.test(r.headers['content-type'] || ''), 'the tab icon is served as an image');
    r = await A.call('DELETE', '/api/admin/site-image/favicon_image'); r = await A.call('GET', '/api/store'); ok(!r.json.store.favicon, 'the tab icon can be removed');
    r = await B.call('GET', '/api/store'); ok(r.json.store.color === null && r.json.store.logo === null, "B has none of A's branding");

    section('Setup checklist');
    r = await A.call('GET', '/api/admin/setup'); ok(r.json.steps.find((s) => s.key === 'product').done && r.json.steps.find((s) => s.key === 'brand').done && !r.json.steps.find((s) => s.key === 'payments').done && !r.json.complete, 'checklist reflects what A has done');
    r = await B.call('GET', '/api/admin/setup'); ok(!r.json.steps.find((s) => s.key === 'brand').done, "B's checklist is its own");

    section('Customers, carts, delivery');
    const C1 = mk(`${SA}.ys.test`), C2 = mk(`${SB}.ys.test`);
    r = await C1.call('POST', '/api/signup', { name: 'Sam', email: 'sam@test.dev', password: 'password-S1', confirmPassword: 'password-S1' }); ok(r.status === 200, 'customer signs up on A');
    r = await C2.call('POST', '/api/signup', { name: 'Sam', email: 'sam@test.dev', password: 'password-S2', confirmPassword: 'password-S2' }); ok(r.status === 200, 'the same email signs up separately on B');
    r = await C1.call('POST', '/api/cart/add', { productId: 'SKU-001', qty: 2 }); ok(r.status === 200 && r.json.total === 200, "A's cart prices from A's catalog");
    await A.call('PUT', '/api/admin/shipping', { reduced: 11, standard: 22 });
    r = await B.call('GET', '/api/admin/shipping'); ok(r.json.reduced === 80 && r.json.standard === 120, "B keeps its own delivery charges");

    section('Admin dashboard and settings');
    const pubA0 = mk(`${SA}.ys.test`);
    r = await pubA0.call('GET', '/api/admin/overview'); ok(r.status === 401, 'the dashboard needs a login');
    r = await C1.call('GET', '/api/admin/overview'); ok(r.status === 403, 'a customer cannot open the dashboard');
    r = await A.call('GET', '/api/admin/overview'); ok(r.status === 200 && r.json.products.total === 1 && r.json.orders.toShip === 0 && r.json.customers === 1 && r.json.paymentsConnected === false && r.json.latestOrders.length === 0, 'a store with one product, one customer and no orders shows exactly that');
    const uidSam = (await query("SELECT id FROM users WHERE company_id = $1 AND email = 'sam@test.dev'", [idA])).rows[0].id;
    const dashOrder = async (tag, status, fulfilled, daysAgo) => (await query(
      `INSERT INTO orders (company_id, user_id, items, total, shipping, address, status, phone, razorpay_order_id, razorpay_payment_id, paid_at, created_at, fulfilled)
       VALUES ($1, $2, '[{"qty":2,"name":"Widget"}]', 110, 10, 'Somewhere', $3, '9876543210', $4, $5, now() - ($6 || ' days')::interval, now() - ($6 || ' days')::interval, $7) RETURNING id`,
      [idA, uidSam, status, 'dash_o_' + tag + run, 'dash_p_' + tag + run, String(daysAgo), fulfilled])).rows[0].id;
    await dashOrder('a', 'paid', false, 0); await dashOrder('b', 'paid', true, 3); await dashOrder('c', 'paid', false, 20); await dashOrder('d', 'refund_needed', false, 1);
    r = await A.call('GET', '/api/admin/overview');
    ok(r.json.orders.toShip === 2 && r.json.orders.refundNeeded === 1 && r.json.orders.week.count === 2 && r.json.orders.week.sales === 220 && r.json.orders.day.count === 1 && r.json.orders.allPaid === 3, 'orders to ship, refunds, this week\'s sales and today are counted correctly (2 to ship, 1 refund, 2 sales / 220 this week)');
    ok(r.json.latestOrders.length === 4 && r.json.latestOrders[0].customer === 'Sam' && r.json.latestOrders[0].items === 2, 'the latest orders list shows who ordered and how many items');
    r = await B.call('GET', '/api/admin/overview'); ok(r.json.orders.toShip === 0 && r.json.orders.week.count === 0 && r.json.customers === 1 && r.json.latestOrders.length === 0, "another store's dashboard does not see A's orders");
    await query("UPDATE inventory SET quantity = 0 WHERE company_id = $1", [idA]);
    r = await A.call('GET', '/api/admin/overview'); ok(r.json.products.outOfStock === 1 && r.json.products.low.length === 0, 'a product with no stock counts as out of stock');
    await query("UPDATE inventory SET quantity = 2 WHERE company_id = $1", [idA]);
    r = await A.call('GET', '/api/admin/overview'); ok(r.json.products.outOfStock === 0 && r.json.products.low.length === 1 && r.json.products.low[0].available === 2, 'a product with 1-3 left is listed as low stock');
    await query("UPDATE inventory SET quantity = 5 WHERE company_id = $1", [idA]);
    await query('DELETE FROM payments WHERE company_id = $1', [idA]); await query("DELETE FROM orders WHERE company_id = $1 AND razorpay_order_id LIKE 'dash_o_%'", [idA]);

    r = await A.call('GET', '/api/admin/settings'); ok(r.json.store.url === 'http://' + SA + '.ys.test' && r.json.usingPlatformDelhivery === false && r.json.usingPlatformEmail === false, 'settings include the store\'s own address and whether platform defaults are in use');
    r = await A.call('GET', '/api/admin/site-content'); ok(r.json.groups.length === 5 && r.json.groups[0].name === 'Logo & colour' && r.json.fields.filter((f) => f.type !== 'image').every((f) => f.help) && r.json.fields.find((f) => f.key === 'hero_title').default === 'Welcome' && r.json.storeName === 'Alpha Shop', 'homepage content comes with groups, plain-language help and the default wording for every text');
    for (const [service, expect] of [['razorpay', /Key ID/], ['delhivery', /Delhivery API token/], ['smtp', /email login/]]) {
      r = await B.call('POST', '/api/admin/settings/test', { service }); ok(r.status === 200 && r.json.ok === false && expect.test(r.json.message), `"Test connection" for ${service} says what to fill in first (nothing is saved yet)`);
    }
    r = await B.call('POST', '/api/admin/settings/test', { service: 'nope' }); ok(r.status === 400, 'an unknown service is refused');
    r = await pubA0.call('POST', '/api/admin/settings/test', { service: 'razorpay' }); ok(r.status === 401, 'testing a connection needs a login');
    const wrongT = mk(`${SA}.ys.test`); await wrongT.call('POST', '/api/login', { email: mailA, password: 'password-A1' }); wrongT.setCsrf('wrong');
    r = await wrongT.call('POST', '/api/admin/settings/test', { service: 'razorpay' }); ok(r.status === 403, 'testing a connection needs a CSRF token');

    section('Themes');
    const pubA = mk(`${SA}.ys.test`), pubB = mk(`${SB}.ys.test`);
    // theme rows of every OTHER store must be exactly as they were when this section ends (the database may hold other stores)
    const othersThemeRows = async () => (await query("SELECT count(*)::int AS n, coalesce(max(updated_at)::text, '') AS last FROM settings WHERE key LIKE 'theme\\_%' AND company_id NOT IN (SELECT id FROM companies WHERE slug = ANY($1))", [[SA, SB]])).rows[0];
    const othersBefore = await othersThemeRows();
    r = await A.call('GET', '/api/admin/themes'); ok(r.status === 200 && r.json.themes.length >= 6 && r.json.published.id === 'aurora' && r.json.draft === null && r.json.previous === null && r.json.schema.accent, 'a store that never chose a theme is on the default (Aurora) with no draft or history');
    r = await pubA.call('GET', '/api/store'); ok(r.json.theme.id === 'aurora' && r.json.theme.mode === 'dark' && r.json.theme.previewing === false && r.json.theme.fonts.every((u) => u.startsWith('https://fonts.googleapis.com/')), 'visitors get the default theme from /api/store');
    {
      const before = (await A.call('GET', '/api/admin/products')).json.products.length;
      r = await pubA.call('POST', '/api/admin/sample-products'); ok(r.status === 401, 'adding sample products needs a login');
      r = await A.call('POST', '/api/admin/sample-products'); ok(r.status === 200 && r.json.added === 8, 'sample products can be added');
      r = await A.call('GET', '/api/admin/products'); ok(r.json.products.length === before + 8 && r.json.products.filter((p) => p.images && p.images.length).length >= 8, 'the sample products are in the store, with pictures');
      r = await A.call('POST', '/api/admin/sample-products'); ok(r.status === 400, 'they cannot be added twice');
      const bp = (await B.call('GET', '/api/admin/products')).json.products.length;
      ok(bp === 1, "another store does not get A's sample products");
      r = await A.call('DELETE', '/api/admin/sample-products'); ok(r.status === 200 && r.json.removed === 8, 'sample products can be removed in one click');
      r = await A.call('GET', '/api/admin/products'); ok(r.json.products.length === before, "and the store's own products are untouched");
    }
    {
      r = await pubA.call('GET', '/api/admin/layout'); ok(r.status === 401, 'the layout settings need a login');
      r = await A.call('PUT', '/api/admin/layout', { settings: { accent: '#ff0000' } }); ok(r.status === 400, 'only layout settings can be saved from Homepage content');
      r = await A.call('PUT', '/api/admin/layout', { settings: { hero: 'banana' } }); ok(r.status === 400, 'an invalid layout choice is refused');
      r = await A.call('PUT', '/api/admin/layout', { settings: { hero: 'hidden', tiles: 'yes', show_categories: false } });
      ok(r.status === 200 && r.json.theme.settings.hero === 'hidden' && r.json.theme.settings.tiles === 'yes' && r.json.theme.settings.show_categories === false, 'the homepage layout is saved straight to the live theme');
      r = await A.call('GET', '/api/store'); ok(r.json.theme.settings.hero === 'hidden' && r.json.theme.settings.tiles === 'yes', 'and visitors get it');
      r = await B.call('GET', '/api/store'); ok(r.json.theme.settings.hero === undefined, "another store's layout is untouched");
      r = await A.call('PUT', '/api/admin/layout', { settings: { cat_format: 'circles', cat_place: 'bottom', story_pos: 'end', hero: 'hidden' } });
      ok(r.status === 200 && r.json.theme.settings.cat_format === 'circles' && r.json.theme.settings.cat_place === 'bottom' && r.json.theme.settings.story_pos === 'end', 'category format, category placement and About-us placement are saved');
      r = await A.call('PUT', '/api/admin/layout', { settings: { cat_format: 'carousel' } }); ok(r.status === 400, 'an unknown category format is refused');
      r = await A.call('PUT', '/api/admin/layout', { settings: { story_pos: 'sideways' } }); ok(r.status === 400, 'an unknown About-us placement is refused');
      r = await A.call('PUT', '/api/admin/layout', { settings: { hero: null, tiles: null, show_categories: null, cat_format: null, cat_place: null, story_pos: null } });
      ok(r.status === 200 && Object.keys(r.json.theme.settings).length === 0, 'null puts a layout setting back to the theme default');
    }
    r = await pubA.call('GET', '/api/admin/themes'); ok(r.status === 401, 'the theme admin needs a login');
    r = await C1.call('GET', '/api/admin/themes'); ok(r.status === 403, 'a customer is not an admin');
    for (const [label, body] of [
      ['an unknown theme', { id: 'nope' }],
      ['a non-hex colour', { id: 'daylight', settings: { accent: 'red' } }],
      ['CSS smuggled into a colour', { id: 'daylight', settings: { accent: '#fff;}body{display:none' } }],
      ['a font that is not on the list', { id: 'daylight', settings: { heading_font: 'Comic Sans' } }],
      ['a setting that does not exist', { id: 'daylight', settings: { evil: 1 } }],
      ['an out-of-range choice', { id: 'daylight', settings: { grid: '9' } }],
      ['an over-long announcement', { id: 'daylight', settings: { announcement: 'x'.repeat(121) } }],
      ['a non-boolean toggle', { id: 'daylight', settings: { show_story: 'no' } }],
      ['a javascript: banner link', { id: 'daylight', settings: { hero_link: 'javascript:alert(1)' } }],
      ['a banner link with a quote in it', { id: 'daylight', settings: { hero_link: '/x" onclick="y' } }],
      ['an unknown banner darkness', { id: 'daylight', settings: { hero_dim: 'black' } }],
      ['an unknown top-of-page layout', { id: 'daylight', settings: { hero: 'carousel3d' } }],
      ['no theme at all', null]
    ]) { r = await A.call('PUT', '/api/admin/themes/draft', body); ok(r.status === 400, `rejected: ${label}`); }
    r = await A.call('PUT', '/api/admin/themes/draft', { id: 'daylight', settings: { hero: 'categories', slideshow: false, hero_text: false, hero_link: '/?category=skincare', order: 'shop_first', show_categories: false, show_badges: false, show_shop_heading: false } });
    ok(r.status === 200 && r.json.draft.settings.hero === 'categories' && r.json.draft.settings.hero_link === '/?category=skincare' && r.json.draft.settings.order === 'shop_first' && r.json.draft.settings.slideshow === false, 'the new homepage layout options are accepted and saved');
    r = await A.call('DELETE', '/api/admin/themes/draft');
    const wrongCsrf = mk(`${SA}.ys.test`); await wrongCsrf.call('POST', '/api/login', { email: mailA, password: 'password-A1' }); wrongCsrf.setCsrf('wrong');
    r = await wrongCsrf.call('PUT', '/api/admin/themes/draft', { id: 'daylight' }); ok(r.status === 403, 'saving a draft needs a CSRF token');
    r = await wrongCsrf.call('POST', '/api/admin/themes/publish', { id: 'daylight' }); ok(r.status === 403, 'publishing needs a CSRF token');
    r = await A.call('POST', '/api/admin/themes/publish', {}); ok(r.status === 400, 'publishing with no draft and no choice is refused');
    r = await A.call('POST', '/api/admin/themes/restore'); ok(r.status === 400, 'restoring with no history is refused');

    r = await A.call('PUT', '/api/admin/themes/draft', { id: 'daylight', settings: { accent: '#118844', grid: '3', announcement: '  Free delivery today  ', show_story: false, heading_font: 'Lora', radius: '' } });
    ok(r.status === 200 && r.json.draft.id === 'daylight' && r.json.draft.settings.accent === '#118844' && r.json.draft.settings.announcement === 'Free delivery today' && r.json.draft.settings.radius === undefined && r.json.published.id === 'aurora', 'a draft is saved (cleaned up) and does not touch the live theme');
    r = await pubA.call('GET', '/api/store'); ok(r.json.theme.id === 'aurora', 'visitors still see the live theme while a draft exists');
    r = await pubA.call('GET', '/api/store?preview=1'); ok(r.json.theme.id === 'aurora' && r.json.theme.previewing === false, 'a visitor asking for the preview still gets the live theme');
    r = await C1.call('GET', '/api/store?preview=1'); ok(r.json.theme.id === 'aurora', 'a logged-in customer cannot see the draft either');
    r = await A.call('GET', '/api/store?preview=1'); ok(r.json.theme.id === 'daylight' && r.json.theme.previewing === true && r.json.theme.mode === 'light' && r.json.theme.settings.accent === '#118844' && r.json.theme.fonts.length >= 2, "the store's own admin sees the draft in preview, with its fonts");
    r = await A.call('GET', '/api/store'); ok(r.json.theme.id === 'aurora', 'the admin sees the live theme on the normal storefront');
    r = await B.call('GET', '/api/admin/themes'); ok(r.json.draft === null && r.json.published.id === 'aurora', "another store's admin has no draft and the default theme");
    r = await B.call('GET', '/api/store?preview=1'); ok(r.json.theme.id === 'aurora', "another store's preview never shows A's draft");

    r = await A.call('DELETE', '/api/admin/themes/draft'); ok(r.status === 200 && r.json.draft === null, 'a draft can be discarded');
    r = await A.call('PUT', '/api/admin/themes/draft', { id: 'daylight', settings: { accent: '#118844', grid: '3', show_story: false } });
    r = await A.call('POST', '/api/admin/themes/publish', {}); ok(r.status === 200 && r.json.published.id === 'daylight' && r.json.previous.id === 'aurora' && r.json.draft === null, 'publishing the draft makes it live, keeps Aurora as previous and clears the draft');
    r = await pubA.call('GET', '/api/store'); ok(r.json.theme.id === 'daylight' && r.json.theme.settings.show_story === false && r.json.theme.defaults.accent === '#4f6bed', 'visitors now get the published theme and its settings');
    r = await pubB.call('GET', '/api/store'); ok(r.json.theme.id === 'aurora', "publishing on A does not change B's storefront");
    r = await A.call('POST', '/api/admin/themes/publish', { id: 'terra', settings: { radius: '12' } }); ok(r.json.published.id === 'terra' && r.json.previous.id === 'daylight' && r.json.previous.settings.accent === '#118844', 'publishing straight from the editor works and remembers the previous theme with its settings');
    r = await A.call('POST', '/api/admin/themes/restore'); ok(r.status === 200 && r.json.published.id === 'daylight' && r.json.published.settings.accent === '#118844' && r.json.previous.id === 'terra', 'restore brings the previous theme back, settings included');
    r = await A.call('POST', '/api/admin/themes/restore'); ok(r.json.published.id === 'terra' && r.json.previous.id === 'daylight', 'restore can be undone');
    r = await B.call('POST', '/api/admin/themes/restore'); ok(r.status === 400, "B has no history to restore, whatever A did");

    // a stored value that is corrupt or no longer valid must never break the storefront
    await query("UPDATE settings SET value = '{broken' WHERE key = 'theme_published' AND company_id = (SELECT id FROM companies WHERE slug = $1)", [SA]);
    r = await pubA.call('GET', '/api/store'); ok(r.status === 200 && r.json.theme.id === 'aurora', 'a corrupt stored theme falls back to the default instead of erroring');
    await query("UPDATE settings SET value = $2 WHERE key = 'theme_published' AND company_id = (SELECT id FROM companies WHERE slug = $1)", [SA, JSON.stringify({ id: 'daylight', settings: { accent: 'javascript:alert(1)' } })]);
    r = await pubA.call('GET', '/api/store'); ok(r.status === 200 && r.json.theme.id === 'aurora', 'a stored theme with an invalid setting also falls back');
    await A.call('POST', '/api/admin/themes/publish', { id: 'aurora', settings: {} });
    r = await pubA.call('GET', '/api/store'); ok(r.json.theme.id === 'aurora', "A is back on the default so later checks aren't affected");
    // ---- reset to the original look: needs the typed word, touches only this store's theme ----
    await A.call('POST', '/api/admin/themes/publish', { id: 'terra', settings: { radius: '12', accent: '#c2653a' } });
    await A.call('POST', '/api/admin/themes/publish', { id: 'neon', settings: {} });
    await A.call('PUT', '/api/admin/themes/draft', { id: 'mono', settings: { grid: '4' } });
    await B.call('POST', '/api/admin/themes/publish', { id: 'boutique', settings: {} });
    r = await A.call('GET', '/api/admin/themes'); ok(r.json.published.id === 'neon' && r.json.previous.id === 'terra' && r.json.draft.id === 'mono', 'setup for the reset test: a live theme, a previous one and a draft');
    for (const [label, body] of [['no confirmation', {}], ['an empty confirmation', { confirm: '' }], ['the wrong word', { confirm: 'reset' }], ['a near miss', { confirm: 'delet' }], ['a non-string', { confirm: true }], ['a different case of the wrong word', { confirm: 'REMOVE' }]]) {
      r = await A.call('POST', '/api/admin/themes/reset', body); ok(r.status === 400, `reset refused with ${label}`);
    }
    r = await A.call('GET', '/api/admin/themes'); ok(r.json.published.id === 'neon' && r.json.previous && r.json.draft, 'nothing changed after the refused attempts');
    r = await wrongCsrf.call('POST', '/api/admin/themes/reset', { confirm: 'delete' }); ok(r.status === 403, 'reset needs a CSRF token even with the right word');
    r = await pubA.call('POST', '/api/admin/themes/reset', { confirm: 'delete' }); ok(r.status === 401, 'reset needs a login');
    r = await C1.call('POST', '/api/admin/themes/reset', { confirm: 'delete' }); ok(r.status === 403, 'a customer cannot reset the theme');
    r = await A.call('POST', '/api/admin/themes/reset', { confirm: '  Delete ' }); ok(r.status === 200 && r.json.published.id === 'aurora' && Object.keys(r.json.published.settings).length === 0 && r.json.draft === null && r.json.previous === null, 'typing delete (any case, spaces ignored) puts the store back to the original theme and clears draft and history');
    r = await pubA.call('GET', '/api/store'); ok(r.json.theme.id === 'aurora' && Object.keys(r.json.theme.settings).length === 0, 'visitors see the original look straight away');
    r = await B.call('GET', '/api/admin/themes'); ok(r.json.published.id === 'boutique', "resetting A did not touch B's theme");
    r = await A.call('GET', '/api/admin/products'); ok(r.json.products.length === 1, "resetting the theme left A's products alone");
    r = await A.call('POST', '/api/admin/themes/reset', { confirm: 'delete' }); ok(r.status === 200 && r.json.published.id === 'aurora', 'resetting a store that is already original is harmless');
    await B.call('POST', '/api/admin/themes/reset', { confirm: 'delete' });

    const othersAfter = await othersThemeRows();
    ok(othersAfter.n === othersBefore.n && othersAfter.last === othersBefore.last, "other stores' theme rows were not touched");

    const rawBad = await new Promise((resolve) => {
      const q = http.request({ port, method: 'POST', path: '/api/login', headers: { Host: `${SA}.ys.test`, 'Content-Type': 'application/json' } }, (res) => {
        let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body: t }));
      });
      q.end('{bad json');
    });
    ok(rawBad.status === 400 && /json/.test(rawBad.type) && !/\sat\s/.test(rawBad.body), 'a malformed request body gets a JSON 400 with no stack trace');

    section('Per-store credentials');
    r = await A.call('PUT', '/api/admin/settings', { config: { razorpay_key_id: 'rzp_test_ALPHA', razorpay_key_secret: 'SECRET-ALPHA', razorpay_webhook_secret: 'WH-ALPHA' } }); ok(r.status === 200, 'A saves Razorpay keys');
    r = await A.call('GET', '/api/admin/settings'); ok(r.json.fields.razorpay_key_id.value === 'rzp_test_ALPHA' && r.json.fields.razorpay_key_secret.set && !JSON.stringify(r.json).includes('SECRET-ALPHA'), 'secrets are reported as set but never returned');
    const raw = (await query("SELECT value FROM settings WHERE key = 'cfg_razorpay_key_secret' AND company_id = (SELECT id FROM companies WHERE slug = $1)", [SA])).rows[0].value;
    ok(raw.startsWith('enc:') && !raw.includes('SECRET-ALPHA'), 'secrets are encrypted in the database');
    r = await C2.call('POST', '/api/create-order', { address: {}, phone: '9876543210', guest: { name: 'Sam' } }); ok(r.status === 503, 'B cannot take orders without its own Razorpay keys');
    r = await B.call('POST', '/api/razorpay-webhook', {}); ok(r.status === 503, "B's webhook does not use A's secret");
    r = await A.call('GET', '/api/admin/setup'); ok(r.json.steps.find((s) => s.key === 'payments').done, 'checklist notices payments are connected');
    r = await A.call('PUT', '/api/admin/settings', { customDomain: `shop-${run}.example.com` }); ok(r.status === 200, 'A sets a custom domain');
    tenant.forgetCompany();
    r = await mk(`shop-${run}.example.com`).call('GET', '/api/catalog'); ok(r.status === 200 && r.json.products[0].price === 100, 'the custom domain serves A');
    r = await B.call('PUT', '/api/admin/settings', { customDomain: `shop-${run}.example.com` }); ok(r.status === 400, 'B cannot claim the same domain');

    section('Sessions');
    const login = mk(`${SA}.ys.test`); await login.call('POST', '/api/login', { email: mailA, password: 'password-A1' });
    const replay = mk(`${SB}.ys.test`); replay.setCookie(login.getCookie());
    r = await replay.call('GET', '/api/me'); ok(r.status === 401, "A's login cookie is useless on B");
    r = await replay.call('GET', '/api/admin/products'); ok(r.status === 401, "A's admin cookie cannot open B's admin");

    section('Path mode (e.g. *.vercel.app, no wildcard DNS)');
    process.env.STORE_URL_MODE = 'path'; process.env.PLATFORM_DOMAIN = 'ys.vercel.app'; tenant.forgetCompany();
    const P = mk('ys.vercel.app');
    r = await P.call('GET', '/api/store'); ok(r.json.platform === true, 'no store chosen → platform');
    r = await P.call('GET', `/s/${SA}/admin?x=1`); ok(r.status === 302 && r.headers.location === '/admin?x=1', '/s/<store>/admin picks the store and redirects to /admin');
    r = await P.call('GET', '/api/store'); ok(r.json.store && r.json.store.slug === SA && r.json.preview === true, 'the store is remembered');
    r = await P.call('GET', '/api/catalog'); ok(r.json.products[0].price === 100, 'store API now serves that store');
    r = await P.call('GET', '/api/store'); ok(r.json.platformUrl === 'http://ys.vercel.app/platform.html', 'in path mode the platform is on the same host');
    r = await mk('ys.vercel.app').call('GET', '/api/platform/slug-check?slug=exit'); ok(r.json.available === false, '"exit" cannot be used as a store address');
    r = await P.call('GET', `/s/${SB}`); r = await P.call('GET', '/api/catalog'); ok(r.json.products[0].price === 999, 'switching store switches the data');
    r = await mk('ys.vercel.app').call('GET', `/s/${SA}//evil.com`); ok(r.status === 302 && r.headers.location === '/evil.com', 'no open redirect through //');
    r = await mk('ys.vercel.app').call('GET', '/s/does-not-exist-' + run); ok(r.status === 404, 'unknown store in path mode → 404');
    r = await P.call('GET', '/api/platform/me'); ok(r.status === 401, 'platform API stays reachable while a store is selected');
    r = await P.call('POST', '/api/platform/stores', { name: 'Gamma', slug: 'tg' + run }); r = await mk('ys.vercel.app').call('GET', '/api/platform/slug-check?slug=tc' + run); ok(r.json.available, 'slug check works in path mode');
    r = await P.call('POST', '/api/platform/login', { email: mailA, password: 'password-A1' }); ok(r.status === 200, '(path mode) the owner logs in on the platform');
    await P.call('GET', `/s/${SA}`); r = await P.call('POST', '/api/login', { email: mailA, password: 'password-A1' }); ok(r.status === 200 && r.json.user.isAdmin, '... and into that store as its admin, from the same browser');
    r = await P.call('GET', '/api/platform/me'); ok(r.status === 200, 'opening the store did not log the owner out of the platform');
    r = await P.call('GET', '/api/me'); ok(r.status === 200 && r.json.user.isAdmin, 'and the platform login did not log the admin out of the store');
    r = await P.call('GET', '/s/exit'); ok(r.status === 302 && r.headers.location === '/platform.html', '/s/exit sends the browser back to the platform page');
    r = await P.call('GET', '/api/store'); ok(r.json.platform === true, 'after /s/exit the home page is the platform again (the remembered store is forgotten)');

    section('Concurrency');
    process.env.STORE_URL_MODE = 'subdomain'; process.env.PLATFORM_DOMAIN = 'ys.test'; tenant.forgetCompany();
    const hosts = [`${SA}.ys.test`, `${SB}.ys.test`];
    const want = { [hosts[0]]: 100, [hosts[1]]: 999 };
    const results = await Promise.all(Array.from({ length: 80 }, (_, i) => { const h = hosts[i % 2]; return mk(h).call('GET', '/api/catalog').then((x) => ({ h, x })); }));
    ok(results.every(({ h, x }) => x.status === 200 && x.json.products.length === 1 && x.json.products[0].price === want[h]), '80 interleaved requests each returned the right store');

    section('Delete everything in a store');
    const SW = 'tw' + run;
    r = await pa.call('POST', '/api/platform/stores', { name: 'Wipe Me', slug: SW }); ok(r.status === 200, 'a dedicated store is created for the destructive checks');
    const idW = r.json.store.id;
    const W = mk(`${SW}.ys.test`); await W.call('POST', '/api/login', { email: mailA, password: 'password-A1' });
    const pngW = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]).toString('base64');
    r = await W.call('POST', '/api/admin/products', { name: 'Thing One', price: 50, quantity: 4 }); const pidW = r.json.product.id;
    await W.call('POST', '/api/admin/products', { name: 'Thing Two', price: 60, quantity: 2 });
    await W.call('POST', '/api/admin/categories', { name: 'Stuff' });
    await W.call('POST', `/api/admin/products/${pidW}/images`, { data: pngW });
    await W.call('PUT', '/api/admin/site-content', { values: { hero_title: 'My custom hero', brand_color: '#112233' } });
    await W.call('PUT', '/api/admin/shipping', { reduced: 7, standard: 9 });
    await W.call('POST', '/api/admin/themes/publish', { id: 'neon', settings: {} });
    await W.call('PUT', '/api/admin/settings', { config: { razorpay_key_id: 'rzp_test_WIPE', razorpay_key_secret: 'SECRET-WIPE' } });
    const WC = mk(`${SW}.ys.test`); await WC.call('POST', '/api/signup', { name: 'Wendy', email: 'wendy@test.dev', password: 'password-W1', confirmPassword: 'password-W1' });
    await WC.call('POST', '/api/cart/add', { productId: 'SKU-001', qty: 1 }); // a saved cart, so we can see it get emptied
    const uidW = (await query('SELECT id FROM users WHERE company_id = $1 AND email = $2', [idW, 'wendy@test.dev'])).rows[0].id;
    const insOrder = async (status, tag) => (await query(
      `INSERT INTO orders (company_id, user_id, items, total, shipping, address, status, phone, razorpay_order_id, razorpay_payment_id, paid_at)
       VALUES ($1, $2, '[]', 110, 0, 'Somewhere', $3, '9876543210', $4, $5, now()) RETURNING id`, [idW, uidW, status, 'order_' + tag + run, 'pay_' + tag + run])).rows[0].id;
    const paidOrder = await insOrder('paid', 'w1');
    await query('INSERT INTO payments (company_id, order_id, razorpay_order_id, razorpay_payment_id, amount, status, source) VALUES ($1, $2, $3, $4, 110, $5, $6)', [idW, paidOrder, 'order_w1' + run, 'pay_w1' + run, 'captured', 'test']);
    const countOf = async (table, where = '') => (await query(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1 ${where}`, [idW])).rows[0].n;
    const elsewhere = async () => (await query(`SELECT (SELECT count(*) FROM products WHERE company_id <> $1)::int AS p, (SELECT count(*) FROM categories WHERE company_id <> $1)::int AS c,
      (SELECT count(*) FROM users WHERE company_id <> $1)::int AS u, (SELECT count(*) FROM site_content WHERE company_id <> $1)::int AS s, (SELECT count(*) FROM settings WHERE company_id <> $1)::int AS t`, [idW])).rows[0];
    const elsewhereBefore = await elsewhere();
    // this store has finished setup and is the home page of the site: the wipe must undo both
    await query("UPDATE onboarding_state SET step = 5, completed_at = now(), template = 'terra', data = '{\"look\":\"terra\"}'::jsonb WHERE company_id = $1", [idW]);
    await query('UPDATE companies SET is_primary = true WHERE id = $1', [idW]); tenant.forgetCompany();
    r = await mk('ys.test').call('GET', '/api/store'); ok(r.json.store && r.json.store.slug === SW && r.json.primary === true, 'setup for the wipe: the store is the home page of the site');
    ok(await countOf('products') === 2 && await countOf('product_images') === 1 && await countOf('orders') === 1 && await countOf('payments') === 1, 'the store has products, a photo, an order and a payment to lose');

    r = await W.call('GET', '/api/admin/wipe-preview');
    ok(r.status === 200 && r.json.storeName === 'Wipe Me' && r.json.counts.products === 2 && r.json.counts.photos === 1 && r.json.counts.categories === 1 && r.json.counts.customers === 1 && r.json.counts.orders === 1 && r.json.counts.unshippedOrders === 1 && r.json.counts.paymentsInProgress === 0 && r.json.blocked === null, 'the preview shows exactly what would be deleted');
    r = await pubA.call('GET', '/api/admin/wipe-preview'); ok(r.status === 401, 'the preview needs a login');
    r = await W.call('GET', '/api/admin/export');
    ok(r.status === 200 && /attachment/.test(r.headers['content-disposition'] || '') && r.json.store.slug === SW && r.json.products.length === 2 && r.json.orders.length === 1 && r.json.customers.length === 1 && !JSON.stringify(r.json).includes('password'), 'the backup download has the products, orders and customers, and no password hashes');
    r = await pubA.call('GET', '/api/admin/export'); ok(r.status === 401, 'the backup needs a login');
    r = await WC.call('GET', '/api/admin/export'); ok(r.status === 403, 'a customer cannot download the backup');

    const GOOD = { storeName: 'Wipe Me', password: 'password-A1', understand: true };
    for (const [label, body, status] of [
      ['nothing', {}, 400], ['no "I understand"', { ...GOOD, understand: false }, 400], ['"I understand" as text', { ...GOOD, understand: 'yes' }, 400],
      ['the wrong store name', { ...GOOD, storeName: 'wipe me' }, 400], ['a near-miss store name', { ...GOOD, storeName: 'Wipe' }, 400],
      ['no password', { ...GOOD, password: '' }, 400], ['the wrong password', { ...GOOD, password: 'password-A2' }, 403], ['the word "delete" instead of the name', { ...GOOD, storeName: 'delete' }, 400]
    ]) { r = await W.call('POST', '/api/admin/wipe', body); ok(r.status === status, `wipe refused with ${label} (${r.status})`); }
    const wrongW = mk(`${SW}.ys.test`); await wrongW.call('POST', '/api/login', { email: mailA, password: 'password-A1' }); wrongW.setCsrf('wrong');
    r = await wrongW.call('POST', '/api/admin/wipe', GOOD); ok(r.status === 403, 'wipe needs a CSRF token even with everything else right');
    r = await mk(`${SW}.ys.test`).call('POST', '/api/admin/wipe', GOOD); ok(r.status === 401, 'wipe needs a login');
    r = await WC.call('POST', '/api/admin/wipe', GOOD); ok(r.status === 403, 'a customer cannot wipe the store');
    // (a throwaway login on store A: replaying a cookie on another store invalidates that session, so don't use A's own)
    const throwaway = mk(`${SA}.ys.test`); await throwaway.call('POST', '/api/login', { email: mailA, password: 'password-A1' });
    const crossA = mk(`${SW}.ys.test`); crossA.setCookie(throwaway.getCookie());
    r = await crossA.call('POST', '/api/admin/wipe', GOOD); ok(r.status === 401, "another store's admin cookie cannot wipe this store");
    ok(await countOf('products') === 2 && await countOf('orders') === 1 && await countOf('users', 'AND NOT is_admin') === 1, 'nothing was deleted by any of the refused attempts');

    const inFlight = await insOrder('awaiting_payment', 'w2');
    r = await W.call('GET', '/api/admin/wipe-preview'); ok(r.json.counts.paymentsInProgress === 1 && /in progress/.test(r.json.blocked || ''), 'the preview warns that a payment is in progress');
    r = await W.call('POST', '/api/admin/wipe', GOOD); ok(r.status === 409 && await countOf('products') === 2, 'wipe is refused while a customer is part-way through paying, and nothing is deleted');
    await query('DELETE FROM orders WHERE id = $1', [inFlight]);

    r = await W.call('POST', '/api/admin/wipe', GOOD);
    ok(r.status === 200 && r.json.removed.products === 2 && r.json.removed.orders === 1 && r.json.kept.logins === 1 && r.json.disconnected === false, 'with everything right, the wipe succeeds and reports what it removed and that the logins were kept');
    const wipeRes = r;
    ok(wipeRes.json.loggedOut === true && wipeRes.json.homePageReleased === true && /^https?:\/\/[^/]+\/$/.test(wipeRes.json.redirect), 'the response says: signed out, home page released, and go to the site root (' + wipeRes.json.redirect + ')');
    const setCookies = (wipeRes.headers['set-cookie'] || []).join(' | ');
    ok(/ys\.sid=;/.test(setCookies) && /ys_store=;/.test(setCookies), 'the response clears the store login cookie and the remembered-store cookie');
    ok(!(await query('SELECT is_primary FROM companies WHERE id = $1', [idW])).rows[0].is_primary, 'the store is no longer the home page of the site');
    const ob = (await query('SELECT step, template, completed_at, data FROM onboarding_state WHERE company_id = $1', [idW])).rows[0];
    ok(ob.step === 2 && ob.template === null && ob.completed_at === null && JSON.stringify(ob.data) === '{}', 'the setup wizard is back at its start, like a brand-new store');
    r = await mk('ys.test').call('GET', '/api/store'); ok(r.json.platform === true, 'the root address is the platform again');
    r = await pa.call('GET', `/api/platform/stores/${idW}/onboarding`); ok(r.json.completed === false && r.json.step === 2, 'the owner dashboard offers "Continue setup" for it again');
    r = await W.call('GET', '/api/admin/products'); ok(r.status === 401, 'the owner is signed out of the store admin');
    r = await W.call('POST', '/api/login', { email: mailA, password: 'password-A1' }); ok(r.status === 200 && r.json.user.isAdmin, 'their login was kept: they can sign in again');
    ok(await countOf('products') === 0 && await countOf('product_images') === 0 && await countOf('product_categories') === 0 && await countOf('categories') === 0 && await countOf('inventory') === 0 && await countOf('inventory_log') === 0
      && await countOf('price_log') === 0 && await countOf('orders') === 0 && await countOf('payments') === 0, 'products, photos, categories, stock, logs, orders and payments are gone');
    ok(await countOf('users', 'AND is_admin') === 1 && await countOf('users', 'AND NOT is_admin') === 1, 'every login is kept: the admin and the customer');
    ok((await query('SELECT 1 FROM companies WHERE id = $1 AND slug = $2', [idW, SW])).rows.length === 1 && (await query('SELECT 1 FROM onboarding_state WHERE company_id = $1', [idW])).rows.length === 1, 'the store itself (name, address, setup record) is kept');
    ok((await countOf('settings', "AND key IN ('theme_published', 'ship_default', 'ship_reduced')")) === 0, 'the theme and delivery charges are gone');
    ok((await countOf('settings', "AND key = 'cfg_razorpay_key_id'")) === 1, 'the payment connection is kept by default');
    r = await W.call('GET', '/api/site-content'); ok(r.json.texts.hero_title === 'Welcome to Wipe Me' && !r.json.texts.brand_color, 'the homepage text is back to the starter wording and the custom colour is gone');
    r = await W.call('GET', '/api/store'); ok(r.json.theme.id === 'aurora' && r.json.store.color === null, 'the storefront is back to the original look');
    r = await W.call('GET', '/api/catalog'); ok(r.status === 200 && r.json.products.length === 0, 'the empty store still serves its shop');
    r = await W.call('GET', '/api/admin/products'); ok(r.status === 200 && r.json.products.length === 0, 'after signing in again the owner finds an empty store and can start again');
    r = await W.call('POST', '/api/admin/products', { name: 'Fresh Start', price: 10, quantity: 1 }); ok(r.status === 200 && r.json.product.sku === 'SKU-001', 'new products start numbering from SKU-001 again');
    r = await mk(`${SW}.ys.test`).call('POST', '/api/login', { email: 'wendy@test.dev', password: 'password-W1' }); ok(r.status === 200, 'a customer can still log in with their old email and password');
    r = await WC.call('GET', '/api/me'); ok(r.status === 200 && r.json.user.email === 'wendy@test.dev', "a customer's open session keeps working");
    r = await WC.call('GET', '/api/cart'); ok(r.status === 200 && r.json.items.length === 0, 'their saved cart was emptied (the products are gone)');
    const after = await elsewhere();
    ok(JSON.stringify(after) === JSON.stringify(elsewhereBefore), 'no other store lost or gained a single row (products, categories, customers, content, settings)');
    r = await A.call('GET', '/api/admin/products'); ok(r.json.products.length === 1, "store A still has its product");
    r = await B.call('GET', '/api/admin/products'); ok(r.json.products.length === 1, "store B still has its product");

    r = await W.call('POST', '/api/admin/wipe', { ...GOOD, disconnect: true }); ok(r.status === 200 && r.json.disconnected === true && r.json.homePageReleased === false && /\/platform\.html$/.test(r.json.redirect), 'a second wipe (store not the home page, also disconnecting accounts) works and points at the platform page');
    await W.call('POST', '/api/login', { email: mailA, password: 'password-A1' });
    ok((await countOf('settings', "AND key LIKE 'cfg%'")) === 0, 'the saved payment connection is removed when asked');
    r = await W.call('GET', '/api/admin/settings'); ok(r.json.fields.razorpay_key_id.set === false, 'the admin shows payments as not connected');

    section('Home page of the site');
    const SH = 'th' + run, SI = 'ti' + run;
    const root = () => mk('ys.test'), www = () => mk('www.ys.test');
    r = await pa.call('POST', '/api/platform/stores', { name: 'Home Shop', slug: SH }); ok(r.status === 200, 'a store is created that will finish setup first');
    const idH = r.json.store.id;
    r = await root().call('GET', '/api/store'); ok(r.json.platform === true, 'before any store finishes setup, the root address is the platform');
    r = await pa.call('PUT', `/api/platform/stores/${idH}/onboarding`, { step: 3 }); ok(r.json.homePage === false, 'saving progress does not claim the home page');
    r = await root().call('GET', '/api/store'); ok(r.json.platform === true, 'the root is still the platform while setup is unfinished');
    r = await pa.call('PUT', `/api/platform/stores/${idH}/onboarding`, { complete: true }); ok(r.json.homePage === true && /\/$/.test(r.json.homeUrl), 'finishing setup makes the store the home page of the site');
    r = await root().call('GET', '/api/store'); ok(r.json.platform === false && r.json.store.slug === SH && r.json.primary === true && r.json.preview === true, "the site's root address now serves that store");
    r = await www().call('GET', '/api/store'); ok(r.json.store && r.json.store.slug === SH, 'www serves it too');
    r = await root().call('GET', '/api/catalog'); ok(r.status === 200, 'the store API works at the root address');
    r = await root().call('GET', '/api/platform/csrf'); ok(r.status === 200 && r.json.csrfToken, 'the platform API is still reachable at the root address');
    r = await pa.call('GET', '/api/platform/me'); ok(r.json.stores.find((s) => s.id === idH).isHome === true, 'the owner dashboard marks it as the home page');
    r = await mk(`${SH}.ys.test`).call('GET', '/api/store'); ok(r.json.store.slug === SH && !r.json.primary, 'the store still answers at its own address too');
    r = await mk(`${SA}.ys.test`).call('GET', '/api/store'); ok(r.json.store.slug === SA, 'other stores are unaffected at their own addresses');

    r = await pb.call('POST', '/api/platform/stores', { name: 'Second Shop', slug: SI }); const idI = r.json.store.id;
    r = await pb.call('PUT', `/api/platform/stores/${idI}/onboarding`, { complete: true }); ok(r.json.homePage === false, 'a second store finishing setup does NOT take the home page');
    r = await root().call('GET', '/api/store'); ok(r.json.store.slug === SH, 'the home page is still the first store');
    const H = mk(`${SH}.ys.test`); await H.call('POST', '/api/login', { email: mailA, password: 'password-A1' });
    const I = mk(`${SI}.ys.test`); await I.call('POST', '/api/login', { email: mailB, password: 'password-B1' });
    r = await H.call('GET', '/api/admin/settings'); ok(r.json.homePage.isHome === true && r.json.homePage.taken === false, 'Settings: the home-page store sees that it is the home page');
    r = await I.call('GET', '/api/admin/settings'); ok(r.json.homePage.isHome === false && r.json.homePage.taken === true, 'Settings: the other store sees that the home page is taken');
    r = await I.call('POST', '/api/admin/home-page', { use: true }); ok(r.status === 409, 'the other store cannot take the home page');
    r = await I.call('POST', '/api/admin/home-page', { use: 'yes' }); ok(r.status === 400, 'an invalid request is refused');
    r = await I.call('POST', '/api/admin/home-page', { use: false }); r = await root().call('GET', '/api/store'); ok(r.json.store.slug === SH, "releasing from a store that is not the home page does not release someone else's");
    const wrongH = mk(`${SH}.ys.test`); await wrongH.call('POST', '/api/login', { email: mailA, password: 'password-A1' }); wrongH.setCsrf('wrong');
    r = await wrongH.call('POST', '/api/admin/home-page', { use: false }); ok(r.status === 403, 'changing the home page needs a CSRF token');
    r = await mk(`${SH}.ys.test`).call('POST', '/api/admin/home-page', { use: false }); ok(r.status === 401, 'changing the home page needs a login');
    r = await H.call('POST', '/api/admin/home-page', { use: false }); ok(r.status === 200, 'the home-page store can release it');
    r = await root().call('GET', '/api/store'); ok(r.json.platform === true, 'and the platform is back at the root address');
    r = await I.call('POST', '/api/admin/home-page', { use: true }); ok(r.status === 200, 'the other store can claim it now that it is free');
    r = await root().call('GET', '/api/store'); ok(r.json.store.slug === SI, 'the root address now serves the other store');
    r = await H.call('POST', '/api/admin/home-page', { use: true }); ok(r.status === 409, 'and the first store cannot simply take it back');
    let secondFailed = false;
    try { await query('UPDATE companies SET is_primary = true WHERE id = $1', [idH]); } catch (e) { secondFailed = e.code === '23505'; }
    ok(secondFailed, 'the database itself refuses a second home-page store');

    process.env.STORE_URL_MODE = 'path'; process.env.PLATFORM_DOMAIN = 'ys.vercel.app'; tenant.forgetCompany();
    const P2 = mk('ys.vercel.app');
    r = await P2.call('GET', '/api/store'); ok(r.json.store && r.json.store.slug === SI && r.json.primary === true, '(path mode) with no store chosen in the browser, the home page is the primary store');
    await P2.call('GET', `/s/${SH}`); r = await P2.call('GET', '/api/store'); ok(r.json.store.slug === SH && !r.json.primary, 'a store chosen with /s/<store> still takes precedence in that browser');
    await P2.call('GET', '/s/exit'); r = await P2.call('GET', '/api/store'); ok(r.json.store.slug === SI && r.json.primary === true, '/s/exit returns to the home page store');
    r = await P2.call('GET', '/api/platform/slug-check?slug=free-' + run); ok(r.status === 200 && r.json.available === true, 'the platform API stays reachable on the home page host');
    process.env.STORE_URL_MODE = 'subdomain'; process.env.PLATFORM_DOMAIN = 'ys.test'; tenant.forgetCompany();
    await query('UPDATE companies SET is_primary = false'); tenant.forgetCompany(); // leave the site without a home page, as the tests found it

    // The owner platform is switched off when PLATFORM_ENABLED=0
    process.env.PLATFORM_ENABLED = '0';
    r = await P2.call('POST', '/api/platform/login', { email: mailA, password: 'password-A1' }); ok(r.status === 404, 'with the platform switched off, owner login does not exist');
    r = await P2.call('POST', '/api/platform/signup', { name: 'x', email: 'nobody@example.com', password: 'password-1', confirmPassword: 'password-1' }); ok(r.status === 404, 'and nobody can sign up');
    r = await P2.call('GET', '/api/platform/me'); ok(r.status === 404, 'and the platform API is gone');
    r = await P2.call('GET', '/api/store'); ok(!r.json.platformUrl, 'stores are no longer told about a platform page');
    delete process.env.PLATFORM_ENABLED;

    console.log(`\nAll ${checks} checks passed.`);
  } catch (e) {
    console.error('\n' + (e.stack || e.message)); process.exitCode = 1;
  }
  // Remove everything the test created (all tables cascade from the company).
  try {
    await query("DELETE FROM companies WHERE slug = ANY($1)", [[SA, SB, 'tg' + run, 'tw' + run, 'tx' + run, 'th' + run, 'ti' + run]]);
    await query('DELETE FROM platform_owners WHERE email = ANY($1)', [[mailA, mailB]]);
    if (prevHome) await query('UPDATE companies SET is_primary = true WHERE id = $1', [prevHome.id]);
  } catch (e) { console.error('Cleanup failed:', e.message); }
  server.close();
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});
