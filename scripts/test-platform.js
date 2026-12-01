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
  return { call, setCookie, getCookie: () => cookie };
}

const server = http.createServer(app).listen(0, async () => {
  const port = server.address().port;
  const mk = (h) => { const c = client(h); return { ...c, call: (m, p, b) => c.call(port, m, p, b) }; };
  try {
    section('Platform');
    const pa = mk('ys.test'), pb = mk('www.ys.test');
    let r = await pa.call('GET', '/api/store'); ok(r.json.platform === true, 'platform address reports itself as the platform');
    r = await pa.call('GET', '/api/catalog'); ok(r.status === 404, 'store API is not served on the platform address');
    r = await pa.call('POST', '/api/platform/signup', { name: 'Alice', email: mailA, password: 'password-A1', confirmPassword: 'password-A1' }); ok(r.status === 200, 'owner A signs up');
    r = await pa.call('POST', '/api/platform/signup', { name: 'X', email: mailA, password: 'password-A1', confirmPassword: 'password-A1' }); ok(r.status === 409, 'duplicate owner email rejected');
    r = await pa.call('GET', '/api/platform/slug-check?slug=www'); ok(!r.json.available, 'reserved store address refused');
    r = await pa.call('POST', '/api/platform/stores', { name: 'Alpha Shop', slug: SA }); ok(r.status === 200 && r.json.store.adminUrl === `http://ys.test/admin`.replace('ys.test', `${SA}.ys.test`), 'owner A creates a store → ' + r.json.store.adminUrl);
    r = await pa.call('POST', '/api/platform/stores', { name: 'Dup', slug: SA }); ok(r.status === 409 || r.status === 400, 'duplicate store address rejected');
    await pb.call('POST', '/api/platform/signup', { name: 'Bob', email: mailB, password: 'password-B1', confirmPassword: 'password-B1' });
    r = await pb.call('POST', '/api/platform/stores', { name: 'Beta Shop', slug: SB }); ok(r.status === 200, 'owner B creates a store');
    r = await pb.call('GET', '/api/platform/me'); ok(r.json.stores.length === 1 && r.json.stores[0].slug === SB, 'owner B only sees their own stores');

    section('Store addresses');
    const A = mk(`${SA}.ys.test`), B = mk(`${SB}.ys.test`), X = mk('nope-' + run + '.ys.test');
    r = await X.call('GET', '/api/store'); ok(r.status === 404, 'unknown store → 404');
    r = await A.call('GET', '/api/store'); ok(r.json.store.name === 'Alpha Shop', 'store info');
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
    r = await P.call('GET', `/s/${SB}`); r = await P.call('GET', '/api/catalog'); ok(r.json.products[0].price === 999, 'switching store switches the data');
    r = await mk('ys.vercel.app').call('GET', `/s/${SA}//evil.com`); ok(r.status === 302 && r.headers.location === '/evil.com', 'no open redirect through //');
    r = await mk('ys.vercel.app').call('GET', '/s/does-not-exist-' + run); ok(r.status === 404, 'unknown store in path mode → 404');
    r = await P.call('GET', '/api/platform/me'); ok(r.status === 401, 'platform API stays reachable while a store is selected');
    r = await P.call('POST', '/api/platform/stores', { name: 'Gamma', slug: 'tg' + run }); r = await mk('ys.vercel.app').call('GET', '/api/platform/slug-check?slug=tc' + run); ok(r.json.available, 'slug check works in path mode');

    section('Concurrency');
    process.env.STORE_URL_MODE = 'subdomain'; process.env.PLATFORM_DOMAIN = 'ys.test'; tenant.forgetCompany();
    const hosts = [`${SA}.ys.test`, `${SB}.ys.test`];
    const want = { [hosts[0]]: 100, [hosts[1]]: 999 };
    const results = await Promise.all(Array.from({ length: 80 }, (_, i) => { const h = hosts[i % 2]; return mk(h).call('GET', '/api/catalog').then((x) => ({ h, x })); }));
    ok(results.every(({ h, x }) => x.status === 200 && x.json.products.length === 1 && x.json.products[0].price === want[h]), '80 interleaved requests each returned the right store');

    console.log(`\nAll ${checks} checks passed.`);
  } catch (e) {
    console.error('\n' + (e.stack || e.message)); process.exitCode = 1;
  }
  // Remove everything the test created (all tables cascade from the company).
  try {
    await query("DELETE FROM companies WHERE slug = ANY($1)", [[SA, SB, 'tg' + run]]);
    await query('DELETE FROM platform_owners WHERE email = ANY($1)', [[mailA, mailB]]);
  } catch (e) { console.error('Cleanup failed:', e.message); }
  server.close();
  setTimeout(() => process.exit(process.exitCode || 0), 200);
});
