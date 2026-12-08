// YouSellUp backend — multi-tenant, Vercel serverless deployment.
//
// Many stores share this one app and one database. The store for a request is
// worked out from the hostname (see _lib/tenant.js); every table has a company_id
// and every query below filters on companyId().
//
// One Express app run as a single Vercel serverless function, talking to
// Supabase Postgres (a serverless function's disk is ephemeral, so nothing
// persists locally).
//
// vercel.json rewrites every /api/* request to this function; Express's own
// router below still sees the original path (e.g. /api/login).
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { sql, query, transaction } = require('./_lib/db');
const PgSessionStore = require('./_lib/pgSessionStore');
const { getProduct, getProducts, getProductBySlug, listCatalog, listAll } = require('./_lib/catalog');
const { sendOrderConfirmation, sendShippedEmail, verifySmtp } = require('./_lib/email');
const { checkPincode, hasToken, verifyToken } = require('./_lib/delhivery');
const { runWith, companyId, currentCompany, resolveHost, getConfig, saveConfig, forgetCompany, platformDomain, platformUrl, platformEnabled, pathMode, STORE_COOKIE, findCompanyBySlug, validateSlug, CONFIG_FIELDS } = require('./_lib/tenant');
const registerPlatform = require('./_lib/platform');
const themes = require('./_lib/themes');
const { FIELDS: CMS_FIELDS, BY_KEY: CMS_BY_KEY, GROUPS: CMS_GROUPS } = require('./_lib/cms');
const { shippingForStateCode, getShippingCharges, saveShippingCharges, MAX_CHARGE } = require('./_lib/shipping');
const Razorpay = require('razorpay');
const { isEmptyAddress, parseAddress, serializeAddress, addressParts, formatAddress, STATE_BY_CODE } = require('./_lib/address');

// The customer doesn't pick a state: fill it in from the state Delhivery
// reports for the PIN code (left blank if that can't be determined).
async function fillState(value) {
  if (value.state && value.city) return value;
  const r = await checkPincode(value.pincode);
  const out = { ...value };
  const state = r && STATE_BY_CODE[r.stateCode];
  if (!out.state && state) out.state = state;
  if (!out.city && r && r.district) out.city = r.district;
  return out;
}

const app = express();
const ON_VERCEL = !!process.env.VERCEL;
const IS_PROD = process.env.NODE_ENV === 'production' || ON_VERCEL;

// Refuse to sign sessions with a secret anyone can read in the repo. Answer
// every request with a clear JSON error instead of crashing the function.
const MISSING_ENV = [];
if (ON_VERCEL && !process.env.SESSION_SECRET) MISSING_ENV.push('SESSION_SECRET');
if (!process.env.SUPABASE_DB_URL && !(process.env.SUPABASE_DB_HOST && process.env.SUPABASE_DB_USER && process.env.SUPABASE_DB_PASSWORD)) {
  MISSING_ENV.push('SUPABASE_DB_HOST / SUPABASE_DB_USER / SUPABASE_DB_PASSWORD');
}
if (MISSING_ENV.length) {
  app.use((req, res) => res.status(500).json({
    error: 'Server is not configured: missing ' + MISSING_ENV.join(', ') + '. Add them in Vercel → Project Settings → Environment Variables, then redeploy.'
  }));
  module.exports = app;
  return;
}
if (!ON_VERCEL && !process.env.SESSION_SECRET) {
  console.warn('Using a dev-only session secret. Set SESSION_SECRET before deploying.');
}

if (ON_VERCEL) app.set('trust proxy', 1); // behind Vercel's edge network

// Wraps an async route handler so a rejected promise becomes a clean 500
// instead of an unhandled rejection (Express 4 doesn't do this for you).
function ah(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((err) => {
      console.error(err);
      if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
    });
  };
}

// NOTE: this site's pages use inline <script> blocks (not a build step /
// bundler), so scriptSrc has to allow 'unsafe-inline' or every page breaks.
// This CSP still blocks loading script/style/fonts/images from any
// *external* attacker-controlled domain, and the httpOnly session cookie
// can't be read by injected JS either way — real defense-in-depth still
// comes from escaping output (done throughout) rather than from this header.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"]
    }
  }
}));

// Path mode: /s/<slug>[/page] picks a store (remembered in a cookie) and carries on to the page.
app.get(/^\/s\/([a-z0-9-]{3,40})(\/[^?]*)?$/, ah(async (req, res) => {
  if (!pathMode()) return res.status(404).end();
  const slug = req.params[0];
  // /s/exit: stop showing this browser's remembered store and go back to the platform
  if (slug === 'exit') { res.clearCookie(STORE_COOKIE, { path: '/' }); return res.redirect(302, platformEnabled() ? '/platform.html' : '/'); }
  const company = validateSlug(slug) ? null : await findCompanyBySlug(slug);
  if (!company || company.status !== 'active') {
    return res.status(404).type('html').send('<!doctype html><title>Store not found</title><p style="font-family:sans-serif;text-align:center;margin-top:30vh">Store not found.</p>');
  }
  res.cookie(STORE_COOKIE, slug, { httpOnly: true, sameSite: 'lax', secure: IS_PROD, path: '/', maxAge: 30 * 24 * 60 * 60 * 1000 });
  const rest = (req.params[1] || '/').replace(/^\/+/, '/'); // never "//host" (open redirect)
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(302, rest + qs);
}));

// rawBody is kept so the Razorpay webhook signature can be checked against the exact bytes sent.
const keepRawBody = (req, res, buf) => { req.rawBody = buf; };
const smallJson = express.json({ limit: '100kb', verify: keepRawBody });
const photoJson = express.json({ limit: '4.4mb', verify: keepRawBody }); // admin photo uploads (base64)
app.use((req, res, next) => (/^\/api\/admin\/(products\/\d+\/images|images\/\d+\/replace|site-image\/[a-z0-9_]+)$/.test(req.path) ? photoJson : smallJson)(req, res, next));
// Two separate logins with two cookies: the platform (store owners, /api/platform/*) and the stores
// (customers and store admins, everything else). On a host that serves both (path mode, *.vercel.app) this keeps
// them apart, so opening your store does not log you out of the platform, and back again.
const sessionStore = new PgSessionStore();
const makeSession = (name) => session({
  store: sessionStore,
  name,
  secret: process.env.SESSION_SECRET || 'ys-dev-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_PROD,
    maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
  }
});
const storeSession = makeSession('ys.sid'), platformSession = makeSession('ys.platform');
app.use((req, res, next) => (req.path.startsWith('/api/platform/') ? platformSession : storeSession)(req, res, next));

// ---------- Customer details (phone, Instagram) ----------
// Columns are added the first time a request needs them (safe to repeat; `npm run init-db` adds them too).
let customerColumns = null;
function ensureCustomerColumns() {
  if (!customerColumns) {
    customerColumns = (async () => {
      await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT');
      await query('ALTER TABLE users ADD COLUMN IF NOT EXISTS instagram TEXT');
      await query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS guest_instagram TEXT');
      await query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS details_edited_at TIMESTAMPTZ');
      await query('CREATE INDEX IF NOT EXISTS orders_instagram_idx ON orders (company_id, guest_instagram)');
    })().catch((err) => { customerColumns = null; throw err; });
  }
  return customerColumns;
}
// An Instagram username typed as "name", "@name" or a profile link → { value } (lower case, or null) or { error }.
function cleanInstagram(v) {
  if (v == null || v === '') return { value: null };
  if (typeof v !== 'string') return { error: 'Please enter a valid Instagram username, or leave it blank.' };
  let t = v.trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '');
  if (!t) return { value: null };
  if (!/^[A-Za-z0-9._]{1,30}$/.test(t)) return { error: 'Please enter a valid Instagram username, or leave it blank.' };
  return { value: t.toLowerCase() };
}

// ---------- Which store is this request for? ----------
// Decided by hostname (see _lib/tenant.js). It runs after body parsing and the
// session on purpose: AsyncLocalStorage context is lost across body-parser's
// stream callbacks, so the store is only set once those are done, and from then
// on every helper can call companyId().
//   platform host → only /api/platform/* and /api/store
//   store host    → everything else, scoped to that store
app.use(ah(async (req, res, next) => {
  const found = await resolveHost(req);
  const platformPath = req.path === '/api/store' || req.path.startsWith('/api/platform/');
  if (found.platform) {
    if (!platformPath) return res.status(404).json({ error: 'There is no store at this address.' });
    req.platformHost = true;
    return next();
  }
  const company = found.company;
  if (!company || company.status !== 'active' || req.path.startsWith('/api/platform/')) {
    return res.status(404).json({ error: 'This store does not exist or is not available.' });
  }
  // A session belongs to one store. If this one was made for another (or before
  // stores existed), drop whatever it was carrying — login, cart, orders.
  const s = req.session;
  if (s.companyId !== company.id && (s.userId || s.ownerId || s.cart || s.guestOrderIds || s.pendingOrderId)) {
    for (const k of ['userId', 'ownerId', 'cart', 'guestOrderIds', 'pendingOrderId', 'csrfToken']) delete s[k];
  }
  req.preview = !!found.preview;
  req.primary = !!found.primary; // this request reached the store through the site's home page
  return runWith(company, next);
}));
app.use(ah(async (req, res, next) => { if (!req.platformHost && req.path.startsWith('/api/')) await ensureCustomerColumns(); next(); }));

// (Image URLs carry &s=<store> only so browsers never share a cached image between two stores on one host.)
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
app.get('/api/store', ah(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.platformHost) return res.json({ platform: true });
  const c = currentCompany();
  // Branding every page needs straight away: the accent colour and the logo.
  const [{ rows }, themeRows] = await Promise.all([
    query("SELECT key, value, (image_data IS NOT NULL) AS has_image, version FROM site_content WHERE company_id = $1 AND key IN ('brand_color', 'logo_image', 'favicon_image')", [c.id]),
    query("SELECT key, value FROM settings WHERE company_id = $1 AND key IN ('theme_published', 'theme_draft')", [c.id])
  ]);
  const color = (rows.find((r) => r.key === 'brand_color') || {}).value;
  const logo = rows.find((r) => r.key === 'logo_image' && r.has_image);
  const favicon = rows.find((r) => r.key === 'favicon_image' && r.has_image);
  // The theme: the published one. A logged-in admin of THIS store previewing (?preview=1) sees their draft instead.
  const saved = (k) => { const r = themeRows.rows.find((x) => x.key === k); try { return r ? JSON.parse(r.value) : null; } catch { return null; } };
  let chosen = saved('theme_published');
  let previewing = false;
  if (req.query.preview === '1' && await isStoreAdmin(req)) {
    const draft = saved('theme_draft');
    if (draft) { chosen = draft; previewing = true; }
  }
  res.json({
    platform: false, preview: !!req.preview, primary: !!req.primary, platformUrl: platformUrl(req) || null,
    store: {
      name: c.name, slug: c.slug,
      color: color && COLOR_RE.test(color) ? color : null,
      logo: logo ? `/api/site-image/logo_image?v=${logo.version}&s=${c.slug}` : null,
      favicon: favicon ? `/api/site-image/favicon_image?v=${favicon.version}&s=${c.slug}` : null
    },
    theme: { ...themes.forStorefront(chosen), previewing }
  });
}));

// ---------- CSRF (synchronizer token pattern) ----------
function ensureCsrfToken(req) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }
  if (currentCompany()) req.session.companyId = currentCompany().id; // a session only ever belongs to one store
  return req.session.csrfToken;
}

function requireCsrf(req, res, next) {
  const token = req.get('X-CSRF-Token');
  if (!token || !req.session.csrfToken || token !== req.session.csrfToken) {
    return res.status(403).json({ error: 'Could not verify request. Please refresh the page and try again.' });
  }
  next();
}

// ---------- Rate limiting on auth endpoints ----------
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.AUTH_RATE_LIMIT) || 10, // (raised only by the test suite)
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again in a few minutes.' }
});

const lightLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again in a few minutes.' }
});
const checkoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many orders from this connection. Please try again in a few minutes.' }
});

registerPlatform(app, { ah, authLimiter, lightLimiter, requireCsrf, ensureCsrfToken });

// ---------- Data access (Postgres via Supabase) ----------

async function findUserByEmail(email) {
  const { rows } = await sql`SELECT * FROM users WHERE company_id = ${companyId()} AND email = ${email}`;
  return rows[0] || null;
}

// Who to email about an order: the address given at checkout (if any),
// under the customer's name.
async function orderContact(order) {
  if (!order.user_id) return { name: order.guest_name, email: order.guest_email };
  const u = await findUserById(order.user_id);
  return { name: u ? u.name : '', email: order.guest_email || null };
}

async function findUserById(id) {
  const { rows } = await sql`SELECT id, name, email, address, phone, instagram, cart, is_admin, created_at FROM users WHERE company_id = ${companyId()} AND id = ${id}`;
  return rows[0] || null;
}

async function insertUser(name, email, passwordHash, address) {
  const { rows } = await sql`
    INSERT INTO users (company_id, name, email, password_hash, address)
    VALUES (${companyId()}, ${name}, ${email}, ${passwordHash}, ${address})
    RETURNING id, name, email, address, cart, created_at
  `;
  return rows[0];
}

async function updateAddress(userId, address) {
  await sql`UPDATE users SET address = ${address} WHERE id = ${userId} AND company_id = ${companyId()}`;
}

async function writeCart(userId, productIds) {
  await sql`UPDATE users SET cart = ${JSON.stringify(productIds)} WHERE id = ${userId} AND company_id = ${companyId()}`;
}

async function findOrdersByUser(userId) {
  const { rows } = await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND user_id = ${userId} AND status = 'paid' ORDER BY created_at DESC`;
  return rows;
}

async function findOrderById(id, userId) {
  const numericId = parseInt(id, 10);
  if (Number.isNaN(numericId)) return null;
  const { rows } = await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND id = ${numericId} AND user_id = ${userId} AND status = 'paid'`;
  return rows[0] || null;
}

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    address: formatAddress(row.address),
    addressParts: addressParts(row.address),
    phone: row.phone || '',
    instagram: row.instagram || '',
    isAdmin: !!row.is_admin,
    createdAt: row.created_at
  };
}

function publicOrder(row) {
  return {
    id: row.id,
    items: JSON.parse(row.items),
    subtotal: Number(row.total) - Number(row.shipping || 0), // items only
    shipping: Number(row.shipping || 0),                     // delivery charge
    total: row.total,                                        // what was paid: items + delivery
    address: row.address,
    phone: row.phone || null,
    instagram: row.guest_instagram || '',
    email: row.guest_email || '',
    name: row.guest_name || '',
    guest: !row.user_id,
    canEdit: row.status === 'paid' && !row.fulfilled,
    status: row.status,
    createdAt: row.created_at
  };
}

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'You need to be logged in.' });
  next();
}

