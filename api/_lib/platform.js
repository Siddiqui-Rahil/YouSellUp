// Platform-level API: the people who own stores. Served only on the platform
// host (PLATFORM_DOMAIN), never on a store's own address.
//
//   sign up / log in as a store owner → create stores → open a store's /admin
//
// Creating a store makes a `companies` row plus an admin login for that store
// (same email and password as the owner), so the owner can log in at
// https://<store>.<platform>/login and open /admin. Every row the store later
// creates carries that company's id.
const bcrypt = require('bcryptjs');
const { query, transaction } = require('./db');
const { validateSlug, slugFromName, storeUrl } = require('./tenant');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_STORES_PER_OWNER = 5;
const DUMMY_HASH = bcrypt.hashSync('ys-dummy-password', 10);

// What a brand-new store shows on its homepage until the owner edits it
// (admin → Site content). Images keep the built-in artwork.
function starterContent(name, email) {
  return {
    hero_title: `Welcome to ${name}`,
    hero_subtitle: 'Discover our latest products.',
    hero_button: 'Shop now',
    story_title: 'About us',
    story_text: `Tell your customers what ${name} is about: who you are, what you sell and why they will love it. You can change this text any time from Admin → Site content.`,
    story_button: 'Shop the collection',
    shop_title: 'Our products',
    shop_subtitle: 'Browse everything we have in stock.',
    contact_title: 'Get in touch',
    contact_text: 'Questions about an order or a product? Write to us and we will get back to you.',
    contact_email: email,
    footer_text: `© ${new Date().getFullYear()} ${name}. All rights reserved.`
  };
}

module.exports = function registerPlatform(app, { ah, authLimiter, lightLimiter, requireCsrf, ensureCsrfToken }) {
  const onlyPlatform = (req, res, next) => (req.platformHost ? next() : res.status(404).json({ error: 'Not found.' }));
  app.use('/api/platform', onlyPlatform);

  const requireOwner = (req, res, next) => (req.session.ownerId ? next() : res.status(401).json({ error: 'Please log in.' }));
  const publicOwner = (o) => ({ id: o.id, name: o.name, email: o.email });

  async function storesOf(req, ownerId) {
    const { rows } = await query('SELECT id, slug, name, status, created_at FROM companies WHERE owner_id = $1 ORDER BY id', [ownerId]);
    return rows.map((c) => ({ id: c.id, slug: c.slug, name: c.name, status: c.status, url: storeUrl(req, c.slug), adminUrl: storeUrl(req, c.slug) + '/admin' }));
  }

  async function startOwnerSession(req, ownerId) {
    await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.ownerId = ownerId;
  }

  app.get('/api/platform/csrf', lightLimiter, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ csrfToken: ensureCsrfToken(req) });
  });

  app.post('/api/platform/signup', authLimiter, ah(async (req, res) => {
    const { name, email, password, confirmPassword } = req.body || {};
    if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string' || !name.trim() || !email.trim() || !password) {
      return res.status(400).json({ error: 'Name, email and password are required.' });
    }
    if (password !== confirmPassword) return res.status(400).json({ error: 'Passwords do not match.' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    if (Buffer.byteLength(password) > 72) return res.status(400).json({ error: 'Password is too long (max 72 characters).' });
    const clean = email.toLowerCase().trim();
    if (!EMAIL_RE.test(clean) || clean.length > 254) return res.status(400).json({ error: 'Please enter a valid email address.' });
    if (name.trim().length > 100) return res.status(400).json({ error: 'Name is too long.' });

    const hash = await bcrypt.hash(password, 10);
    let owner;
    try {
      owner = (await query('INSERT INTO platform_owners (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id, name, email', [name.trim(), clean, hash])).rows[0];
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'An account with this email already exists. Try logging in.' });
      throw err;
    }
    await startOwnerSession(req, owner.id);
    res.json({ owner: publicOwner(owner), stores: [], csrfToken: ensureCsrfToken(req) });
  }));

  app.post('/api/platform/login', authLimiter, ah(async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }
    const owner = (await query('SELECT * FROM platform_owners WHERE email = $1', [email.toLowerCase().trim().slice(0, 254)])).rows[0];
    const ok = await bcrypt.compare(password, owner ? owner.password_hash : DUMMY_HASH);
    if (!owner || !ok) return res.status(401).json({ error: 'Invalid email or password.' });
    await startOwnerSession(req, owner.id);
    res.json({ owner: publicOwner(owner), stores: await storesOf(req, owner.id), csrfToken: ensureCsrfToken(req) });
  }));

  app.post('/api/platform/logout', (req, res) => {
    req.session.destroy(() => {
      res.clearCookie('ys.sid');
      res.json({ ok: true });
    });
  });

  app.get('/api/platform/me', ah(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.session.ownerId) return res.status(401).json({ owner: null });
    const owner = (await query('SELECT id, name, email FROM platform_owners WHERE id = $1', [req.session.ownerId])).rows[0];
    if (!owner) return res.status(401).json({ owner: null });
    res.json({ owner: publicOwner(owner), stores: await storesOf(req, owner.id), csrfToken: ensureCsrfToken(req) });
  }));

  // Is this store address free? (Used while typing the address.)
  app.get('/api/platform/slug-check', lightLimiter, ah(async (req, res) => {
    const slug = String(req.query.slug || '').toLowerCase();
    const problem = validateSlug(slug);
    if (problem) return res.json({ available: false, reason: problem });
    const taken = (await query('SELECT 1 FROM companies WHERE slug = $1', [slug])).rows[0];
    res.json({ available: !taken, reason: taken ? 'That store address is already taken.' : null });
  }));

  app.post('/api/platform/stores', authLimiter, requireOwner, requireCsrf, ah(async (req, res) => {
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Please enter a store name (2–60 characters).' });
    const slug = String(body.slug || slugFromName(name)).toLowerCase().trim();
    const problem = validateSlug(slug);
    if (problem) return res.status(400).json({ error: problem });

    const owner = (await query('SELECT * FROM platform_owners WHERE id = $1', [req.session.ownerId])).rows[0];
    if (!owner) return res.status(401).json({ error: 'Please log in.' });
    const count = (await query('SELECT count(*)::int AS n FROM companies WHERE owner_id = $1', [owner.id])).rows[0].n;
    if (count >= MAX_STORES_PER_OWNER) return res.status(400).json({ error: `You can create up to ${MAX_STORES_PER_OWNER} stores.` });

    try {
      await transaction(async (tx) => {
        const company = (await tx`INSERT INTO companies (slug, name, owner_id) VALUES (${slug}, ${name}, ${owner.id}) RETURNING id`).rows[0];
        await tx`INSERT INTO users (company_id, name, email, password_hash, is_admin)
                 VALUES (${company.id}, ${owner.name}, ${owner.email}, ${owner.password_hash}, true)`;
        for (const [key, value] of Object.entries(starterContent(name, owner.email))) {
          await tx`INSERT INTO site_content (company_id, key, value) VALUES (${company.id}, ${key}, ${value})`;
        }
      });
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'That store address is already taken.' });
      throw err;
    }
    res.json({ store: { slug, name, url: storeUrl(req, slug), adminUrl: storeUrl(req, slug) + '/admin' }, stores: await storesOf(req, owner.id) });
  }));
};
