// Multi-tenancy core. Every store ("company") shares one database; every table
// carries a company_id and every query filters on it. This module:
//
//   * works out which store a request is for (by hostname),
//   * remembers it for the rest of the request (AsyncLocalStorage), so deep
//     helpers can call companyId() without it being passed everywhere,
//   * keeps each store's own third-party credentials (Razorpay, Delhivery,
//     SMTP), with secrets encrypted at rest.
//
// Hostnames:
//   PLATFORM_DOMAIN            → the platform itself (landing page, owner sign-up)
//   www.PLATFORM_DOMAIN        → same
//   <slug>.PLATFORM_DOMAIN     → a store, by its slug
//   anything else              → a store whose custom_domain matches
//   DEFAULT_STORE_SLUG (env)   → fallback store for any other host (local dev)
// If PLATFORM_DOMAIN is unset, every host that isn't matched above is the platform.
//
// Path mode (no wildcard DNS needed — e.g. on *.vercel.app, or whenever
// PLATFORM_DOMAIN is unset, or STORE_URL_MODE=path): a store is entered at
// /s/<slug>, which remembers it in a cookie and sends the visitor on to the store.
// Meant for trying things out and small setups; wildcard subdomains or a
// custom domain per store is the proper production setup.
const { AsyncLocalStorage } = require('async_hooks');
const crypto = require('crypto');
const { query } = require('./db');

const als = new AsyncLocalStorage();

function runWith(company, fn) { return als.run({ company }, fn); }
function currentCompany() { const s = als.getStore(); return s ? s.company : null; }
// The id every query must be scoped by. Throws rather than ever running unscoped.
function companyId() {
  const c = currentCompany();
  if (!c) throw new Error('No store selected for this request.');
  return c.id;
}

// ---------- store slugs ----------
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
const RESERVED = new Set(['www', 'api', 'app', 'admin', 'platform', 'mail', 'smtp', 'ftp', 'static', 'assets',
  'cdn', 'media', 'exit', 'dashboard', 'login', 'signup', 'support', 'help', 'status', 'billing', 'blog', 'docs', 'test', 'demo-platform']);
function validateSlug(slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    return 'The store address must be 3–40 characters: lowercase letters, numbers and hyphens, starting and ending with a letter or number.';
  }
  if (slug.includes('--') || RESERVED.has(slug)) return 'That store address is not available.';
  return null;
}
function slugFromName(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
}