// ---------- Cart helpers ----------
// Cart is stored as a JSON array of product_id strings on the user row —
// a repeated id represents quantity > 1. Kept deliberately simple rather
// than a separate cart_items table.
async function readCart(userId) {
  const row = await findUserById(userId);
  if (!row || !row.cart) return [];
  try {
    const arr = JSON.parse(row.cart);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// Logged-in users keep their cart on their account row; guests keep it in
// their session. Both are the same flat list of product ids.
const MAX_CART_ITEMS = 100;
async function readCartFor(req) {
  if (req.session.userId) return readCart(req.session.userId);
  const arr = req.session.cart;
  return Array.isArray(arr) ? arr.filter((id) => typeof id === 'string') : [];
}
async function writeCartFor(req, productIds) {
  if (req.session.userId) return writeCart(req.session.userId, productIds);
  req.session.cart = productIds;
}

// Turns a flat list of product ids into priced, named line items using the
// server-side catalog — never trust a price the browser sends us.
async function summarizeCart(productIds) {
  const counts = new Map();
  productIds.forEach((id) => counts.set(id, (counts.get(id) || 0) + 1));
  const catalog = await getProducts([...counts.keys()]);

  const items = [];
  let totalPaise = 0; // whole paise, so prices like 199.50 add up exactly

  counts.forEach((qty, productId) => {
    const product = catalog.get(productId);
    if (!product || product.price == null) return; // silently drop stale/unknown/hidden products
    const linePaise = Math.round(product.price * 100) * qty;
    totalPaise += linePaise;
    items.push({
      productId,
      slug: product.slug,
      name: product.name,
      price: product.price,
      image: product.image,
      qty,
      lineTotal: linePaise / 100
    });
  });

  return { items, total: totalPaise / 100 };
}

// ---------- Auth API ----------
const MAX_PASSWORD_BYTES = 72; // bcrypt silently ignores anything past 72 bytes
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Compared against when the email is unknown, so "no such user" costs the
// same time as "wrong password" and login timing doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('ff-dummy-password', 10);

// Issues a fresh session id on login/signup (prevents session fixation).
// A guest's cart and order ids are carried over into the new session/account.
async function startSession(req, userId) {
  const guestCart = Array.isArray(req.session.cart) ? req.session.cart : [];
  const guestOrderIds = Array.isArray(req.session.guestOrderIds) ? req.session.guestOrderIds : [];
  await new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
  req.session.userId = userId;
  req.session.companyId = companyId();
  if (guestOrderIds.length) req.session.guestOrderIds = guestOrderIds;
  if (guestCart.length) {
    const merged = (await readCart(userId)).concat(guestCart).slice(0, MAX_CART_ITEMS);
    await writeCart(userId, merged);
  }
}

app.post('/api/signup', authLimiter, ah(async (req, res) => {
  const { name, email, password, confirmPassword, address } = req.body || {};

  if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string'
      || !name.trim() || !email.trim() || !password) {
    return res.status(400).json({ error: 'Name, email and password are required.' });
  }
  if (password !== confirmPassword) {
    return res.status(400).json({ error: 'Passwords do not match.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }
  if (Buffer.byteLength(password) > MAX_PASSWORD_BYTES) {
    return res.status(400).json({ error: 'Password is too long (max 72 characters).' });
  }

  const normalizedEmail = email.toLowerCase().trim();
  const trimmedName = name.trim();
  let storedAddress = null;
  if (!isEmptyAddress(address)) {
    const parsed = parseAddress(address);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    storedAddress = serializeAddress(await fillState(parsed.value));
  }
  if (!EMAIL_RE.test(normalizedEmail) || normalizedEmail.length > 254) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (trimmedName.length > 100) {
    return res.status(400).json({ error: 'Name is too long.' });
  }

  if (await findUserByEmail(normalizedEmail)) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }

  const passwordHash = await bcrypt.hash(password, 10);
  let user;
  try {
    user = await insertUser(trimmedName, normalizedEmail, passwordHash, storedAddress);
  } catch (err) {
    // Two simultaneous signups with the same email: the UNIQUE constraint wins.
    if (err.code === '23505') {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    throw err;
  }

  await startSession(req, user.id);
  res.json({ user: publicUser(user), csrfToken: ensureCsrfToken(req) });
}));

app.post('/api/login', authLimiter, ah(async (req, res) => {
  const { email, password } = req.body || {};

  if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  const normalizedEmail = email.toLowerCase().trim().slice(0, 254);
  const ip = String(req.ip || '').slice(0, 64);

  // Throttle guessing across all serverless instances: too many recent failures
  // from this address, or against this account, and we don't even check the password.
  const recent = (await query(
    `SELECT count(*) FILTER (WHERE ip = $1)::int AS by_ip, count(*) FILTER (WHERE email = $2)::int AS by_email
       FROM auth_attempts WHERE company_id = $3 AND created_at > now() - interval '15 minutes' AND (ip = $1 OR email = $2)`,
    [ip, normalizedEmail, companyId()]
  )).rows[0];
  if (recent.by_ip >= 10 || recent.by_email >= 30) {
    return res.status(429).json({ error: 'Too many failed attempts. Please try again in 15 minutes.' });
  }

  const row = await findUserByEmail(normalizedEmail);
  const ok = await bcrypt.compare(password, row ? row.password_hash : DUMMY_HASH);

  if (!row || !ok) {
    await query('INSERT INTO auth_attempts (company_id, email, ip) VALUES ($1, $2, $3)', [companyId(), normalizedEmail, ip]);
    if (Math.random() < 0.05) await query("DELETE FROM auth_attempts WHERE created_at < now() - interval '1 day'");
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  await query('DELETE FROM auth_attempts WHERE company_id = $1 AND email = $2', [companyId(), normalizedEmail]);

  await startSession(req, row.id);
  res.json({ user: publicUser(row), csrfToken: ensureCsrfToken(req) });
}));

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('ys.sid');
    res.json({ ok: true });
  });
});

app.get('/api/me', ah(async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ user: null });
  const row = await findUserById(req.session.userId);
  if (!row) return res.status(401).json({ user: null });
  res.json({ user: publicUser(row), csrfToken: ensureCsrfToken(req) });
}));

// Guests have no login to hand them a CSRF token, so the browser fetches one
// (and with it a session) only when it's about to change something.
app.get('/api/csrf', lightLimiter, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ csrfToken: ensureCsrfToken(req) });
});

// ---------- "Notify me" requests ----------
// Saved in notify_requests (view them in Supabase → Table Editor). Asking twice
// for the same product with the same email is quietly treated as one request.
const notifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again in a few minutes.' }
});
app.post('/api/notify', notifyLimiter, requireCsrf, ah(async (req, res) => {
  const { email, productId } = req.body || {};
  const clean = typeof email === 'string' ? email.toLowerCase().trim() : '';
  if (!clean || !EMAIL_RE.test(clean) || clean.length > 254) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (typeof productId !== 'string') return res.status(400).json({ error: 'Unknown product.' });
  // The product name comes from the database, not from the browser.
  const { rows } = await sql`SELECT sku, product_name FROM products WHERE company_id = ${companyId()} AND sku = ${productId}`;
  if (!rows[0]) return res.status(404).json({ error: 'Unknown product.' });
  await sql`
    INSERT INTO notify_requests (company_id, email, product_sku, product_name)
    VALUES (${companyId()}, ${clean}, ${rows[0].sku}, ${rows[0].product_name})
    ON CONFLICT (company_id, email, product_sku) DO NOTHING
  `;
  res.json({ ok: true });
}));

// ---------- Delivery serviceability (Delhivery) ----------
app.get('/api/serviceability/:pincode', lightLimiter, ah(async (req, res) => {
  const pin = String(req.params.pincode);
  if (!/^[1-9][0-9]{5}$/.test(pin)) {
    return res.status(400).json({ error: 'Enter a valid 6-digit PIN code.' });
  }
  if (!(await hasToken())) {
    return res.status(503).json({ error: 'Delivery check is not available right now.' });
  }
  const result = await checkPincode(pin);
  if (!result) {
    return res.status(502).json({ error: 'Could not check delivery right now. Please try again.' });
  }
  // The delivery charge is set by the state Delhivery reports for this PIN.
  res.json({ pincode: pin, ...result, state: STATE_BY_CODE[result.stateCode] || null, shipping: result.serviceable ? await shippingForStateCode(result.stateCode) : null });
}));

// ---------- Storefront catalog (public, read-only) ----------
// Everything the shop grid and product pages show comes from here, so changes
// made in /admin (price, stock, photos, new products) appear straight away.
const publicProduct = (p) => ({
  sku: p.sku, slug: p.slug, name: p.name, price: p.price, description: p.description,
  categories: p.categories.filter((c) => c.active).map((c) => ({ name: c.name, slug: c.slug })),
  colour: p.colour, size: p.size, group: p.group, image: p.image,
  inStock: p.available > 0
});

app.get('/api/catalog', ah(async (req, res) => {
  await sweepStale();
  // The category filters for the shop page: visible categories that have at least one product, in the admin's order.
  const [listed, { rows }] = await Promise.all([
    listCatalog(),
    query('SELECT name, slug FROM categories WHERE company_id = $1 AND active ORDER BY sort_order, id', [companyId()])
  ]);
  const products = listed.map(publicProduct);
  const categories = rows
    .map((c) => ({ name: c.name, slug: c.slug, count: products.filter((p) => p.categories.some((pc) => pc.slug === c.slug)).length }))
    .filter((c) => c.count > 0);
  res.set('Cache-Control', 'no-store');
  res.json({ products, categories });
}));

app.get('/api/products/:slug', ah(async (req, res) => {
  const slug = String(req.params.slug);
  if (!/^[a-z0-9-]{1,100}$/.test(slug)) return res.status(404).json({ error: 'Product not found.' });
  await sweepStale(); // before reading stock, so a lapsed hold shows as available
  const product = await getProductBySlug(slug);
  if (!product) return res.status(404).json({ error: 'Product not found.' });
  const { rows } = await query(
    `SELECT COALESCE(url, '/api/images/' || id) AS url FROM product_images WHERE product_id = $1 ORDER BY position, id`,
    [product.id]
  );
  res.set('Cache-Control', 'no-store');
  res.json({ product: { ...publicProduct(product), images: rows.map((r) => r.url) } });
}));

// A photo uploaded through /admin. Safe to cache forever: a photo's id never changes its content.
app.get('/api/images/:id', ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return res.status(404).end();
  const { rows } = await query('SELECT data, content_type FROM product_images WHERE id = $1 AND company_id = $2 AND data IS NOT NULL', [id, companyId()]);
  if (!rows[0]) return res.status(404).end();
  res.set({
    'Content-Type': rows[0].content_type,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'Content-Security-Policy': "default-src 'none'; sandbox"
  });
  res.send(rows[0].data);
}));

// ---------- Product groups ----------
// Public: the other products in the same group as :slug (e.g. all lip tints),
// so a product page can offer them as options.
app.get('/api/products/:slug/group', ah(async (req, res) => {
  const slug = String(req.params.slug);
  if (!/^[a-z0-9-]{1,100}$/.test(slug)) return res.status(404).json({ error: 'Unknown product.' });
  const { rows } = await sql`
    SELECT slug, product_name, colour, size, link, sku, product_group FROM products
    WHERE company_id = ${companyId()}
      AND product_group = (SELECT product_group FROM products WHERE company_id = ${companyId()} AND slug = ${slug})
      AND product_group IS NOT NULL AND active
    ORDER BY sort_order NULLS LAST, id
  `;
  const images = await getProducts(rows.map((r) => r.sku));
  res.set('Cache-Control', 'public, max-age=30');
  res.json({
    group: rows[0] ? rows[0].product_group : null,
    items: rows.map((r) => ({
      slug: r.slug,
      name: r.product_name,
      colour: r.colour,
      size: r.size,
      link: r.link,
      inStock: images.get(r.sku) ? images.get(r.sku).available > 0 : false,
      image: images.get(r.sku) ? images.get(r.sku).image : null
    }))
  });
}));

// ---------- Account ----------
app.put('/api/account/address', requireAuth, requireCsrf, ah(async (req, res) => {
  const { address } = req.body || {};
  const parsed = parseAddress(address);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const stored = serializeAddress(await fillState(parsed.value));
  await updateAddress(req.session.userId, stored);
  // Orders that have not shipped yet go to the new address too (unless the delivery charge would differ).
  let orders = { updated: 0, skipped: 0 };
  const d = await deliveryChargeFor(stored);
  if (!d.error) orders = await applyAddressToOpenOrders({ userId: req.session.userId }, formatAddress(stored), d.charge, 0);
  const row = await findUserById(req.session.userId);
  res.json({ user: publicUser(row), ordersUpdated: orders.updated, ordersSkipped: orders.skipped });
}));

app.put('/api/account/profile', requireAuth, requireCsrf, ah(async (req, res) => {
  const { name, phone, instagram } = req.body || {};
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName || cleanName.length > 100) return res.status(400).json({ error: 'Please enter your name.' });
  let cleanPhone = null;
  if (typeof phone === 'string' && phone.trim()) {
    cleanPhone = normalizePhone(phone);
    if (!cleanPhone) return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number, or leave it blank.' });
  }
  const ig = cleanInstagram(instagram);
  if (ig.error) return res.status(400).json({ error: ig.error });
  await sql`UPDATE users SET name = ${cleanName}, phone = ${cleanPhone}, instagram = ${ig.value} WHERE id = ${req.session.userId} AND company_id = ${companyId()}`;
  res.json({ user: publicUser(await findUserById(req.session.userId)) });
}));

// ---------- Cart ----------
// Open to guests too — the cart lives in their session until they check out.
app.get('/api/cart', ah(async (req, res) => {
  res.json(await summarizeCart(await readCartFor(req)));
}));

app.post('/api/cart/add', requireCsrf, ah(async (req, res) => {
  const { productId, qty } = req.body || {};
  await sweepStale();
  const product = await getProduct(productId);

  if (!product) return res.status(404).json({ error: 'Unknown product.' });

  const quantity = Math.max(1, Math.min(20, parseInt(qty, 10) || 1));
  const productIds = await readCartFor(req);
  const stock = product.available; // on the shelf minus what's held for payments in progress
  const inCart = productIds.filter((id) => id === productId).length;
  if (stock <= 0) return res.status(400).json({ error: 'This item is currently sold out.' });
  if (inCart + quantity > stock) {
    return res.status(400).json({ error: `Only ${stock} left in stock.` });
  }
  if (productIds.length + quantity > MAX_CART_ITEMS) {
    return res.status(400).json({ error: 'Your cart is full.' });
  }
  for (let i = 0; i < quantity; i++) productIds.push(productId);
  await writeCartFor(req, productIds);

  res.json(await summarizeCart(productIds));
}));

app.post('/api/cart/remove', requireCsrf, ah(async (req, res) => {
  const { productId, all } = req.body || {};
  let productIds = await readCartFor(req);

  if (all) {
    productIds = productIds.filter((id) => id !== productId);
  } else {
    const idx = productIds.indexOf(productId);
    if (idx !== -1) productIds.splice(idx, 1);
  }

  await writeCartFor(req, productIds);
  res.json(await summarizeCart(productIds));
}));

app.post('/api/cart/clear', requireCsrf, ah(async (req, res) => {
  await writeCartFor(req, []);
  res.json({ items: [], total: 0 });
}));

// ---------- Checkout & orders ----------
// Anyone can order: logged-in users use their account details, guests give a
// name and phone (email optional). Guests' orders are tied to their session so they can
// open the confirmation page; a confirmation email is sent only if they gave one.
function normalizePhone(v) {
  if (typeof v !== 'string') return null;
  let d = v.replace(/[\s()-]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9][0-9]{9}$/.test(d) ? d : null;
}

// Validates everything about a checkout (contact, phone, address, delivery,
// stock-able cart) and prices the cart from the server-side catalog.
// → { fail: { status, body } } or the cleaned-up checkout details.
async function prepareCheckout(req) {
  const { address, phone, guest } = req.body || {};
  const fail = (status, body) => ({ fail: { status, body } });

  let user = null;
  if (req.session.userId) {
    user = await findUserById(req.session.userId);
    if (!user) return fail(401, { error: 'Please log in again.' });
  }

  const productIds = await readCartFor(req);
  if (productIds.length === 0) return fail(400, { error: 'Your cart is empty.' });

  // Who the order is for.
  let contact;
  {
    const g = guest && typeof guest === 'object' ? guest : {};
    const name = user ? user.name : (typeof g.name === 'string' ? g.name.trim() : '');
    const email = typeof g.email === 'string' ? g.email.toLowerCase().trim() : '';
    if (!name || name.length > 100) return fail(400, { error: 'Please enter your name.' });
    // Email is optional for everyone; if given it must be valid (order and
    // shipping emails go there). A logged-in customer may use a different
    // address for one order; leaving it blank means no emails for that order.
    if (email && (!EMAIL_RE.test(email) || email.length > 254)) {
      return fail(400, { error: 'Please enter a valid email address, or leave it blank.' });
    }
    const ig = cleanInstagram(g.instagram);
    if (ig.error) return fail(400, { error: ig.error });
    contact = { name, email: email || null, instagram: ig.value };
  }

  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) return fail(400, { error: 'Please enter a valid 10-digit mobile number.' });

  // A new address from the form (validated), otherwise the one saved on the account.
  let newStored = null;
  if (!isEmptyAddress(address)) {
    const parsed = parseAddress(address);
    if (parsed.error) return fail(400, { error: parsed.error });
    newStored = serializeAddress(await fillState(parsed.value));
  }
  const storedAddress = newStored || (user && user.address) || null;
  const shippingAddress = formatAddress(storedAddress);
  if (!shippingAddress) {
    return fail(400, { error: 'A delivery address is required to place an order.', needsAddress: true });
  }

  // Delivery check. Only a definite "we can't deliver there" blocks the order;
  // if Delhivery is unreachable the order still goes through.
  const parts = addressParts(storedAddress) || {};
  const pin = parts.pincode;
  let delivery = null;
  if (!(await hasToken())) {
    // This store hasn't connected Delhivery: no PIN-code check, standard delivery charge.
    delivery = { serviceable: true, stateCode: null };
  } else if (pin) {
    delivery = await checkPincode(pin);
    if (delivery && !delivery.serviceable) {
      return fail(400, { error: `Sorry, we can't deliver to PIN code ${pin} yet.`, unserviceable: true });
    }
  }

  // Delivery charge, set by the state Delhivery reports for the PIN code (₹80
  // for MH and GJ, ₹120 elsewhere) — never by anything the customer typed.
  if (!delivery) {
    return fail(503, { error: "We couldn't verify your delivery location just now. Please try again in a moment." });
  }
  const shipping = await shippingForStateCode(delivery.stateCode);

  const { items, total: subtotal } = await summarizeCart(productIds);
  if (items.length === 0) return fail(400, { error: 'Your cart items are no longer available.' });

  return { user, contact, phone: normalizedPhone, newStored, shippingAddress, items, subtotal, shipping };
}

// ---------- Payments (Razorpay Standard Checkout) ----------
// Flow: /api/create-order prices the cart on the server, holds the stock and
// opens a Razorpay order → the browser pays in Razorpay's modal →
// /api/verify-payment checks Razorpay's signature and only then marks the
// order paid. The amount always comes from the server, never the browser.
// How long unpaid stock is held. No cron job is needed to free it: sweepStale()
// below runs whenever anyone browses the shop, adds to a cart or checks out.
// (A buyer who pays *after* their hold lapsed is still handled — see
// applyPayment — they only lose out if the item sold out in the meantime.)
const PAYMENT_HOLD_MINUTES = 5;

// Each store takes payments into its own Razorpay account (admin → Settings).
// There is deliberately no fallback to a platform-wide key: that would send one
// store's customers' money to someone else.
async function razorpayClient() {
  const c = await getConfig();
  if (!c.razorpay_key_id || !c.razorpay_key_secret) return null;
  return new Razorpay({ key_id: c.razorpay_key_id, key_secret: c.razorpay_key_secret });
}

// Stock works in two steps. While a payment is in progress the units are only
// *reserved* (inventory.reserved goes up, so nobody else can buy them).
// `quantity` — what's on the shelf — drops only once the payment completes.

// Reserves units for an order; throws err.soldOut if any item isn't available.
async function reserveStock(tx, items) {
  for (const item of items) {
    const { rowCount } = await tx`
      UPDATE inventory SET reserved = reserved + ${item.qty}, updated_at = now()
      WHERE company_id = ${companyId()} AND product_id = ${item.productId} AND quantity - reserved >= ${item.qty}
    `;
    if (rowCount === 0) {
      const err = new Error('out of stock');
      err.soldOut = item.name;
      throw err;
    }
  }
}

// Payment never completed: let go of the reservation. Stock was never subtracted.
async function releaseReservation(tx, items) {
  for (const item of items) {
    await tx`
      UPDATE inventory SET reserved = GREATEST(reserved - ${item.qty}, 0), updated_at = now()
      WHERE company_id = ${companyId()} AND product_id = ${item.productId}
    `;
  }
}

// Payment completed: the reserved units are now sold — subtract them.
async function commitReservation(tx, items) {
  for (const item of items) {
    await tx`
      UPDATE inventory SET quantity = GREATEST(quantity - ${item.qty}, 0),
             reserved = GREATEST(reserved - ${item.qty}, 0), updated_at = now()
      WHERE company_id = ${companyId()} AND product_id = ${item.productId}
    `;
  }
}

// Payment completed after the reservation had already lapsed: sell straight
// from available stock, or throw err.soldOut if it's gone.
async function takeStock(tx, items) {
  for (const item of items) {
    const { rowCount } = await tx`
      UPDATE inventory SET quantity = quantity - ${item.qty}, updated_at = now()
      WHERE company_id = ${companyId()} AND product_id = ${item.productId} AND quantity - reserved >= ${item.qty}
    `;
    if (rowCount === 0) {
      const err = new Error('out of stock');
      err.soldOut = item.name;
      throw err;
    }
  }
}

// Lets go of an unpaid order's reservation (once — the status check makes it safe to repeat).
async function releaseUnpaid(orderId, newStatus) {
  await transaction(async (tx) => {
    const { rows } = await tx`
      UPDATE orders SET status = ${newStatus} WHERE company_id = ${companyId()} AND id = ${orderId} AND status = 'awaiting_payment' RETURNING items
    `;
    if (rows[0]) await releaseReservation(tx, JSON.parse(rows[0].items));
  });
}

// Did Razorpay actually capture a payment for this order? The browser can be
// closed, offline or wrong — Razorpay is the source of truth.
async function capturedPaymentFor(order) {
  const rz = await razorpayClient();
  if (!rz || !order.razorpay_order_id) return null;
  try {
    const list = await rz.orders.fetchPayments(order.razorpay_order_id);
    return (list.items || []).find(
      (p) => p.status === 'captured' && p.currency === 'INR' && p.amount === Math.round(order.total * 100)
    ) || null;
  } catch (err) {
    console.error('Could not ask Razorpay about order', order.razorpay_order_id, err.statusCode || err.message);
    return null;
  }
}

// Keeps one row per payment in the `payments` table, linked to its order.
// info: { signature, source, payment } — `payment` is Razorpay's own payment
// record when we already have it; otherwise it's fetched. A bookkeeping
// problem here must never break the payment itself, so errors are only logged.
async function recordPayment(order, paymentId, info, outcome) {
  try {
    const existing = await sql`SELECT id FROM payments WHERE company_id = ${companyId()} AND razorpay_payment_id = ${paymentId}`;
    if (existing.rows[0]) {
      if (info.signature) {
        await sql`
          UPDATE payments SET razorpay_signature = COALESCE(razorpay_signature, ${info.signature}), updated_at = now()
          WHERE company_id = ${companyId()} AND razorpay_payment_id = ${paymentId}
        `;
      }
      return;
    }
    let p = info.payment || null;
    if (!p) {
      const rz = await razorpayClient();
      if (rz) p = await rz.payments.fetch(paymentId).catch(() => null);
    }
    // amount is stored in rupees (Razorpay reports paise)
    await sql`
      INSERT INTO payments (company_id, order_id, razorpay_order_id, razorpay_payment_id, razorpay_signature,
                            amount, currency, status, method, source, details)
      VALUES (${companyId()}, ${order.id}, ${order.razorpay_order_id}, ${paymentId}, ${info.signature || null},
              ${p ? p.amount / 100 : Number(order.total)}, ${p ? p.currency : 'INR'},
              ${outcome === 'refund_needed' ? 'refund_needed' : (p ? p.status : 'verified')},
              ${p ? p.method : null}, ${info.source || 'checkout'}, ${p ? JSON.stringify(p) : null})
      ON CONFLICT (razorpay_payment_id) DO NOTHING
    `;
  } catch (err) {
    console.error('Could not record payment', paymentId, err.message);
  }
}

// Records a confirmed payment against an order (from the browser callback,
// the webhook, or a Razorpay lookup). Safe to call more than once.
// → { order, justPaid } or { order, soldOut: 'Item name' } if it can't be fulfilled.
async function applyPayment(order, paymentId, info = {}) {
  if (order.status === 'paid') {
    await recordPayment(order, paymentId, info, 'paid'); // e.g. attaches a signature that arrived later
    return { order, justPaid: false };
  }

  let justPaid = false;
  if (order.status === 'awaiting_payment') {
    // Mark paid and subtract the reserved stock in one transaction.
    const paid = await transaction(async (tx) => {
      const { rows } = await tx`
        UPDATE orders SET status = 'paid', razorpay_payment_id = ${paymentId},
               razorpay_signature = ${info.signature || null}, paid_at = now()
        WHERE company_id = ${companyId()} AND id = ${order.id} AND status = 'awaiting_payment' RETURNING *
      `;
      if (!rows[0]) return null;
      await commitReservation(tx, JSON.parse(rows[0].items));
      return rows[0];
    });
    if (paid) { order = paid; justPaid = true; }
    else order = (await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND id = ${order.id}`).rows[0];
  } else if (order.status === 'cancelled' || order.status === 'expired') {
    // Paid after the reservation lapsed. Try to sell from available stock;
    // if it's gone, flag the order so the payment gets refunded.
    try {
      order = await transaction(async (tx) => {
        await takeStock(tx, JSON.parse(order.items));
        const { rows } = await tx`
          UPDATE orders SET status = 'paid', razorpay_payment_id = ${paymentId},
                 razorpay_signature = ${info.signature || null}, paid_at = now()
          WHERE company_id = ${companyId()} AND id = ${order.id} RETURNING *
        `;
        return rows[0];
      });
      justPaid = true;
    } catch (err) {
      if (!err.soldOut) throw err;
      await sql`
        UPDATE orders SET status = 'refund_needed', razorpay_payment_id = ${paymentId},
               razorpay_signature = ${info.signature || null}
        WHERE company_id = ${companyId()} AND id = ${order.id}
      `;
      console.error(`PAID BUT OUT OF STOCK — refund needed: order ${order.id}, payment ${paymentId}`);
      await recordPayment(order, paymentId, info, 'refund_needed');
      return { order, soldOut: err.soldOut };
    }
  }

  await recordPayment(order, paymentId, info, 'paid');
  if (justPaid) {
    const contact = await orderContact(order);
    // Awaited on purpose: a serverless function can be frozen once it responds.
    await sendOrderConfirmation(contact, order);
  }
  return { order, justPaid };
}

// Gives an unpaid order's stock back — unless Razorpay says it was paid after all.
async function releaseOrder(orderId, newStatus) {
  const { rows } = await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND id = ${orderId} AND status = 'awaiting_payment'`;
  if (!rows[0]) return;
  const paid = await capturedPaymentFor(rows[0]);
  if (paid) await applyPayment(rows[0], paid.id, { payment: paid, source: 'reconcile' });
  else await releaseUnpaid(orderId, newStatus);
}

// Orders nobody paid for within the hold window give their stock back — but
// each is checked with Razorpay first, so a payment whose page was closed
// still counts.
async function releaseStaleOrders() {
  const { rows } = await sql`
    SELECT * FROM orders WHERE company_id = ${companyId()} AND status = 'awaiting_payment'
      AND created_at < now() - make_interval(mins => ${PAYMENT_HOLD_MINUTES})
  `;
  for (const order of rows) {
    const paid = await capturedPaymentFor(order);
    if (paid) await applyPayment(order, paid.id, { payment: paid, source: 'reconcile' });
    else await releaseUnpaid(order.id, 'expired');
  }
}

// Checks every still-open order against Razorpay and settles the paid ones.
// Used by scripts/reconcile-payments.js.
async function reconcilePendingOrders() {
  const results = [];
  const companies = (await query('SELECT id, slug, name, custom_domain, status, owner_id FROM companies ORDER BY id')).rows;
  for (const company of companies) {
    await runWith(company, async () => {
      const { rows } = await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND status = 'awaiting_payment'`;
      for (const order of rows) {
        const paid = await capturedPaymentFor(order);
        const label = `${company.slug} #${order.id}`;
        if (!paid) { results.push({ id: label, result: 'still unpaid' }); continue; }
        const r = await applyPayment(order, paid.id, { payment: paid, source: 'reconcile' });
        results.push({ id: label, result: r.soldOut ? 'paid but sold out — refund needed' : 'marked paid', payment: paid.id });
      }
    });
  }
  return results;
}

// Frees stock held by lapsed payments. Called before anything that reads or
// reserves stock, at most once every 10 seconds per server instance. Never
// throws — a hiccup here must not break browsing the shop.
const lastSweep = new Map(); // company id -> time
async function sweepStale() {
  const cid = companyId();
  if (Date.now() - (lastSweep.get(cid) || 0) < 10000) return;
  lastSweep.set(cid, Date.now());
  try {
    await releaseStaleOrders();
  } catch (err) {
    console.error('Could not release stale holds:', err.message);
  }
}

app.post('/api/create-order', checkoutLimiter, requireCsrf, ah(async (req, res) => {
  const rz = await razorpayClient();
  if (!rz) return res.status(503).json({ error: 'This store has not set up payments yet. Please check back soon.' });

  const prep = await prepareCheckout(req);
  if (prep.fail) return res.status(prep.fail.status).json(prep.fail.body);
  const { user, contact, phone, newStored, shippingAddress, items, subtotal, shipping } = prep;

  // What the customer pays: the items plus the delivery charge. Worked out in whole
  // paise (Razorpay's unit) so decimals can't drift.
  const amount = Math.round(subtotal * 100) + Math.round(shipping * 100);
  const total = amount / 100;
  if (amount < 100) {
    return res.status(400).json({ error: 'This order total is too small to pay online.' });
  }

  // A retry replaces the buyer's earlier unpaid attempt instead of stacking up holds.
  if (req.session.pendingOrderId) {
    await releaseOrder(req.session.pendingOrderId, 'cancelled');
    delete req.session.pendingOrderId;
  }
  await sweepStale();

  // Stop one visitor holding all the stock with a pile of unpaid checkouts.
  const ip = String(req.ip || '').slice(0, 64);
  const open = (await query(
    `SELECT count(*)::int AS n FROM orders WHERE company_id = $3 AND ip = $1 AND status = 'awaiting_payment'
       AND created_at > now() - make_interval(mins => $2)`, [ip, PAYMENT_HOLD_MINUTES, companyId()]
  )).rows[0].n;
  if (open >= 3) {
    return res.status(429).json({ error: 'You have several unpaid checkouts open. Please finish or wait a few minutes, then try again.' });
  }

  let rzOrder;
  try {
    rzOrder = await rz.orders.create({
      amount,
      currency: 'INR',
      receipt: 'ys_' + crypto.randomBytes(8).toString('hex')
    });
  } catch (err) {
    console.error('Razorpay order creation failed:', err.statusCode, err.error && err.error.description);
    if (err.statusCode === 401) {
      return res.status(401).json({ error: 'Payment gateway authentication failed.' });
    }
    return res.status(500).json({ error: 'Could not start the payment. Please try again.' });
  }

  // Hold the stock and record the order as awaiting payment, atomically.
  let order;
  try {
    order = await transaction(async (tx) => {
      await reserveStock(tx, items);
      const { rows } = await tx`
        INSERT INTO orders (company_id, user_id, guest_name, guest_email, guest_instagram, phone, items, total, shipping, address, status, razorpay_order_id, ip)
        VALUES (${companyId()}, ${user ? user.id : null}, ${user ? null : contact.name}, ${contact.email}, ${contact.instagram},
                ${phone}, ${JSON.stringify(items)}, ${total}, ${shipping}, ${shippingAddress}, 'awaiting_payment', ${rzOrder.id}, ${ip})
        RETURNING id
      `;
      return rows[0];
    });
  } catch (err) {
    if (err.soldOut) {
      return res.status(409).json({ error: `Sorry, "${err.soldOut}" doesn't have enough stock left.` });
    }
    throw err;
  }

  // Save the address to the account if it's new or changed.
  if (user && newStored && newStored !== (user.address || '')) {
    await updateAddress(user.id, newStored);
  }

  req.session.pendingOrderId = order.id;
  res.json({
    order_id: rzOrder.id,
    amount: rzOrder.amount,
    currency: rzOrder.currency,
    key_id: (await getConfig()).razorpay_key_id, // the public key id only — the secret never leaves the server
    prefill: { name: contact.name, email: contact.email || '', contact: phone }
  });
}));

app.post('/api/verify-payment', checkoutLimiter, requireCsrf, ah(async (req, res) => {
  const secret = (await getConfig()).razorpay_key_secret;
  if (!secret) return res.status(503).json({ error: 'Payments are not set up yet.' });

  const { razorpay_payment_id: paymentId, razorpay_order_id: rzOrderId, razorpay_signature: signature } = req.body || {};
  if ([paymentId, rzOrderId, signature].some((v) => typeof v !== 'string' || !v)) {
    return res.status(400).json({ error: 'Missing payment details.' });
  }

  // Razorpay signs "order_id|payment_id" with our secret.
  const expected = crypto.createHmac('sha256', secret).update(`${rzOrderId}|${paymentId}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(400).json({ error: 'Payment verification failed.' });
  }

  const found = await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND razorpay_order_id = ${rzOrderId}`;
  const order = found.rows[0];
  const guestIds = Array.isArray(req.session.guestOrderIds) ? req.session.guestOrderIds : [];
  const owns = order && (
    order.id === req.session.pendingOrderId ||
    (req.session.userId && order.user_id === req.session.userId) ||
    guestIds.includes(order.id)
  );
  if (!owns) return res.status(404).json({ error: 'Order not found.' });
  if (!['awaiting_payment', 'cancelled', 'expired', 'paid'].includes(order.status)) {
    return res.status(409).json({ error: 'This order can no longer be paid.' });
  }

  const result = await applyPayment(order, paymentId, { signature, source: 'checkout' });
  if (result.soldOut) {
    return res.status(409).json({
      error: `We received your payment, but "${result.soldOut}" just sold out. We'll refund you — please contact us and quote payment ID ${paymentId}.`
    });
  }
  await finishCheckoutSession(req, result.order);
  res.json({ success: true, order: publicOrder(result.order) });
}));

// After a paid order: empty the cart and let a guest open their confirmation page.
async function finishCheckoutSession(req, order) {
  await writeCartFor(req, []);
  if (!order.user_id) {
    const ids = Array.isArray(req.session.guestOrderIds) ? req.session.guestOrderIds : [];
    if (!ids.includes(order.id)) req.session.guestOrderIds = ids.concat(order.id).slice(-20);
  }
  delete req.session.pendingOrderId;
}

// Safety net for "I paid but the page closed": when the buyer comes back, ask
// Razorpay about their open order and, if it was paid, confirm it now.
app.post('/api/recover-payment', lightLimiter, ah(async (req, res) => {
  const id = req.session.pendingOrderId;
  if (!id) return res.json({ order: null });

  let order = (await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND id = ${id}`).rows[0];
  if (order && order.status === 'awaiting_payment') {
    const paid = await capturedPaymentFor(order);
    if (paid) order = (await applyPayment(order, paid.id, { payment: paid, source: 'recover' })).order;
  }
  if (order && order.status === 'paid') {
    await finishCheckoutSession(req, order);
    return res.json({ order: publicOrder(order) });
  }
  res.json({ order: null });
}));

// Razorpay calls this by itself when a payment is captured — it works even if
// the buyer closed the browser. Set it up in the Razorpay dashboard
// (Settings → Webhooks) with the events payment.captured and order.paid, and
// put the same secret in RAZORPAY_WEBHOOK_SECRET.
app.post('/api/razorpay-webhook', ah(async (req, res) => {
  const secret = (await getConfig()).razorpay_webhook_secret;
  if (!secret) return res.status(503).json({ error: 'Webhook is not set up.' });

  const signature = req.get('X-Razorpay-Signature') || '';
  const expected = crypto.createHmac('sha256', secret).update(req.rawBody || '').digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(400).json({ error: 'Invalid signature.' });
  }

  const body = req.body || {};
  const claimed = body.payload && body.payload.payment && body.payload.payment.entity;
  if ((body.event === 'payment.captured' || body.event === 'order.paid') && claimed && claimed.order_id) {
    const order = (await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND razorpay_order_id = ${claimed.order_id}`).rows[0];
    if (order && order.status !== 'paid') {
      // The signature shows the message came from Razorpay, but the money is
      // only counted once Razorpay's own records confirm it — so a leaked
      // webhook secret still can't be used to mark an order paid for free.
      const paid = await capturedPaymentFor(order);
      if (paid) await applyPayment(order, paid.id, { payment: paid, source: 'webhook' });
      else console.error('Webhook claimed a payment Razorpay does not confirm: order', order.id);
    }
  }
  res.json({ ok: true }); // always 200 for events we're done with, so Razorpay doesn't keep retrying
}));

// The buyer closed the payment window without paying: free the held stock now.
app.post('/api/cancel-payment', requireCsrf, ah(async (req, res) => {
  if (req.session.pendingOrderId) {
    await releaseOrder(req.session.pendingOrderId, 'cancelled');
    delete req.session.pendingOrderId;
  }
  res.json({ ok: true });
}));

app.get('/api/orders', requireAuth, ah(async (req, res) => {
  const rows = await findOrdersByUser(req.session.userId);
  res.json({ orders: rows.map(publicOrder) });
}));

// A logged-in user's own order, or a guest's order placed in this session.
app.get('/api/orders/:id', ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return res.status(404).json({ error: 'Order not found.' });

  let row = null;
  if (req.session.userId) row = await findOrderById(id, req.session.userId);
  if (!row && Array.isArray(req.session.guestOrderIds) && req.session.guestOrderIds.includes(id)) {
    const result = await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND id = ${id} AND user_id IS NULL AND status = 'paid'`;
    row = result.rows[0] || null;
  }
  if (!row) return res.status(404).json({ error: 'Order not found.' });
  res.json({ order: publicOrder(row) });
}));

// What delivering to a (stored) address costs, or why it can't be delivered to. → { charge } | { status, error }
async function deliveryChargeFor(stored) {
  let delivery = { serviceable: true, stateCode: null };
  if (await hasToken()) {
    delivery = await checkPincode((addressParts(stored) || {}).pincode);
    if (!delivery) return { status: 503, error: "We couldn't verify the new delivery location just now. Please try again in a moment." };
    if (!delivery.serviceable) return { status: 400, error: "Sorry, we can't deliver to that PIN code yet.", unserviceable: true };
  }
  return { charge: Number(await shippingForStateCode(delivery.stateCode)) };
}
// Gives the new address to the customer's other paid orders that have not shipped. `who` is { userId } or { ids }.
// An order whose delivery charge was different stays as it was. → { updated, skipped }
async function applyAddressToOpenOrders(who, formatted, charge, exceptId) {
  const where = who.userId
    ? await sql`SELECT id, shipping FROM orders WHERE company_id = ${companyId()} AND user_id = ${who.userId} AND status = 'paid' AND fulfilled IS NOT TRUE AND id <> ${exceptId || 0}`
    : (who.ids.length
      ? await sql`SELECT id, shipping FROM orders WHERE company_id = ${companyId()} AND user_id IS NULL AND id = ANY(${who.ids}) AND status = 'paid' AND fulfilled IS NOT TRUE AND id <> ${exceptId || 0}`
      : { rows: [] });
  const same = where.rows.filter((o) => Number(o.shipping || 0) === charge).map((o) => o.id);
  if (same.length) {
    await sql`UPDATE orders SET address = ${formatted}, details_edited_at = now() WHERE company_id = ${companyId()} AND id = ANY(${same}) AND fulfilled IS NOT TRUE`;
  }
  return { updated: same.length, skipped: where.rows.length - same.length };
}

// Change the contact details or delivery address of an order that has not shipped yet.
// Allowed for the logged-in customer who placed it, or the guest who placed it in this session.
// The delivery charge was already paid, so a new address must cost the same to deliver to.
app.put('/api/orders/:id/details', requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return res.status(404).json({ error: 'Order not found.' });
  let row = null;
  if (req.session.userId) row = await findOrderById(id, req.session.userId);
  if (!row && Array.isArray(req.session.guestOrderIds) && req.session.guestOrderIds.includes(id)) {
    const result = await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND id = ${id} AND user_id IS NULL AND status = 'paid'`;
    row = result.rows[0] || null;
  }
  if (!row) return res.status(404).json({ error: 'Order not found.' });
  if (row.fulfilled) return res.status(409).json({ error: 'This order has already been shipped, so it can no longer be changed. Please contact the store.' });

  const { name, phone, email, instagram, address } = req.body || {};
  const next = { name: row.guest_name, email: row.guest_email, phone: row.phone, instagram: row.guest_instagram, address: row.address };
  if (!row.user_id) {
    const n = typeof name === 'string' ? name.trim() : '';
    if (!n || n.length > 100) return res.status(400).json({ error: 'Please enter your name.' });
    next.name = n;
  }
  const mail = typeof email === 'string' ? email.toLowerCase().trim() : '';
  if (mail && (!EMAIL_RE.test(mail) || mail.length > 254)) return res.status(400).json({ error: 'Please enter a valid email address, or leave it blank.' });
  next.email = mail || null;
  const ph = normalizePhone(phone);
  if (!ph) return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
  next.phone = ph;
  const ig = cleanInstagram(instagram);
  if (ig.error) return res.status(400).json({ error: ig.error });
  next.instagram = ig.value;

  let charge = null;
  if (!isEmptyAddress(address)) {
    const parsed = parseAddress(address);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const stored = serializeAddress(await fillState(parsed.value));
    const d = await deliveryChargeFor(stored);
    if (d.error) return res.status(d.status).json({ error: d.error, unserviceable: d.unserviceable });
    if (d.charge !== Number(row.shipping || 0)) {
      return res.status(400).json({ error: 'That address has a different delivery charge than the one you paid. Please contact the store to change it.' });
    }
    charge = d.charge;
    next.address = formatAddress(stored);
  }

  await sql`UPDATE orders SET guest_name = ${row.user_id ? row.guest_name : next.name}, guest_email = ${next.email}, guest_instagram = ${next.instagram},
            phone = ${next.phone}, address = ${next.address}, details_edited_at = now()
            WHERE id = ${id} AND company_id = ${companyId()} AND fulfilled IS NOT TRUE`;
  let others = { updated: 0, skipped: 0 };
  if (charge !== null) {
    others = await applyAddressToOpenOrders(row.user_id ? { userId: row.user_id } : { ids: (req.session.guestOrderIds || []).filter((x) => x !== id) }, next.address, charge, id);
  }
  const result = await sql`SELECT * FROM orders WHERE company_id = ${companyId()} AND id = ${id}`;
  res.json({ order: publicOrder(result.rows[0]), othersUpdated: others.updated, othersSkipped: others.skipped });
}));