// ---------- hostname → store ----------
const platformDomain = () => (process.env.PLATFORM_DOMAIN || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
const cleanHost = (req) => String(req.hostname || '').toLowerCase().replace(/\.$/, '');
const pathMode = () => process.env.STORE_URL_MODE === 'path'
  || (process.env.STORE_URL_MODE !== 'subdomain' && (!platformDomain() || platformDomain().endsWith('.vercel.app')));

function readCookie(req, name) {
  const m = String(req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}
const STORE_COOKIE = 'ys_store';

const companyCache = new Map(); // key -> { at, company }
const TTL_MS = 15000;
const COLUMNS = 'id, slug, name, custom_domain, status, owner_id';

async function lookup(kind, value) {
  const key = kind + ':' + value;
  const hit = companyCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.company;
  const col = kind === 'slug' ? 'slug' : 'custom_domain';
  const { rows } = await query(`SELECT ${COLUMNS} FROM companies WHERE ${col} = $1`, [value]);
  const company = rows[0] || null;
  if (companyCache.size > 500) companyCache.clear();
  companyCache.set(key, { at: Date.now(), company });
  return company;
}
function forgetCompany() { companyCache.clear(); }

// Path mode: the store remembered by the /s/<slug> cookie, if there is one.
async function cookieStore(req) {
  const slug = readCookie(req, STORE_COOKIE).toLowerCase();
  return slug && !validateSlug(slug) ? lookup('slug', slug) : null;
}

// The store that owns the home page of this site, if one does (companies.is_primary; at most one).
async function primaryStore() {
  const hit = companyCache.get('primary');
  if (hit && Date.now() - hit.at < TTL_MS) return hit.company;
  try {
    const company = (await query(`SELECT ${COLUMNS} FROM companies WHERE is_primary AND status = 'active' LIMIT 1`)).rows[0] || null;
    companyCache.set('primary', { at: Date.now(), company });
    return company;
  } catch (e) {
    // The column is added by init-db; until it has run there simply is no home-page store.
    if (e.code === '42703') { companyCache.set('primary', { at: Date.now(), company: null }); return null; }
    // Any other failure (the database is busy, a connection limit, a timeout) must NEVER be read as "no home-page store":
    // that would flip the whole site to the platform page. Keep serving the last answer we had and look again in a few seconds.
    if (hit) { companyCache.set('primary', { at: Date.now() - TTL_MS + 3000, company: hit.company }); return hit.company; }
    throw e; // first look-up on a cold instance: say so (the caller answers with an error) rather than guess
  }
}

// → { platform: true } | { company } | { company: null } (unknown store)
async function resolveHost(req) {
  const host = cleanHost(req);
  const root = platformDomain();
  if (pathMode() && (!root || host === root || host === 'www.' + root || host.endsWith('.vercel.app'))) {
    if (req.path.startsWith('/api/platform/')) return { platform: true };
    const company = await cookieStore(req);
    if (company) return { company, preview: true };
    // No store chosen in this browser: the home page of the site belongs to the primary store, if there is one.
    // (preview: true keeps /platform.html and /setup.html reachable, since they are not store pages.)
    const home = await primaryStore();
    if (home) return { company: home, preview: true, primary: true };
    // A single-store deployment (or local preview): DEFAULT_STORE_SLUG is shown when no store was chosen.
    const fallback = (process.env.DEFAULT_STORE_SLUG || '').toLowerCase();
    const def = fallback ? await lookup('slug', fallback) : null;
    return def ? { company: def } : { platform: true };
  }
  if (root) {
    if (host === root || host === 'www.' + root) {
      if (!req.path.startsWith('/api/platform/')) {
        const home = await primaryStore();
        if (home) return { company: home, preview: true, primary: true };
      }
      return { platform: true };
    }
    if (host.endsWith('.' + root)) {
      const sub = host.slice(0, -(root.length + 1));
      return { company: sub.includes('.') ? null : await lookup('slug', sub) };
    }
    const custom = await lookup('domain', host);
    if (custom) return { company: custom };
  }
  const fallback = (process.env.DEFAULT_STORE_SLUG || '').toLowerCase();
  if (fallback) return { company: await lookup('slug', fallback) };
  return root ? { company: null } : { platform: true };
}

// The public address of a store, built from how the visitor reached the platform
// (so the port and http/https carry over, e.g. http://my-shop.localhost:3000).
function storeUrl(req, slug) {
  if (pathMode()) return `${req.protocol}://${req.get('host')}/s/${slug}`;
  const host = String(req.get('host') || platformDomain()).replace(/^www\./i, '');
  return `${req.protocol}://${slug}.${host}`;
}

// Where the platform page lives, as seen from a store: the same host in path mode, otherwise the platform
// domain (keeping the port, so it also works on localhost).
// The owner sign-up / login platform is OFF unless PLATFORM_ENABLED=1 (then /platform.html and /api/platform exist).
const platformEnabled = () => process.env.PLATFORM_ENABLED === '1';

function platformUrl(req) {
  if (!platformEnabled()) return '';
  if (pathMode() || !platformDomain()) return `${req.protocol}://${req.get('host')}/platform.html`;
  const port = (String(req.get('host') || '').match(/:\d+$/) || [''])[0];
  return `${req.protocol}://${platformDomain()}${port}/platform.html`;
}

// ---------- per-store credentials ----------
// Stored in the `settings` table under cfg_* keys. Secrets are AES-256-GCM
// encrypted with a key derived from SECRETS_KEY (or SESSION_SECRET).
const CONFIG_FIELDS = {
  razorpay_key_id:         { secret: false, max: 100 },
  razorpay_key_secret:     { secret: true,  max: 200 },
  razorpay_webhook_secret: { secret: true,  max: 200 },
  delhivery_token:         { secret: true,  max: 200 },
  smtp_host:               { secret: false, max: 120 },
  smtp_port:               { secret: false, max: 6 },
  smtp_user:               { secret: false, max: 200 },
  smtp_pass:               { secret: true,  max: 200 },
  email_from:              { secret: false, max: 200 }
};

function encKey() {
  const base = process.env.SECRETS_KEY || process.env.SESSION_SECRET || 'ys-dev-secret-change-me';
  return crypto.createHash('sha256').update('ys-config:' + base).digest();
}
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'enc:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
function decrypt(stored) {
  if (typeof stored !== 'string' || !stored.startsWith('enc:')) return stored;
  try {
    const raw = Buffer.from(stored.slice(4), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', encKey(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; } // key changed: treat as not set
}

const configCache = new Map(); // company id -> { at, value }
async function getConfig(id = companyId()) {
  const hit = configCache.get(id);
  if (hit && Date.now() - hit.at < 5000) return hit.value;
  const { rows } = await query("SELECT key, value FROM settings WHERE company_id = $1 AND key LIKE 'cfg\\_%'", [id]);
  const value = {};
  for (const r of rows) {
    const k = r.key.slice(4);
    if (CONFIG_FIELDS[k]) value[k] = decrypt(r.value);
  }
  configCache.set(id, { at: Date.now(), value });
  return value;
}
// values: { field: string }. An empty string clears the field; omitted fields are untouched.
async function saveConfig(values, id = companyId()) {
  for (const [k, v] of Object.entries(values)) {
    if (!CONFIG_FIELDS[k]) continue;
    const key = 'cfg_' + k;
    if (v === '') {
      await query('DELETE FROM settings WHERE company_id = $1 AND key = $2', [id, key]);
    } else {
      await query(`INSERT INTO settings (company_id, key, value) VALUES ($1, $2, $3)
        ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [id, key, CONFIG_FIELDS[k].secret ? encrypt(v) : v]);
    }
  }
  configCache.delete(id);
}

module.exports = {
  runWith, currentCompany, companyId, validateSlug, slugFromName, resolveHost, forgetCompany,
  storeUrl, platformUrl, platformEnabled, primaryStore, platformDomain, getConfig, saveConfig, CONFIG_FIELDS, pathMode, STORE_COOKIE,
  findCompanyBySlug: (slug) => lookup('slug', slug)
};