// ---------- Admin portal (/admin) ----------
// Only accounts with users.is_admin = true (see scripts/make-admin.js). The
// flag is re-read from the database on every request, so removing it takes
// effect immediately.
async function requireAdmin(req, res, next) {
  try {
    if (!req.session.userId) return res.status(401).json({ error: 'Please log in.' });
    const { rows } = await query('SELECT email, is_admin FROM users WHERE id = $1 AND company_id = $2', [req.session.userId, companyId()]);
    if (!rows[0] || !rows[0].is_admin) return res.status(403).json({ error: 'Admin access only.' });
    req.admin = rows[0];
    res.set('Cache-Control', 'no-store');
    next();
  } catch (err) {
    next(err);
  }
}
const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.' }
});
app.use('/api/admin', adminLimiter);

const bad = (res, error) => res.status(400).json({ error });

// Text field: trimmed, within a length, or null if blank. Returns undefined when invalid.
function textField(v, max) {
  if (v == null) return null;
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t.length > max ? undefined : (t || null);
}
// Price in rupees, 2 decimals. Returns undefined when invalid.
function priceField(v) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (!Number.isFinite(n) || n <= 0 || n > 1000000) return undefined;
  return Math.round(n * 100) / 100;
}
const intField = (v, min, max) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
};

// Photos are stored in the database, so one store can't be allowed unlimited products.
const MAX_PRODUCTS = Number(process.env.MAX_PRODUCTS_PER_STORE) || 500;
async function productCapReached() {
  return (await query('SELECT count(*)::int AS n FROM products WHERE company_id = $1', [companyId()])).rows[0].n >= MAX_PRODUCTS;
}

function slugify(name) {
  return name.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'product';
}
// A free slug for this name: "my-product", then "my-product-2", "my-product-3" … if taken.
// `exceptId` lets a product keep its own slug when it's being edited.
async function uniqueSlug(name, exceptId = 0) {
  const base = slugify(name);
  let slug = base;
  for (let n = 2; (await query('SELECT 1 FROM products WHERE company_id = $1 AND slug = $2 AND id <> $3', [companyId(), slug, exceptId])).rows[0]; n++) slug = `${base}-${n}`;
  return slug;
}

// Photo types we accept, recognised by their first bytes (never by the file name or what the browser claims).
function imageType(buf) {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}
const MAX_PHOTO_BYTES = 3.1 * 1024 * 1024; // photos travel as base64; Vercel caps a request at 4.5 MB
const MAX_PHOTOS_PER_PRODUCT = 10;

async function photosByProduct() {
  const { rows } = await query(
    `SELECT id, product_id, COALESCE(url, '/api/images/' || id) AS url
       FROM product_images WHERE company_id = $1 ORDER BY product_id, position, id`, [companyId()]
  );
  const map = new Map();
  rows.forEach((r) => {
    const key = Number(r.product_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ id: r.id, url: r.url });
  });
  return map;
}

// ---- Orders: see paid orders and mark them fulfilled (shipped) ----
// Only paid orders (and ones flagged for a refund) show up here; unpaid
// checkouts are never fulfilment work.
const ORDER_COLUMNS = `
  o.id, o.items, o.total, o.shipping, o.address, o.phone, o.status, o.created_at, o.paid_at,
  o.razorpay_payment_id, o.fulfilled, o.fulfilled_at, o.fulfilled_by, o.courier, o.tracking_number,
  o.fulfillment_note, COALESCE(u.name, o.guest_name) AS customer_name, COALESCE(o.guest_email, u.email) AS customer_email,
  COALESCE(o.guest_instagram, u.instagram) AS instagram,
  (SELECT count(*)::int FROM orders x WHERE x.company_id = o.company_id AND x.status IN ('paid', 'refund_needed') AND o.guest_instagram IS NOT NULL AND x.guest_instagram = o.guest_instagram) AS instagram_orders`;

function adminOrder(r) {
  return {
    id: r.id,
    items: JSON.parse(r.items),
    subtotal: Number(r.total) - Number(r.shipping || 0),
    shipping: Number(r.shipping || 0),
    total: Number(r.total),
    address: r.address,
    phone: r.phone,
    status: r.status,
    createdAt: r.created_at,
    paidAt: r.paid_at,
    paymentId: r.razorpay_payment_id,
    customerName: r.customer_name,
    customerEmail: r.customer_email,
    instagram: r.instagram || '',
    instagramOrders: r.instagram_orders || 0,
    fulfilled: r.fulfilled,
    fulfilledAt: r.fulfilled_at,
    fulfilledBy: r.fulfilled_by,
    courier: r.courier,
    trackingNumber: r.tracking_number,
    note: r.fulfillment_note
  };
}

app.get('/api/admin/orders', requireAdmin, ah(async (req, res) => {
  const filter = ['unfulfilled', 'fulfilled', 'all'].includes(req.query.filter) ? req.query.filter : 'unfulfilled';
  const where = filter === 'all' ? '' : `AND o.fulfilled = ${filter === 'fulfilled'}`;
  const { rows } = await query(`
    SELECT ${ORDER_COLUMNS} FROM orders o LEFT JOIN users u ON u.id = o.user_id
    WHERE o.company_id = $1 AND o.status IN ('paid', 'refund_needed') ${where}
    ORDER BY ${filter === 'fulfilled' ? 'o.fulfilled_at' : 'o.created_at'} DESC LIMIT 200
  `, [companyId()]);
  const counts = (await query(`
    SELECT count(*) FILTER (WHERE NOT fulfilled) AS unfulfilled, count(*) FILTER (WHERE fulfilled) AS fulfilled
    FROM orders WHERE company_id = $1 AND status IN ('paid', 'refund_needed')
  `, [companyId()])).rows[0];
  res.json({ orders: rows.map(adminOrder), counts: { unfulfilled: Number(counts.unfulfilled), fulfilled: Number(counts.fulfilled) } });
}));

app.post('/api/admin/orders/:id/fulfill', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return bad(res, 'Invalid order.');
  const courier = textField(req.body && req.body.courier, 60);
  const tracking = textField(req.body && req.body.trackingNumber, 80);
  const note = textField(req.body && req.body.note, 500);
  if (courier === undefined || tracking === undefined || note === undefined) {
    return bad(res, 'Courier, tracking number or note is too long.');
  }
  // The WHERE makes this safe to double-click: only the first call changes anything.
  const { rows } = await query(
    `UPDATE orders SET fulfilled = true, fulfilled_at = now(), fulfilled_by = $2, courier = $3,
            tracking_number = $4, fulfillment_note = $5
     WHERE id = $1 AND company_id = $6 AND status = 'paid' AND NOT fulfilled RETURNING *`,
    [id, req.admin.email, courier, tracking, note, companyId()]
  );
  if (!rows[0]) return res.status(409).json({ error: 'This order is not paid, or is already fulfilled.' });
  // Only the first (successful) call reaches here, so the customer is emailed once.
  const o = rows[0];
  try {
    const contact = await orderContact(o);
    await sendShippedEmail(contact, o, { courier, trackingNumber: tracking, note });
  } catch (err) { console.error('Shipped email failed:', err.message); }
  res.json({ ok: true });
}));

// Undo, for a mis-click. Keeps the courier/tracking text so nothing typed is lost.
app.post('/api/admin/orders/:id/unfulfill', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return bad(res, 'Invalid order.');
  const { rows } = await query(
    `UPDATE orders SET fulfilled = false, fulfilled_at = NULL, fulfilled_by = NULL WHERE id = $1 AND company_id = $2 AND fulfilled RETURNING id`,
    [id, companyId()]
  );
  if (!rows[0]) return res.status(409).json({ error: 'This order is not marked fulfilled.' });
  res.json({ ok: true });
}));

app.get('/api/admin/products', requireAdmin, ah(async (req, res) => {
  const [all, photos] = await Promise.all([listAll(), photosByProduct()]);
  res.json({ products: all.map((p) => ({ ...p, images: photos.get(p.id) || [] })) });
}));

// Add to / reduce / set a product's stock. `delta` is +/- units; `set` is an exact count.
app.post('/api/admin/inventory', requireAdmin, requireCsrf, ah(async (req, res) => {
  const { sku, delta, set, note } = req.body || {};
  if (typeof sku !== 'string') return bad(res, 'Unknown product.');
  const d = delta === undefined ? undefined : intField(delta, -100000, 100000);
  const setTo = set === undefined ? undefined : intField(set, 0, 1000000);
  if ((d === undefined) === (setTo === undefined) || d === 0) {
    return bad(res, 'Enter a whole number of units to add or reduce.');
  }
  const cleanNote = textField(note, 200);
  if (cleanNote === undefined) return bad(res, 'Note is too long.');

  let result;
  try {
    result = await transaction(async (tx) => {
      const product = (await tx`SELECT product_name, slug FROM products WHERE company_id = ${companyId()} AND sku = ${sku}`).rows[0];
      if (!product) { const e = new Error('unknown'); e.userError = 'Unknown product.'; throw e; }
      await tx`
        INSERT INTO inventory (company_id, product_id, product_name, product_slug, quantity)
        VALUES (${companyId()}, ${sku}, ${product.product_name}, ${product.slug}, 0) ON CONFLICT (company_id, product_id) DO NOTHING
      `;
      const row = (await tx`SELECT quantity, reserved FROM inventory WHERE company_id = ${companyId()} AND product_id = ${sku} FOR UPDATE`).rows[0];
      const next = setTo !== undefined ? setTo : row.quantity + d;
      if (next < 0) { const e = new Error('neg'); e.userError = `Only ${row.quantity} on the shelf — can't reduce by more than that.`; throw e; }
      if (next < row.reserved) {
        const e = new Error('held');
        e.userError = `${row.reserved} unit(s) are held for payments in progress, so stock can't go below ${row.reserved} right now.`;
        throw e;
      }
      await tx`UPDATE inventory SET quantity = ${next}, updated_at = now() WHERE company_id = ${companyId()} AND product_id = ${sku}`;
      await tx`
        INSERT INTO inventory_log (company_id, product_id, change, quantity_after, note, admin_email)
        VALUES (${companyId()}, ${sku}, ${next - row.quantity}, ${next}, ${cleanNote}, ${req.admin.email})
      `;
      return { sku, quantity: next, reserved: row.reserved, available: Math.max(next - row.reserved, 0) };
    });
  } catch (err) {
    if (err.userError) return bad(res, err.userError);
    throw err;
  }
  res.json(result);
}));

app.get('/api/admin/inventory-log', requireAdmin, ah(async (req, res) => {
  const { rows } = await query(`
    SELECT l.id, l.product_id AS sku, p.product_name AS name, l.change, l.quantity_after, l.note, l.admin_email, l.created_at
    FROM inventory_log l LEFT JOIN products p ON p.sku = l.product_id AND p.company_id = l.company_id
    WHERE l.company_id = $1
    ORDER BY l.id DESC LIMIT 100
  `, [companyId()]);
  res.json({ log: rows });
}));

// Fields shared by create and update; returns { value } or { error }.
function productFields(body, { partial }) {
  const out = {};
  const need = (k) => !partial || body[k] !== undefined;
  if (need('name')) {
    const v = textField(body.name, 120);
    if (!v) return { error: 'Please enter a product name (up to 120 characters).' };
    out.product_name = v;
  }
  if (need('price')) {
    const v = priceField(body.price);
    if (v === undefined) return { error: 'Please enter a price greater than 0 (rupees, up to 2 decimals).' };
    out.price = v;
  }
  for (const [key, col, max, label] of [
    ['description', 'description', 2000, 'Description'],
    ['colour', 'colour', 60, 'Colour'],
    ['size', 'size', 40, 'Size'],
    ['group', 'product_group', 60, 'Group']
  ]) {
    if (body[key] !== undefined) {
      const v = textField(body[key], max);
      if (v === undefined) return { error: `${label} is too long (max ${max} characters).` };
      out[col] = v;
    }
  }
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') return { error: 'Invalid value for "active".' };
    out.active = body.active;
  }
  return { value: out };
}

// ---- categories ----
// Keeps products.category (an old plain-text copy, e.g. "Skincare, Makeup") in step
// with the real category links, for anything that still reads it.
async function refreshCategoryText(tx, productIds) {
  if (productIds === null) {
    await tx`UPDATE products p SET category = (
               SELECT string_agg(c.name, ', ' ORDER BY c.sort_order, c.id)
                 FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = p.id)
             WHERE p.company_id = ${companyId()}`;
  } else if (productIds.length) {
    await tx`UPDATE products p SET category = (
               SELECT string_agg(c.name, ', ' ORDER BY c.sort_order, c.id)
                 FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = p.id)
             WHERE p.company_id = ${companyId()} AND p.id = ANY(${productIds})`;
  }
}

// category_ids from a request body: undefined if not sent, else a de-duplicated array of ints, or { error }.
function categoryIdsField(v) {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 50) return { error: 'Invalid categories.' };
  const ids = [];
  for (const x of v) {
    const n = intField(x, 1, 1000000000);
    if (n === undefined) return { error: 'Invalid categories.' };
    if (!ids.includes(n)) ids.push(n);
  }
  return ids;
}

// Replace a product's categories (inside a transaction). Throws err.userError for unknown ids.
async function setProductCategories(tx, productId, ids) {
  if (ids.length) {
    const found = (await tx`SELECT id FROM categories WHERE company_id = ${companyId()} AND id = ANY(${ids})`).rows.length;
    if (found !== ids.length) { const e = new Error('cat'); e.userError = 'One of the chosen categories no longer exists — please refresh.'; throw e; }
  }
  await tx`DELETE FROM product_categories WHERE company_id = ${companyId()} AND product_id = ${productId}`;
  for (const id of ids) await tx`INSERT INTO product_categories (company_id, product_id, category_id) VALUES (${companyId()}, ${productId}, ${id})`;
  await refreshCategoryText(tx, [productId]);
}

// A free category address: "skincare", then "skincare-2" … if taken.
async function uniqueCategorySlug(name, exceptId = 0) {
  const base = slugify(name);
  let slug = base;
  for (let n = 2; (await query('SELECT 1 FROM categories WHERE company_id = $1 AND slug = $2 AND id <> $3', [companyId(), slug, exceptId])).rows[0]; n++) slug = `${base}-${n}`;
  return slug;
}

app.get('/api/admin/categories', requireAdmin, ah(async (req, res) => {
  const { rows } = await query(`
    SELECT c.id, c.name, c.slug, c.active, count(pc.product_id)::int AS products
      FROM categories c LEFT JOIN product_categories pc ON pc.category_id = c.id
     WHERE c.company_id = $1
     GROUP BY c.id ORDER BY c.sort_order, c.id
  `, [companyId()]);
  res.json({ categories: rows });
}));

app.post('/api/admin/categories', requireAdmin, requireCsrf, ah(async (req, res) => {
  const name = textField((req.body || {}).name, 60);
  if (!name) return bad(res, 'Please enter a category name (up to 60 characters).');
  if ((await query('SELECT 1 FROM categories WHERE company_id = $2 AND lower(name) = lower($1)', [name, companyId()])).rows[0]) {
    return bad(res, `There's already a category called "${name}".`);
  }
  const slug = await uniqueCategorySlug(name);
  try {
    const { rows } = await query(
      'INSERT INTO categories (company_id, name, slug, sort_order) VALUES ($3, $1, $2, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories WHERE company_id = $3)) RETURNING id, name, slug',
      [name, slug, companyId()]
    );
    res.json({ category: rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Another category was just added — please try again.' });
    throw err;
  }
}));

app.put('/api/admin/categories/:id', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return bad(res, 'Unknown category.');
  const body = req.body || {};
  const current = (await query('SELECT name, slug FROM categories WHERE id = $1 AND company_id = $2', [id, companyId()])).rows[0];
  if (!current) return res.status(404).json({ error: 'Category not found.' });

  const fields = {};
  if (body.name !== undefined) {
    const name = textField(body.name, 60);
    if (!name) return bad(res, 'Please enter a category name (up to 60 characters).');
    if ((await query('SELECT 1 FROM categories WHERE company_id = $3 AND lower(name) = lower($1) AND id <> $2', [name, id, companyId()])).rows[0]) {
      return bad(res, `There's already a category called "${name}".`);
    }
    if (name !== current.name) fields.name = name;
  }
  if (body.slug !== undefined) {
    if (typeof body.slug !== 'string' || !body.slug.trim()) return bad(res, 'The category address (slug) can\'t be empty.');
    const slug = await uniqueCategorySlug(body.slug, id);
    if (slug !== current.slug) fields.slug = slug;
  }
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') return bad(res, 'Invalid value for "visible".');
    fields.active = body.active;
  }
  const entries = Object.entries(fields);
  if (!entries.length) return res.json({ ok: true, unchanged: true });

  // Column names come from the fixed set above, never from the request.
  const sets = entries.map(([col], i) => `${col} = $${i + 2}`).join(', ');
  await query(`UPDATE categories SET ${sets} WHERE id = $1 AND company_id = ${Number(companyId())}`, [id, ...entries.map(([, v]) => v)]);
  if (fields.name) {
    const members = (await query('SELECT product_id FROM product_categories WHERE company_id = $2 AND category_id = $1', [id, companyId()])).rows.map((r) => Number(r.product_id));
    await transaction(async (tx) => { await refreshCategoryText(tx, members); });
  }
  const row = (await query('SELECT id, name, slug, active FROM categories WHERE id = $1 AND company_id = $2', [id, companyId()])).rows[0];
  res.json({ ok: true, category: row });
}));

// Delete a category. Its products stay (they just lose this label).
app.delete('/api/admin/categories/:id', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return bad(res, 'Unknown category.');
  const result = await transaction(async (tx) => {
    const cat = (await tx`SELECT name FROM categories WHERE company_id = ${companyId()} AND id = ${id} FOR UPDATE`).rows[0];
    if (!cat) return null;
    const members = (await tx`SELECT product_id FROM product_categories WHERE company_id = ${companyId()} AND category_id = ${id}`).rows.map((r) => Number(r.product_id));
    await tx`DELETE FROM categories WHERE company_id = ${companyId()} AND id = ${id}`; // the links go with it (ON DELETE CASCADE)
    await refreshCategoryText(tx, members);
    return { removed: cat.name, products: members.length };
  });
  if (!result) return res.status(404).json({ error: 'Category not found.' });
  res.json({ ok: true, ...result });
}));

// Order of the category filters in the shop: JSON { ids: [categoryId, …] }, first = leftmost. Must list every category once.
app.put('/api/admin/categories-order', requireAdmin, requireCsrf, ah(async (req, res) => {
  const ids = req.body && req.body.ids;
  if (!Array.isArray(ids) || ids.some((n) => !Number.isInteger(n))) return bad(res, 'Invalid order.');
  const current = (await query('SELECT id FROM categories WHERE company_id = $1', [companyId()])).rows.map((r) => r.id);
  if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((n) => current.includes(n))) {
    return bad(res, 'The category list changed — please refresh and try again.');
  }
  await transaction(async (tx) => {
    for (let i = 0; i < ids.length; i++) await tx`UPDATE categories SET sort_order = ${i + 1} WHERE company_id = ${companyId()} AND id = ${ids[i]}`;
    await refreshCategoryText(tx, null);
  });
  res.json({ ok: true });
}));

app.post('/api/admin/products', requireAdmin, requireCsrf, ah(async (req, res) => {
  const body = req.body || {};
  const parsed = productFields(body, { partial: false });
  if (parsed.error) return bad(res, parsed.error);
  const f = parsed.value;
  const quantity = body.quantity === undefined ? 0 : intField(body.quantity, 0, 1000000);
  if (quantity === undefined) return bad(res, 'Starting stock must be a whole number, 0 or more.');
  const catIds = categoryIdsField(body.category_ids);
  if (catIds && catIds.error) return bad(res, catIds.error);

  if (await productCapReached()) return bad(res, `A store can have up to ${MAX_PRODUCTS} products.`);
  const slug = await uniqueSlug(f.product_name);
  let created;
  try {
    created = await transaction(async (tx) => {
      const next = (await tx`
        SELECT COALESCE(MAX(substring(sku from '([0-9]+)$')::int), 0) + 1 AS n FROM products WHERE company_id = ${companyId()} AND sku ~ '-[0-9]+$'
      `).rows[0].n;
      const sku = 'SKU-' + String(next).padStart(3, '0');
      const { rows } = await tx`
        INSERT INTO products (company_id, product_name, slug, sku, link, colour, size, product_group, price, description, active, sort_order)
        VALUES (${companyId()}, ${f.product_name}, ${slug}, ${sku}, ${'/products/' + slug + '.html'},
                ${f.colour || null}, ${f.size || null}, ${f.product_group || null}, ${f.price}, ${f.description || ''}, ${f.active !== false},
                (SELECT COALESCE(MIN(sort_order), 1) - 1 FROM products WHERE company_id = ${companyId()}))
        RETURNING id, sku, slug
      `;
      await tx`
        INSERT INTO inventory (company_id, product_id, product_name, product_slug, quantity)
        VALUES (${companyId()}, ${sku}, ${f.product_name}, ${slug}, ${quantity})
      `;
      if (catIds && catIds.length) await setProductCategories(tx, rows[0].id, catIds);
      if (quantity > 0) {
        await tx`
          INSERT INTO inventory_log (company_id, product_id, change, quantity_after, note, admin_email)
          VALUES (${companyId()}, ${sku}, ${quantity}, ${quantity}, 'Starting stock', ${req.admin.email})
        `;
      }
      return rows[0];
    });
  } catch (err) {
    if (err.userError) return bad(res, err.userError);
    if (err.code === '23505') return res.status(409).json({ error: 'Another product was just added — please try again.' });
    throw err;
  }
  res.json({ product: { id: Number(created.id), sku: created.sku, slug: created.slug } }); // new products start at the top of the shop
}));

// Create a variant of a product: a copy (photos, description, price, categories …) that differs
// only by title, tag and price. Variants are linked through the Group (set on both if there was none),
// and the tag is what tells them apart on the product page.
app.post('/api/admin/products/:id/variant', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return bad(res, 'Unknown product.');
  const body = req.body || {};
  const name = textField(body.name, 120);
  const tag = textField(body.size, 40);
  if (!name) return bad(res, 'Please enter a title (up to 120 characters).');
  if (!tag) return bad(res, 'Please enter a tag for this variant, e.g. "200 ml".');
  const price = priceField(body.price);
  if (price === undefined) return bad(res, 'Please enter a price greater than 0 for this variant (rupees, up to 2 decimals).');
  const quantity = body.quantity === undefined || body.quantity === '' ? 0 : intField(body.quantity, 0, 1000000);
  if (quantity === undefined) return bad(res, 'Starting stock must be a whole number, 0 or more.');

  if (await productCapReached()) return bad(res, `A store can have up to ${MAX_PRODUCTS} products.`);
  const slug = await uniqueSlug(name);
  let created;
  try {
    created = await transaction(async (tx) => {
      const src = (await tx`SELECT * FROM products WHERE company_id = ${companyId()} AND id = ${id} FOR UPDATE`).rows[0];
      if (!src) { const e = new Error('none'); e.notFound = true; throw e; }
      if (!src.size || !src.size.trim()) {
        const e = new Error('notag');
        e.userError = `Give "${src.product_name}" its own tag first (e.g. 100 ml) and save, so shoppers can tell it apart from its variants.`;
        throw e;
      }
      const group = src.product_group || src.product_name;
      // Tags must tell the variants apart, including the original's.
      const clash = (await tx`
        SELECT 1 FROM products WHERE company_id = ${companyId()} AND (product_group = ${group} OR id = ${id}) AND lower(trim(size)) = lower(${tag})`).rows[0];
      if (clash) { const e = new Error('dup'); e.userError = `Another variant of this product already has the tag "${tag}".`; throw e; }

      const next = (await tx`
        SELECT COALESCE(MAX(substring(sku from '([0-9]+)$')::int), 0) + 1 AS n FROM products WHERE company_id = ${companyId()} AND sku ~ '-[0-9]+$'
      `).rows[0].n;
      const sku = 'SKU-' + String(next).padStart(3, '0');
      if (!src.product_group) await tx`UPDATE products SET product_group = ${group} WHERE company_id = ${companyId()} AND id = ${id}`;
      const { rows } = await tx`
        INSERT INTO products (company_id, product_name, slug, sku, link, colour, size, product_group, price, description, active, sort_order)
        VALUES (${companyId()}, ${name}, ${slug}, ${sku}, ${'/products/' + slug + '.html'}, ${src.colour}, ${tag}, ${group},
                ${price}, ${src.description || ''}, ${src.active}, ${src.sort_order == null ? null : src.sort_order})
        RETURNING id, sku, slug, size`;
      const newId = rows[0].id;
      await tx`INSERT INTO inventory (company_id, product_id, product_name, product_slug, quantity) VALUES (${companyId()}, ${sku}, ${name}, ${slug}, ${quantity})`;
      if (quantity > 0) {
        await tx`INSERT INTO inventory_log (company_id, product_id, change, quantity_after, note, admin_email)
                 VALUES (${companyId()}, ${sku}, ${quantity}, ${quantity}, 'Starting stock', ${req.admin.email})`;
      }
      await tx`INSERT INTO product_categories (company_id, product_id, category_id) SELECT ${companyId()}, ${newId}, category_id FROM product_categories WHERE company_id = ${companyId()} AND product_id = ${id}`;
      await tx`UPDATE products SET category = ${src.category} WHERE company_id = ${companyId()} AND id = ${newId}`;
      await tx`INSERT INTO product_images (company_id, product_id, url, data, content_type, position)
               SELECT ${companyId()}, ${newId}, url, data, content_type, position FROM product_images WHERE company_id = ${companyId()} AND product_id = ${id} ORDER BY position, id`;
      return rows[0];
    });
  } catch (err) {
    if (err.notFound) return res.status(404).json({ error: 'Product not found.' });
    if (err.userError) return bad(res, err.userError);
    if (err.code === '23505') return res.status(409).json({ error: 'Another product was just added — please try again.' });
    throw err;
  }
  res.json({ product: { id: Number(created.id), sku: created.sku, slug: created.slug, size: created.size } });
}));

app.put('/api/admin/products/:id', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return bad(res, 'Unknown product.');
  const body = req.body || {};
  const parsed = productFields(body, { partial: true });
  if (parsed.error) return bad(res, parsed.error);
  const fields = { ...parsed.value };
  const catIds = categoryIdsField(body.category_ids);
  if (catIds && catIds.error) return bad(res, catIds.error);

  const current = (await query('SELECT slug, sku, price FROM products WHERE id = $1 AND company_id = $2', [id, companyId()])).rows[0];
  if (!current) return res.status(404).json({ error: 'Product not found.' });

  // The page address. Typed text is cleaned up into a slug, and a number is
  // added ("-2") if another product already uses it.
  let newSlug = null;
  if (body.slug !== undefined) {
    if (typeof body.slug !== 'string' || !body.slug.trim()) return bad(res, 'The page address (slug) can\'t be empty.');
    const wanted = await uniqueSlug(body.slug, id);
    if (wanted !== current.slug) { fields.slug = wanted; fields.link = '/products/' + wanted + '.html'; newSlug = wanted; }
  }

  const entries = Object.entries(fields);
  if (!entries.length && catIds === undefined) return bad(res, 'Nothing to update.');

  // Column names come from the fixed list in productFields() and the slug/link above, never from the request.
  const sets = entries.map(([col], i) => `${col} = $${i + 2}`).join(', ');
  const { rows } = entries.length
    ? await query(`UPDATE products SET ${sets} WHERE id = $1 AND company_id = ${Number(companyId())} RETURNING sku, slug, product_name`, [id, ...entries.map(([, v]) => v)])
    : { rows: [{ sku: current.sku, slug: current.slug, product_name: null }] }; // only the categories are changing
  if (catIds !== undefined) {
    try {
      await transaction(async (tx) => { await setProductCategories(tx, id, catIds); });
    } catch (err) {
      if (err.userError) return bad(res, err.userError);
      throw err;
    }
  }
  if (fields.price !== undefined && Number(current.price) !== fields.price) {
    await query(
      'INSERT INTO price_log (company_id, product_id, old_price, new_price, admin_email) VALUES ($5, $1, $2, $3, $4)',
      [current.sku || 'id-' + id, current.price, fields.price, req.admin.email, companyId()]
    );
  }
  if (rows[0].sku && (fields.product_name || fields.slug)) {
    await query('UPDATE inventory SET product_name = $1, product_slug = $2 WHERE product_id = $3 AND company_id = $4', [rows[0].product_name, rows[0].slug, rows[0].sku, companyId()]);
  }
  res.json({ ok: true, slug: rows[0].slug, slugChanged: !!newSlug });
}));

// Permanently remove a product (and its photos and stock record). Paid orders
// keep their own copy of what was bought, so history is unaffected.
app.delete('/api/admin/products/:id', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return bad(res, 'Unknown product.');
  let removed;
  try {
    removed = await transaction(async (tx) => {
      const product = (await tx`SELECT sku, product_name FROM products WHERE company_id = ${companyId()} AND id = ${id} FOR UPDATE`).rows[0];
      if (!product) { const e = new Error('none'); e.notFound = true; throw e; }
      if (product.sku) {
        const inv = (await tx`SELECT reserved FROM inventory WHERE company_id = ${companyId()} AND product_id = ${product.sku} FOR UPDATE`).rows[0];
        if (inv && inv.reserved > 0) {
          const e = new Error('held');
          e.userError = `${inv.reserved} unit(s) are held for a payment in progress. Wait for it to finish (or hide the product instead) and try again.`;
          throw e;
        }
        await tx`DELETE FROM inventory WHERE company_id = ${companyId()} AND product_id = ${product.sku}`;
      }
      await tx`DELETE FROM products WHERE company_id = ${companyId()} AND id = ${id}`; // photos go with it (ON DELETE CASCADE)
      return product;
    });
  } catch (err) {
    if (err.notFound) return res.status(404).json({ error: 'Product not found.' });
    if (err.userError) return bad(res, err.userError);
    throw err;
  }
  res.json({ ok: true, removed: removed.product_name });
}));

// ---- Sample products: a few ready-made products so a new store can see how it looks before real ones are added ----
const { SAMPLES, sampleRows, addSamples } = require('./_lib/samples');
const sampleIds = () => sampleRows(sql, companyId());

app.get('/api/admin/sample-products', requireAdmin, ah(async (req, res) => {
  res.json({ count: (await sampleIds()).length, available: SAMPLES.length });
}));

app.post('/api/admin/sample-products', requireAdmin, requireCsrf, ah(async (req, res) => {
  if ((await sampleIds()).length) return bad(res, 'Sample products are already in your store. Remove them first if you want to add them again.');
  const have = Number((await query('SELECT count(*)::int AS n FROM products WHERE company_id = $1', [companyId()])).rows[0].n);
  if (have + SAMPLES.length > MAX_PRODUCTS) return bad(res, `A store can have up to ${MAX_PRODUCTS} products.`);
  const added = await transaction((tx) => addSamples(tx, companyId()));
  res.json({ ok: true, added });
}));

app.delete('/api/admin/sample-products', requireAdmin, requireCsrf, ah(async (req, res) => {
  const rows = await sampleIds();
  let removed = 0;
  await transaction(async (tx) => {
    for (const r of rows) {
      const inv = (await tx`SELECT reserved FROM inventory WHERE company_id = ${companyId()} AND product_id = ${r.sku} FOR UPDATE`).rows[0];
      if (inv && inv.reserved > 0) continue; // a payment is in progress for it; leave it
      await tx`DELETE FROM inventory WHERE company_id = ${companyId()} AND product_id = ${r.sku}`;
      await tx`DELETE FROM products WHERE company_id = ${companyId()} AND id = ${r.id}`;
      removed++;
    }
  });
  res.json({ ok: true, removed });
}));

// Change many prices at once: JSON { changes: [{ id, price }, …], note }.
// All-or-nothing, and every change is logged. Shoppers see new prices straight
// away (carts only hold product ids); a payment already in progress keeps the
// price it started with, because its amount was fixed when it began.
app.post('/api/admin/prices', requireAdmin, requireCsrf, ah(async (req, res) => {
  const { changes, note } = req.body || {};
  if (!Array.isArray(changes) || !changes.length || changes.length > 200) return bad(res, 'Nothing to update.');
  const cleanNote = textField(note, 200);
  if (cleanNote === undefined) return bad(res, 'Note is too long.');

  const parsed = [];
  const seen = new Set();
  for (const c of changes) {
    const id = intField(c && c.id, 1, 1000000000);
    const price = priceField(c && c.price);
    if (id === undefined || price === undefined) return bad(res, 'Every price must be greater than 0 (rupees, up to 2 decimals).');
    if (seen.has(id)) return bad(res, 'A product appears twice in the list.');
    seen.add(id);
    parsed.push({ id, price });
  }

  let result;
  try {
    result = await transaction(async (tx) => {
      let updated = 0;
      for (const { id, price } of parsed) {
        const row = (await tx`SELECT sku, price FROM products WHERE company_id = ${companyId()} AND id = ${id} FOR UPDATE`).rows[0];
        if (!row) { const e = new Error('gone'); e.userError = 'A product no longer exists — please refresh the page.'; throw e; }
        if (row.price !== null && Number(row.price) === price) continue;
        await tx`UPDATE products SET price = ${price} WHERE company_id = ${companyId()} AND id = ${id}`;
        await tx`
          INSERT INTO price_log (company_id, product_id, old_price, new_price, note, admin_email)
          VALUES (${companyId()}, ${row.sku || 'id-' + id}, ${row.price}, ${price}, ${cleanNote}, ${req.admin.email})
        `;
        updated++;
      }
      return { updated, unchanged: parsed.length - updated };
    });
  } catch (err) {
    if (err.userError) return bad(res, err.userError);
    throw err;
  }
  res.json(result);
}));

app.get('/api/admin/price-log', requireAdmin, ah(async (req, res) => {
  const { rows } = await query(`
    SELECT l.id, l.product_id AS sku, p.product_name AS name, l.old_price::float AS old_price, l.new_price::float AS new_price,
           l.note, l.admin_email, l.created_at
    FROM price_log l LEFT JOIN products p ON p.sku = l.product_id AND p.company_id = l.company_id
    WHERE l.company_id = $1
    ORDER BY l.id DESC LIMIT 100
  `, [companyId()]);
  res.json({ log: rows });
}));

// Set the order products appear in the shop: JSON { ids: [productId, …] }, first = top.
// Must list every product exactly once.
app.put('/api/admin/products-order', requireAdmin, requireCsrf, ah(async (req, res) => {
  const ids = req.body && req.body.ids;
  if (!Array.isArray(ids) || ids.some((n) => !Number.isInteger(n))) return bad(res, 'Invalid order.');
  const current = (await query('SELECT id FROM products WHERE company_id = $1', [companyId()])).rows.map((r) => Number(r.id));
  if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((n) => current.includes(n))) {
    return bad(res, 'The product list changed — please refresh and try again.');
  }
  await transaction(async (tx) => {
    for (let i = 0; i < ids.length; i++) await tx`UPDATE products SET sort_order = ${i + 1} WHERE company_id = ${companyId()} AND id = ${ids[i]}`;
  });
  res.json({ ok: true });
}));

// What page address a name would get ("my-product", or "my-product-2" if taken) — shown while typing a new product's name.
app.get('/api/admin/slug-preview', requireAdmin, ah(async (req, res) => {
  const name = typeof req.query.name === 'string' ? req.query.name.trim().slice(0, 120) : '';
  if (!name) return res.json({ slug: '' });
  const except = parseInt(req.query.except, 10) || 0; // the product being edited keeps its own slug
  res.json({ slug: await uniqueSlug(name, except) });
}));

// ---- Delivery charges (two groups: Maharashtra + Gujarat, and all other states) ----
app.get('/api/admin/shipping', requireAdmin, ah(async (req, res) => {
  res.json(await getShippingCharges());
}));

app.put('/api/admin/shipping', requireAdmin, requireCsrf, ah(async (req, res) => {
  const body = req.body || {};
  const out = {};
  for (const [field, label] of [['reduced', 'Maharashtra & Gujarat'], ['standard', 'Other states']]) {
    const raw = body[field];
    const n = typeof raw === 'number' ? raw : Number(String(raw == null ? '' : raw).trim());
    if (String(raw).trim() === '' || !Number.isFinite(n) || n < 0 || n > MAX_CHARGE) {
      return bad(res, `"${label}" must be an amount from 0 to ${MAX_CHARGE}.`);
    }
    out[field] = Math.round(n * 100) / 100;
  }
  await saveShippingCharges(out);
  res.json(out);
}));

// ---- Themes (admin → Themes) ----
// A store has a published theme (what visitors see), an optional draft (what the owner is
// working on, visible only to them in preview) and the previous published theme (so a
// publish can be undone). All three are plain JSON in this store's `settings` rows; a theme
// only changes presentation, so nothing about products, cart, checkout or orders is involved.
async function isStoreAdmin(req) {
  if (!req.session || !req.session.userId) return false;
  const { rows } = await query('SELECT is_admin FROM users WHERE id = $1 AND company_id = $2', [req.session.userId, companyId()]);
  return !!(rows[0] && rows[0].is_admin);
}
async function readThemes() {
  const { rows } = await query("SELECT key, value, updated_at FROM settings WHERE company_id = $1 AND key IN ('theme_published', 'theme_draft', 'theme_previous')", [companyId()]);
  const get = (k) => {
    const r = rows.find((x) => x.key === k);
    if (!r) return null;
    try { const v = themes.cleanTheme(JSON.parse(r.value)).value; return v ? { ...v, at: r.updated_at } : null; } catch { return null; }
  };
  return { published: get('theme_published') || { id: themes.DEFAULT_THEME, settings: {}, at: null }, draft: get('theme_draft'), previous: get('theme_previous') };
}
async function writeTheme(key, theme) {
  await query(`INSERT INTO settings (company_id, key, value) VALUES ($1, $2, $3)
    ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [companyId(), key, JSON.stringify({ id: theme.id, settings: theme.settings })]);
}
const dropTheme = (key) => query('DELETE FROM settings WHERE company_id = $1 AND key = $2', [companyId(), key]);
const themeState = async () => ({ ...(await readThemes()), themes: themes.publicThemes(), schema: themes.SCHEMA, fontUrls: themes.fontUrls() });

// Homepage layout (Admin → Homepage content): which parts of the homepage show. These are theme settings, but they are
// saved straight to the live theme (and to the draft too, if there is one) without touching the "previous theme" history.
const LAYOUT_KEYS = ['hero', 'hero_dim', 'slideshow', 'hero_text', 'hero_link', 'show_categories', 'cat_format', 'cat_place', 'story_pos', 'show_shop_heading', 'show_story', 'show_contact', 'grid', 'grid_mobile', 'tiles', 'order'];
const layoutView = (published) => themes.forStorefront({ id: published.id, settings: published.settings });
app.get('/api/admin/layout', requireAdmin, ah(async (req, res) => {
  const { published } = await readThemes();
  res.json({ theme: layoutView(published) });
}));
app.put('/api/admin/layout', requireAdmin, requireCsrf, ah(async (req, res) => {
  const input = req.body && req.body.settings;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return bad(res, 'Nothing to save.');
  if (Object.keys(input).some((k) => !LAYOUT_KEYS.includes(k))) return bad(res, 'Unknown layout setting.');
  const clean = themes.cleanSettings(Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null)));
  if (clean.error) return bad(res, clean.error);
  const current = await readThemes();
  const merge = (t) => {
    const settings = { ...t.settings };
    for (const k of Object.keys(input)) { if (k in clean.value) settings[k] = clean.value[k]; else delete settings[k]; }
    return { id: t.id, settings };
  };
  const published = merge(current.published);
  await writeTheme('theme_published', published);
  if (current.draft) await writeTheme('theme_draft', merge(current.draft));
  res.json({ theme: layoutView(published) });
}));

app.get('/api/admin/themes', requireAdmin, ah(async (req, res) => { res.json(await themeState()); }));

// Save what the owner is working on. Visible only to them (in preview); the live store is untouched.
app.put('/api/admin/themes/draft', requireAdmin, requireCsrf, ah(async (req, res) => {
  const t = themes.cleanTheme(req.body);
  if (t.error) return bad(res, t.error);
  await writeTheme('theme_draft', t.value);
  res.json(await themeState());
}));

app.delete('/api/admin/themes/draft', requireAdmin, requireCsrf, ah(async (req, res) => {
  await dropTheme('theme_draft');
  res.json(await themeState());
}));

// Make a theme live for every visitor. Publishes the theme in the request body if there is one,
// otherwise the saved draft. The theme that was live becomes "previous" so it can be restored.
app.post('/api/admin/themes/publish', requireAdmin, requireCsrf, ah(async (req, res) => {
  const body = req.body || {};
  const current = await readThemes();
  let next;
  if (body.id !== undefined) {
    const t = themes.cleanTheme(body);
    if (t.error) return bad(res, t.error);
    next = t.value;
  } else if (current.draft) {
    next = { id: current.draft.id, settings: current.draft.settings };
  } else {
    return bad(res, 'There is no draft to publish. Pick a theme first.');
  }
  await writeTheme('theme_previous', { id: current.published.id, settings: current.published.settings });
  await writeTheme('theme_published', next);
  await dropTheme('theme_draft');
  res.json(await themeState());
}));

// Go back to the theme that was live before the last publish (and keep the one being replaced, so it can be undone too).
app.post('/api/admin/themes/restore', requireAdmin, requireCsrf, ah(async (req, res) => {
  const current = await readThemes();
  if (!current.previous) return bad(res, 'There is no earlier theme to restore.');
  await writeTheme('theme_published', { id: current.previous.id, settings: current.previous.settings });
  await writeTheme('theme_previous', { id: current.published.id, settings: current.published.settings });
  res.json(await themeState());
}));

// Put the store back to how it originally looked: the default theme, no customizations, no draft and no
// history. This is permanent, so the request must carry the word "delete" typed by the owner (the admin
// asks for it; the server insists on it too, so a stray or forged request cannot do it by accident).
// Only the three theme rows of THIS store are removed: products, orders, logo, accent colour and homepage
// text are not touched.
app.post('/api/admin/themes/reset', requireAdmin, requireCsrf, ah(async (req, res) => {
  const typed = req.body && typeof req.body.confirm === 'string' ? req.body.confirm.trim().toLowerCase() : '';
  if (typed !== 'delete') return bad(res, 'To reset your theme, type the word delete to confirm.');
  await query("DELETE FROM settings WHERE company_id = $1 AND key IN ('theme_published', 'theme_draft', 'theme_previous')", [companyId()]);
  res.json(await themeState());
}));

// ---- Delete everything in the store (admin → Settings → Danger zone) ----
// The most destructive thing in the product, so it has more guards than anything else:
//   * a preview of exactly what would go (counts), so nobody confirms blind;
//   * a backup download first (products, orders, customers as JSON);
//   * the store's exact name AND the admin's own password, plus an explicit "I understand";
//   * a refusal while a customer is part-way through paying;
//   * one transaction, so it is all or nothing; and it only ever touches this store (company_id).
// It removes the store's catalogue, stock, orders, payments, homepage content and theme/delivery settings.
// It keeps the store itself (name, address, domain), every login (admin and customers, so nobody has to
// register again; their saved carts are emptied) and, unless asked, the payment / delivery / email connections. Homepage text goes back to the starter wording.
async function storeCounts() {
  const cid = companyId();
  const n = async (text) => Number((await query(text, [cid])).rows[0].n);
  const [products, photos, categories, orders, paid, unfulfilled, refundNeeded, inProgress, customers] = await Promise.all([
    n('SELECT count(*) AS n FROM products WHERE company_id = $1'),
    n('SELECT count(*) AS n FROM product_images WHERE company_id = $1'),
    n('SELECT count(*) AS n FROM categories WHERE company_id = $1'),
    n('SELECT count(*) AS n FROM orders WHERE company_id = $1'),
    n("SELECT count(*) AS n FROM orders WHERE company_id = $1 AND status = 'paid'"),
    n("SELECT count(*) AS n FROM orders WHERE company_id = $1 AND status = 'paid' AND NOT fulfilled"),
    n("SELECT count(*) AS n FROM orders WHERE company_id = $1 AND status = 'refund_needed'"),
    n("SELECT count(*) AS n FROM orders WHERE company_id = $1 AND status = 'awaiting_payment'"),
    n('SELECT count(*) AS n FROM users WHERE company_id = $1 AND NOT is_admin')
  ]);
  return { products, photos, categories, orders, paidOrders: paid, unshippedOrders: unfulfilled, refundNeeded, paymentsInProgress: inProgress, customers };
}

app.get('/api/admin/wipe-preview', requireAdmin, ah(async (req, res) => {
  const counts = await storeCounts();
  res.json({ storeName: currentCompany().name, counts, blocked: counts.paymentsInProgress > 0
    ? `${counts.paymentsInProgress} customer payment${counts.paymentsInProgress === 1 ? ' is' : 's are'} in progress right now. Wait a few minutes (unpaid holds expire after ${PAYMENT_HOLD_MINUTES} minutes) and try again.` : null });
}));

// A copy of the store's data, to keep before deleting. Photos are not included (they are binary).
app.get('/api/admin/export', requireAdmin, ah(async (req, res) => {
  const cid = companyId();
  const q = async (text) => (await query(text, [cid])).rows;
  const [products, categories, orders, customers, content] = await Promise.all([
    q(`SELECT p.sku, p.slug, p.product_name AS name, p.price, p.description, p.colour, p.size, p.product_group AS "group", p.active,
              COALESCE(i.quantity, 0) AS stock,
              COALESCE((SELECT json_agg(c.name ORDER BY c.sort_order) FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = p.id), '[]'::json) AS categories
         FROM products p LEFT JOIN inventory i ON i.product_id = p.sku AND i.company_id = p.company_id
        WHERE p.company_id = $1 ORDER BY p.sort_order NULLS LAST, p.id`),
    q('SELECT name, slug, active FROM categories WHERE company_id = $1 ORDER BY sort_order, id'),
    q(`SELECT o.id, o.status, o.total, o.shipping, o.items, o.address, o.phone, o.created_at, o.paid_at, o.razorpay_payment_id AS payment_id,
              o.fulfilled, o.courier, o.tracking_number, COALESCE(u.name, o.guest_name) AS customer_name, COALESCE(o.guest_email, u.email) AS customer_email,
              COALESCE(o.guest_instagram, u.instagram) AS instagram
         FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE o.company_id = $1 ORDER BY o.id DESC LIMIT 20000`),
    q('SELECT name, email, address, created_at FROM users WHERE company_id = $1 AND NOT is_admin ORDER BY id'),
    q("SELECT key, value FROM site_content WHERE company_id = $1 AND value IS NOT NULL ORDER BY key")
  ]);
  const day = new Date().toISOString().slice(0, 10);
  res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${currentCompany().slug}-backup-${day}.json"`, 'Cache-Control': 'no-store' });
  res.send(JSON.stringify({
    exportedAt: new Date().toISOString(), store: { name: currentCompany().name, slug: currentCompany().slug },
    note: 'Product photos are not included in this file.',
    products, categories, customers, homepageText: Object.fromEntries(content.map((r) => [r.key, r.value])),
    orders: orders.map((o) => ({ ...o, items: (() => { try { return JSON.parse(o.items); } catch { return o.items; } })() }))
  }, null, 2));
}));

app.post('/api/admin/wipe', authLimiter, requireAdmin, requireCsrf, ah(async (req, res) => {
  const b = req.body || {};
  const company = currentCompany();
  if (b.understand !== true) return bad(res, 'Please tick the box to confirm you understand this cannot be undone.');
  if (typeof b.storeName !== 'string' || b.storeName.trim() !== company.name) return bad(res, `Type the store name exactly as it is written (${company.name}).`);
  if (typeof b.password !== 'string' || !b.password) return bad(res, 'Enter your admin password to confirm.');
  const user = (await query('SELECT password_hash FROM users WHERE id = $1 AND company_id = $2', [req.session.userId, companyId()])).rows[0];
  if (!user || !(await bcrypt.compare(b.password, user.password_hash))) return res.status(403).json({ error: 'That password is not correct.' });

  const before = await storeCounts();
  if (before.paymentsInProgress > 0) return res.status(409).json({ error: `${before.paymentsInProgress} customer payment(s) are in progress. Wait a few minutes and try again.` });

  const disconnect = b.disconnect === true;
  const cid = companyId();
  const wasHome = !!(await query('SELECT is_primary FROM companies WHERE id = $1', [cid])).rows[0].is_primary;
  await transaction(async (tx) => {
    // children before parents: payments → orders; the catalogue; logs and requests; content and settings.
    // Logins are NOT deleted (the owner's and every customer's), so everyone can still log in; only saved carts are emptied.
    await tx`DELETE FROM payments WHERE company_id = ${cid}`;
    await tx`DELETE FROM orders WHERE company_id = ${cid}`;
    await tx`UPDATE users SET cart = '[]' WHERE company_id = ${cid}`;
    await tx`DELETE FROM product_images WHERE company_id = ${cid}`;
    await tx`DELETE FROM product_categories WHERE company_id = ${cid}`;
    await tx`DELETE FROM products WHERE company_id = ${cid}`;
    await tx`DELETE FROM categories WHERE company_id = ${cid}`;
    await tx`DELETE FROM inventory WHERE company_id = ${cid}`;
    await tx`DELETE FROM inventory_log WHERE company_id = ${cid}`;
    await tx`DELETE FROM price_log WHERE company_id = ${cid}`;
    await tx`DELETE FROM notify_requests WHERE company_id = ${cid}`;
    await tx`DELETE FROM auth_attempts WHERE company_id = ${cid}`;
    await tx`DELETE FROM site_content WHERE company_id = ${cid}`;
    // exact keys, never a pattern: the theme, the delivery charges, and (only if asked) the saved connections
    await tx`DELETE FROM settings WHERE company_id = ${cid} AND key = ANY(${['theme_published', 'theme_draft', 'theme_previous', 'ship_default', 'ship_reduced']})`;
    if (disconnect) await tx`DELETE FROM settings WHERE company_id = ${cid} AND key = ANY(${Object.keys(CONFIG_FIELDS).map((k) => 'cfg_' + k)})`;
    // the homepage goes back to the starter wording, like a brand-new store
    for (const [key, value] of Object.entries(registerPlatform.starterContent(company.name, req.admin.email))) {
      await tx`INSERT INTO site_content (company_id, key, value) VALUES (${cid}, ${key}, ${value})`;
    }
    // ...and the store is as it was when it was first created: not the home page of the site any more (so the
    // root address is the platform again) and with the setup wizard back at its start (so it can be set up again).
    await tx`UPDATE companies SET is_primary = false WHERE id = ${cid}`;
    await tx`INSERT INTO onboarding_state (company_id, step, template, data, completed_at)
             VALUES (${cid}, 2, NULL, '{}'::jsonb, NULL)
             ON CONFLICT (company_id) DO UPDATE SET step = 2, template = NULL, data = '{}'::jsonb, completed_at = NULL, updated_at = now()`;
  });
  forgetCompany();
  console.log(`STORE WIPED: company ${cid} (${company.slug}) by ${req.admin.email}`, JSON.stringify(before));
  const { customers, ...removed } = before;
  // Sign this browser out of the store's admin (the login itself is kept, so they can log in again) and forget the
  // store this browser was remembering (path mode), then point it at the YouSellUp home page: the site's root if
  // this store was the home page (which is the platform again now), otherwise the platform page.
  const platform = platformUrl(req);
  const redirect = !platform || wasHome ? (platform ? platform.replace(/\/platform\.html$/, '/') : '/') : platform;
  req.session.destroy(() => {
    res.clearCookie('ys.sid', { path: '/' });
    res.clearCookie(STORE_COOKIE, { path: '/' });
    res.json({ ok: true, removed, kept: { logins: customers }, disconnected: disconnect, homePageReleased: wasHome, loggedOut: true, redirect });
  });
}));

// The address customers use for THIS store (path mode: <site>/s/<slug>; otherwise the host the admin was opened on).
const ownStoreUrl = (req) => (pathMode() ? `${req.protocol}://${req.get('host')}/s/${currentCompany().slug}` : `${req.protocol}://${req.get('host')}`);

// ---- Dashboard (admin → Home) ----
// One request for everything the Home screen shows, all for this store only.
app.get('/api/admin/overview', requireAdmin, ah(async (req, res) => {
  const cid = companyId();
  const one = async (text) => (await query(text, [cid])).rows[0];
  const [orders, stock, low, customers, latest, cfg] = await Promise.all([
    one(`SELECT count(*) FILTER (WHERE status = 'paid' AND NOT fulfilled)::int AS to_ship,
                count(*) FILTER (WHERE status = 'refund_needed')::int AS refund_needed,
                count(*) FILTER (WHERE status = 'paid' AND paid_at > now() - interval '7 days')::int AS week_orders,
                COALESCE(sum(total) FILTER (WHERE status = 'paid' AND paid_at > now() - interval '7 days'), 0)::float AS week_sales,
                count(*) FILTER (WHERE status = 'paid' AND paid_at > now() - interval '1 day')::int AS day_orders,
                COALESCE(sum(total) FILTER (WHERE status = 'paid' AND paid_at > now() - interval '1 day'), 0)::float AS day_sales,
                count(*) FILTER (WHERE status = 'paid')::int AS all_paid
           FROM orders WHERE company_id = $1`),
    one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE p.active)::int AS active,
                count(*) FILTER (WHERE p.active AND COALESCE(i.quantity, 0) - COALESCE(i.reserved, 0) <= 0)::int AS out_of_stock
           FROM products p LEFT JOIN inventory i ON i.product_id = p.sku AND i.company_id = p.company_id WHERE p.company_id = $1`),
    query(`SELECT p.product_name AS name, p.sku, COALESCE(i.quantity, 0) - COALESCE(i.reserved, 0) AS available
             FROM products p LEFT JOIN inventory i ON i.product_id = p.sku AND i.company_id = p.company_id
            WHERE p.company_id = $1 AND p.active AND COALESCE(i.quantity, 0) - COALESCE(i.reserved, 0) BETWEEN 1 AND 3
            ORDER BY available, p.product_name LIMIT 6`, [cid]),
    one('SELECT count(*)::int AS n FROM users WHERE company_id = $1 AND NOT is_admin'),
    query(`SELECT o.id, o.total::float AS total, o.status, o.paid_at, o.fulfilled, o.items, COALESCE(u.name, o.guest_name) AS customer
             FROM orders o LEFT JOIN users u ON u.id = o.user_id
            WHERE o.company_id = $1 AND o.status IN ('paid', 'refund_needed') ORDER BY o.created_at DESC LIMIT 5`, [cid]),
    getConfig()
  ]);
  res.json({
    store: { name: currentCompany().name, url: ownStoreUrl(req) },
    paymentsConnected: !!(cfg.razorpay_key_id && cfg.razorpay_key_secret),
    orders: { toShip: orders.to_ship, refundNeeded: orders.refund_needed, week: { count: orders.week_orders, sales: orders.week_sales }, day: { count: orders.day_orders, sales: orders.day_sales }, allPaid: orders.all_paid },
    products: { total: stock.total, active: stock.active, outOfStock: stock.out_of_stock, low: low.rows },
    customers: customers.n,
    latestOrders: latest.rows.map((o) => {
      let items = 0; try { items = JSON.parse(o.items).reduce((n, i) => n + (i.qty || 1), 0); } catch (e) { /* unreadable: leave 0 */ }
      return { id: o.id, customer: o.customer || 'Guest', total: o.total, status: o.status, paidAt: o.paid_at, fulfilled: o.fulfilled, items };
    })
  });
}));

// "Test connection" for the optional services. Each answers in plain words and never echoes a secret.
app.post('/api/admin/settings/test', authLimiter, requireAdmin, requireCsrf, ah(async (req, res) => {
  const service = req.body && req.body.service;
  const cfg = await getConfig();
  if (service === 'razorpay') {
    const rz = await razorpayClient();
    if (!rz) return res.json({ ok: false, message: 'Add your Key ID and Key secret first, then save them.' });
    try {
      await rz.orders.all({ count: 1 });
      return res.json({ ok: true, message: 'Connected. Razorpay accepted your keys.' });
    } catch (err) {
      if (err && (err.statusCode === 401 || err.statusCode === 403)) {
        return res.json({ ok: false, message: 'Razorpay did not accept these keys. Check the Key ID and Key secret were copied exactly, and that both come from the same mode (test or live).' });
      }
      return res.json({ ok: false, message: 'Could not reach Razorpay just now. Please try again in a minute.' });
    }
  }
  if (service === 'delhivery') {
    const token = cfg.delhivery_token || process.env.DELHIVERY_TOKEN;
    if (!token) return res.json({ ok: false, message: 'Add your Delhivery API token first, then save it.' });
    const r = await verifyToken(token);
    return res.json(r.ok ? { ok: true, message: 'Connected. Delhivery accepted your token, so customers\\u2019 PIN codes will be checked.' }
      : { ok: false, message: r.reason === 'rejected' ? 'Delhivery did not accept this token. Check it was copied exactly.' : 'Could not reach Delhivery just now. Please try again in a minute.' });
  }
  if (service === 'smtp') {
    const r = await verifySmtp();
    if (r.ok) return res.json({ ok: true, message: r.source === 'own' ? 'Connected. Your email account accepted the login.' : 'Order emails are sent by the platform, with your store name as the sender.' });
    return res.json({ ok: false, message: r.reason === 'not-set' ? 'Fill in the email login, password and sender address first, then save.'
      : r.reason === 'rejected' ? 'The email account did not accept this login. Check the login and password.'
      : 'Could not connect to that email server. Check the host and port.' });
  }
  return bad(res, 'Unknown service.');
}));

// ---- Home page of the site (admin → Settings → Home page) ----
// One store at a time can be what visitors see at the site's home address (https://<site>/). The first store to
// finish setup gets it automatically (see platform.js); here the owner can release it, or claim it when it is free.
app.post('/api/admin/home-page', requireAdmin, requireCsrf, ah(async (req, res) => {
  const want = req.body && req.body.use;
  if (typeof want !== 'boolean') return bad(res, 'Invalid request.');
  const id = companyId();
  if (want) {
    let claimed;
    try {
      claimed = (await query("UPDATE companies SET is_primary = true WHERE id = $1 AND status = 'active' AND NOT EXISTS (SELECT 1 FROM companies WHERE is_primary AND id <> $1) RETURNING id", [id])).rows[0];
    } catch (err) { if (err.code !== '23505') throw err; }
    if (!claimed) return res.status(409).json({ error: 'Another store is already the home page of this site. Its owner has to release it first.' });
  } else {
    await query('UPDATE companies SET is_primary = false WHERE id = $1', [id]);
  }
  forgetCompany();
  res.json({ ok: true, isHome: want });
}));

// ---- "Get your store live" checklist (admin → Get started) ----
app.get('/api/admin/setup', requireAdmin, ah(async (req, res) => {
  const cid = companyId();
  const [prod, shipping, brand, stock] = await Promise.all([
    query('SELECT count(*)::int AS n FROM products WHERE company_id = $1', [cid]),
    query("SELECT 1 FROM settings WHERE company_id = $1 AND key IN ('ship_default', 'ship_reduced') LIMIT 1", [cid]),
    query("SELECT 1 FROM site_content WHERE company_id = $1 AND ((key = 'brand_color' AND value IS NOT NULL) OR (key = 'logo_image' AND image_data IS NOT NULL)) LIMIT 1", [cid]),
    query('SELECT 1 FROM inventory WHERE company_id = $1 AND quantity > 0 LIMIT 1', [cid])
  ]);
  const cfg = await getConfig();
  const steps = [
    { key: 'product', tab: 'products', done: prod.rows[0].n > 0, title: 'Add your first product', text: 'Give it a name, price and photos under Products.' },
    { key: 'stock', tab: 'inventory', done: stock.rows.length > 0, title: 'Put stock on the shelf', text: 'Products with no stock show as sold out. Set the quantity under Stock.' },
    { key: 'delivery', tab: 'delivery', done: shipping.rows.length > 0, title: 'Set your delivery charges', text: 'Choose what customers pay for delivery (0 for free delivery) under Delivery charges.' },
    { key: 'payments', tab: 'settings', done: !!(cfg.razorpay_key_id && cfg.razorpay_key_secret), title: 'Connect your payment account', text: 'Add your Razorpay keys under Store settings so customers can pay you. Until then your store can\'t take orders.' },
    { key: 'brand', tab: 'site', done: brand.rows.length > 0, title: 'Make it yours', text: 'Upload a logo and pick an accent colour, then edit your homepage words under Homepage content.' }
  ];
  res.json({ steps, complete: steps.every((s) => s.done), done: steps.filter((s) => s.done).length });
}));

// ---- Store settings: name, custom domain and this store's own credentials ----
// Secret values (Razorpay secret, SMTP password …) are never sent back to the
// browser — only whether they are set. A blank field on save means "keep as is";
// "clear: [field]" removes one.
const HOSTNAME_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

app.get('/api/admin/settings', requireAdmin, ah(async (req, res) => {
  const c = currentCompany();
  const cfg = await getConfig();
  const fields = {};
  for (const [k, def] of Object.entries(CONFIG_FIELDS)) {
    fields[k] = def.secret ? { secret: true, set: !!cfg[k] } : { secret: false, set: !!cfg[k], value: cfg[k] || '' };
  }
  const row = (await query('SELECT name, slug, custom_domain FROM companies WHERE id = $1', [c.id])).rows[0];
  const hp = (await query('SELECT (SELECT is_primary FROM companies WHERE id = $1) AS mine, EXISTS (SELECT 1 FROM companies WHERE is_primary AND id <> $1) AS taken', [c.id])).rows[0];
  res.json({
    store: { name: row.name, slug: row.slug, customDomain: row.custom_domain || '', url: ownStoreUrl(req) },
    // which optional services have something saved, so the page can show what is connected
    usingPlatformDelhivery: !cfg.delhivery_token && !!process.env.DELHIVERY_TOKEN,
    usingPlatformEmail: !(cfg.smtp_user && cfg.smtp_pass && cfg.email_from) && !!(process.env.SMTP_USER && process.env.SMTP_PASS && process.env.EMAIL_FROM),
    homePage: { isHome: !!hp.mine, taken: !!hp.taken, url: `${req.protocol}://${req.get('host')}/` },
    fields,
    webhookUrl: `${req.protocol}://${req.get('host')}/api/razorpay-webhook`
  });
}));

app.put('/api/admin/settings', requireAdmin, requireCsrf, ah(async (req, res) => {
  const body = req.body || {};
  const c = currentCompany();

  if (body.name !== undefined) {
    const name = textField(body.name, 60);
    if (!name || name.length < 2) return bad(res, 'Please enter a store name (2–60 characters).');
    await query('UPDATE companies SET name = $1 WHERE id = $2', [name, c.id]);
  }
  if (body.customDomain !== undefined) {
    const d = typeof body.customDomain === 'string' ? body.customDomain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '') : null;
    if (d === null) return bad(res, 'Invalid domain.');
    const root = platformDomain();
    if (d && (!HOSTNAME_RE.test(d) || (root && (d === root || d.endsWith('.' + root))))) {
      return bad(res, 'Enter a domain you own, like shop.example.com (not an address under ' + (root || 'the platform') + ').');
    }
    try {
      await query('UPDATE companies SET custom_domain = $1 WHERE id = $2', [d || null, c.id]);
    } catch (err) {
      if (err.code === '23505') return bad(res, 'That domain is already used by another store.');
      throw err;
    }
  }

  const values = {};
  for (const [k, def] of Object.entries(CONFIG_FIELDS)) {
    const v = body.config && body.config[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') return bad(res, 'Invalid value for ' + k + '.');
    const t = v.trim();
    if (t.length > def.max) return bad(res, `A value is too long (max ${def.max} characters).`);
    if (t !== '') values[k] = t;
  }
  for (const k of Array.isArray(body.clear) ? body.clear : []) if (CONFIG_FIELDS[k]) values[k] = '';
  if (values.smtp_port !== undefined && values.smtp_port !== '' && !/^\d{2,5}$/.test(values.smtp_port)) return bad(res, 'SMTP port must be a number.');
  await saveConfig(values);
  forgetCompany();
  res.json({ ok: true });
}));

// ---- Editable site content (text + images on the homepage) ----
function siteContentView(rows) {
  const texts = {}, images = {};
  for (const r of rows) {
    if (r.has_image) images[r.key] = `/api/site-image/${r.key}?v=${r.version}&s=${currentCompany().slug}`;
    else if (r.value != null && r.value !== '') texts[r.key] = r.value;
  }
  return { texts, images };
}
const SITE_ROWS = 'SELECT key, value, (image_data IS NOT NULL) AS has_image, version FROM site_content WHERE company_id = $1';

// Public: only what the admin has changed; the page keeps its built-in text for the rest.
app.get('/api/site-content', ah(async (req, res) => {
  res.set('Cache-Control', 'public, max-age=30');
  res.json(siteContentView((await query(SITE_ROWS, [companyId()])).rows));
}));

app.get('/api/site-image/:key', ah(async (req, res) => {
  const { rows } = await query('SELECT image_data, content_type FROM site_content WHERE company_id = $2 AND key = $1 AND image_data IS NOT NULL', [req.params.key, companyId()]);
  if (!rows[0]) return res.status(404).end();
  res.set({ 'Content-Type': rows[0].content_type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  res.send(rows[0].image_data);
}));

app.get('/api/admin/site-content', requireAdmin, ah(async (req, res) => {
  res.json({ fields: CMS_FIELDS, groups: CMS_GROUPS, storeName: currentCompany().name, ...siteContentView((await query(SITE_ROWS, [companyId()])).rows) });
}));

// Save text fields: { values: { key: "text" } }. An empty string puts the built-in text back.
app.put('/api/admin/site-content', requireAdmin, requireCsrf, ah(async (req, res) => {
  const values = req.body && req.body.values;
  if (!values || typeof values !== 'object') return bad(res, 'Nothing to save.');
  for (const [key, raw] of Object.entries(values)) {
    const f = CMS_BY_KEY.get(key);
    if (!f || f.type === 'image' || typeof raw !== 'string') return bad(res, `Unknown field: ${key}`);
    const v = raw.trim();
    if (v.length > f.max) return bad(res, `"${f.label}" is too long (max ${f.max} characters).`);
    if (key === 'brand_color' && v !== '' && !COLOR_RE.test(v)) return bad(res, 'The accent colour must be a hex colour like #7d5fbf.');
    if (v === '') await query('UPDATE site_content SET value = NULL, updated_at = now() WHERE company_id = $2 AND key = $1', [key, companyId()]);
    else await query(`INSERT INTO site_content (company_id, key, value) VALUES ($3, $1, $2)
      ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, v, companyId()]);
  }
  res.json({ ok: true });
}));

app.post('/api/admin/site-image/:key', requireAdmin, requireCsrf, ah(async (req, res) => {
  const f = CMS_BY_KEY.get(req.params.key);
  const b64 = req.body && req.body.data;
  if (!f || f.type !== 'image') return res.status(404).json({ error: 'Unknown image.' });
  if (typeof b64 !== 'string') return bad(res, 'No image received.');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > MAX_PHOTO_BYTES) return bad(res, 'That photo is too large (max about 3 MB).');
  const type = imageType(buf);
  if (!type) return bad(res, 'Please upload a JPG, PNG or WebP photo.');
  const { rows } = await query(`INSERT INTO site_content (company_id, key, image_data, content_type) VALUES ($4, $1, $2, $3)
    ON CONFLICT (company_id, key) DO UPDATE SET image_data = EXCLUDED.image_data, content_type = EXCLUDED.content_type,
      version = site_content.version + 1, updated_at = now() RETURNING version`, [f.key, buf, type, companyId()]);
  res.json({ url: `/api/site-image/${f.key}?v=${rows[0].version}&s=${currentCompany().slug}` });
}));

app.delete('/api/admin/site-image/:key', requireAdmin, requireCsrf, ah(async (req, res) => {
  if (!CMS_BY_KEY.has(req.params.key)) return res.status(404).json({ error: 'Unknown image.' });
  await query('UPDATE site_content SET image_data = NULL, content_type = NULL, version = version + 1, updated_at = now() WHERE company_id = $2 AND key = $1', [req.params.key, companyId()]);
  res.json({ ok: true });
}));

// Upload one photo: JSON { data: <base64 of the image file> }.
app.post('/api/admin/products/:id/images', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const b64 = req.body && req.body.data;
  if (Number.isNaN(id) || typeof b64 !== 'string') return bad(res, 'No image received.');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > MAX_PHOTO_BYTES) return bad(res, 'That photo is too large (max about 3 MB).');
  const type = imageType(buf);
  if (!type) return bad(res, 'Please upload a JPG, PNG or WebP photo.');

  const product = (await query('SELECT id FROM products WHERE id = $1 AND company_id = $2', [id, companyId()])).rows[0];
  if (!product) return res.status(404).json({ error: 'Product not found.' });
  const count = (await query('SELECT count(*)::int AS n, COALESCE(MAX(position), -1) AS last FROM product_images WHERE product_id = $1 AND company_id = $2', [id, companyId()])).rows[0];
  if (count.n >= MAX_PHOTOS_PER_PRODUCT) return bad(res, `A product can have up to ${MAX_PHOTOS_PER_PRODUCT} photos.`);

  const { rows } = await query(
    'INSERT INTO product_images (company_id, product_id, data, content_type, position) VALUES ($5, $1, $2, $3, $4) RETURNING id',
    [id, buf, type, count.last + 1, companyId()]
  );
  res.json({ image: { id: rows[0].id, url: '/api/images/' + rows[0].id } });
}));

// Swap a photo's image (after cropping) keeping its place in the gallery. A
// new row is made rather than editing the old one: uploaded photos are cached
// by their id, so a new id is what makes browsers pick up the change.
app.post('/api/admin/images/:id/replace', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const b64 = req.body && req.body.data;
  if (Number.isNaN(id) || typeof b64 !== 'string') return bad(res, 'No image received.');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > MAX_PHOTO_BYTES) return bad(res, 'That photo is too large (max about 3 MB).');
  const type = imageType(buf);
  if (!type) return bad(res, 'Please upload a JPG, PNG or WebP photo.');
  const newId = await transaction(async (tx) => {
    const { rows } = await tx`SELECT product_id, position FROM product_images WHERE company_id = ${companyId()} AND id = ${id}`;
    if (!rows[0]) return null;
    const ins = await tx`
      INSERT INTO product_images (company_id, product_id, data, content_type, position)
      VALUES (${companyId()}, ${rows[0].product_id}, ${buf}, ${type}, ${rows[0].position}) RETURNING id`;
    await tx`DELETE FROM product_images WHERE company_id = ${companyId()} AND id = ${id}`;
    return ins.rows[0].id;
  });
  if (!newId) return res.status(404).json({ error: 'Photo not found.' });
  res.json({ image: { id: newId, url: '/api/images/' + newId } });
}));

app.delete('/api/admin/images/:id', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) return bad(res, 'Unknown photo.');
  const { rowCount } = await query('DELETE FROM product_images WHERE id = $1 AND company_id = $2', [id, companyId()]);
  if (!rowCount) return res.status(404).json({ error: 'Photo not found.' });
  res.json({ ok: true });
}));

// Reorder a product's photos: JSON { ids: [photoId, …] } — the first is the cover.
app.put('/api/admin/products/:id/images/order', requireAdmin, requireCsrf, ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const ids = req.body && req.body.ids;
  if (Number.isNaN(id) || !Array.isArray(ids) || ids.some((n) => !Number.isInteger(n))) return bad(res, 'Invalid order.');
  const current = (await query('SELECT id FROM product_images WHERE product_id = $1 AND company_id = $2', [id, companyId()])).rows.map((r) => r.id);
  if (ids.length !== current.length || !ids.every((n) => current.includes(n))) {
    return bad(res, 'The photo list changed — please refresh and try again.');
  }
  await transaction(async (tx) => {
    for (let i = 0; i < ids.length; i++) await tx`UPDATE product_images SET position = ${i} WHERE company_id = ${companyId()} AND id = ${ids[i]} AND product_id = ${id}`;
  });
  res.json({ ok: true });
}));

// No app.listen() / static file serving here — Vercel serves everything
// outside /api as static files directly, and invokes this file as a
// serverless function only for /api/* requests (see vercel.json).
// Adds a `payments` row (and paid_at) for paid orders that were settled before
// the payments table existed. Used by scripts/reconcile-payments.js.
async function backfillPayments() {
  const { rows } = await sql`
    SELECT o.*, c.slug AS store_slug, c.name AS store_name FROM orders o JOIN companies c ON c.id = o.company_id
    WHERE o.razorpay_payment_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.company_id = o.company_id AND p.razorpay_payment_id = o.razorpay_payment_id)
  `;
  const out = [];
  for (const o of rows) {
    // recordPayment talks to that order's own Razorpay account, so run it as that store.
    await runWith({ id: o.company_id, slug: o.store_slug, name: o.store_name }, async () => {
      await recordPayment(o, o.razorpay_payment_id, { signature: o.razorpay_signature, source: 'reconcile' }, o.status === 'refund_needed' ? 'refund_needed' : 'paid');
      if (!o.paid_at && o.status === 'paid') {
        const rec = await sql`SELECT details FROM payments WHERE company_id = ${o.company_id} AND razorpay_payment_id = ${o.razorpay_payment_id}`;
        const created = rec.rows[0] && rec.rows[0].details && rec.rows[0].details.created_at;
        if (created) await sql`UPDATE orders SET paid_at = to_timestamp(${created}) WHERE company_id = ${o.company_id} AND id = ${o.id}`;
      }
    });
    out.push(`${o.store_slug} #${o.id}`);
  }
  return out;
}

// Last resort for anything the routes didn't answer themselves. The API always speaks JSON:
// a malformed or oversized request body is the caller's mistake (400/413), anything else is ours (500),
// and neither ever shows a stack trace.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'That request could not be read. Please try again.' });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'That upload is too large.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

module.exports = app;
module.exports.backfillPayments = backfillPayments;
module.exports.reconcilePendingOrders = reconcilePendingOrders;
