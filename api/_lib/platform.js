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
const { validateSlug, slugFromName, storeUrl, forgetCompany, platformEnabled } = require('./tenant');
const themes = require('./themes');
const { SAMPLES, sampleRows, addSamples } = require('./samples');
const { sql } = require('./db');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const maxStores = () => Number(process.env.MAX_STORES_PER_OWNER) || 1; // one store per account (the tests raise it to make several)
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

module.exports = registerPlatform;
module.exports.starterContent = starterContent;

function registerPlatform(app, { ah, authLimiter, lightLimiter, requireCsrf, ensureCsrfToken }) {
  const onlyPlatform = (req, res, next) => (req.platformHost && platformEnabled() ? next() : res.status(404).json({ error: 'Not found.' }));
  app.use('/api/platform', onlyPlatform);

  const requireOwner = (req, res, next) => (req.session.ownerId ? next() : res.status(401).json({ error: 'Please log in.' }));
  const publicOwner = (o) => ({ id: o.id, name: o.name, email: o.email });

  async function storesOf(req, ownerId) {
    const { rows } = await query(
      `SELECT c.id, c.slug, c.name, c.status, c.created_at, c.is_primary, o.step, o.completed_at AS setup_done
         FROM companies c LEFT JOIN onboarding_state o ON o.company_id = c.id
        WHERE c.owner_id = $1 ORDER BY c.id`, [ownerId]);
    return rows.map((c) => ({
      id: c.id, slug: c.slug, name: c.name, status: c.status, url: storeUrl(req, c.slug), adminUrl: storeUrl(req, c.slug) + '/admin',
      // a store created before the wizard existed has no onboarding row: nothing left to set up
      setupInProgress: c.step != null && !c.setup_done, setupStep: c.step || null,
      isHome: !!c.is_primary, homeUrl: homeUrl(req)
    }));
  }

  // A store this owner owns, or null. Every wizard endpoint goes through this, so an owner
  // can never read or change someone else's store by guessing its id.
  async function ownedStore(req, rawId) {
    const id = parseInt(rawId, 10);
    if (Number.isNaN(id) || !req.session.ownerId) return null;
    return (await query('SELECT id, slug, name, status, owner_id, published_at, is_primary FROM companies WHERE id = $1 AND owner_id = $2', [id, req.session.ownerId])).rows[0] || null;
  }

  // The address visitors use for the site itself, as the owner reached the platform.
  const homeUrl = (req) => `${req.protocol}://${req.get('host')}/`;

  // Finishing setup makes the store the home page of the site, if nobody has it yet (never takes it from another store).
  async function claimHomePage(companyId) {
    try {
      const r = await query("UPDATE companies SET is_primary = true WHERE id = $1 AND status = 'active' AND NOT EXISTS (SELECT 1 FROM companies WHERE is_primary AND id <> $1) RETURNING id", [companyId]);
      if (r.rows[0]) { forgetCompany(); return true; }
      return false;
    } catch (err) {
      if (err.code === '23505') return false; // someone else got there first
      throw err;
    }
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
      res.clearCookie('ys.platform');
      res.json({ ok: true });
    });
  });

  app.get('/api/platform/me', ah(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.session.ownerId) return res.status(401).json({ owner: null });
    const owner = (await query('SELECT id, name, email FROM platform_owners WHERE id = $1', [req.session.ownerId])).rows[0];
    if (!owner) return res.status(401).json({ owner: null });
    res.json({ owner: publicOwner(owner), stores: await storesOf(req, owner.id), urlTemplate: storeUrl(req, '{slug}'), csrfToken: ensureCsrfToken(req) });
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
    if (count >= maxStores()) return res.status(400).json({ error: 'Each account can have one store. Open your existing store from My stores.' });

    let created = null;
    try {
      await transaction(async (tx) => {
        const company = (await tx`INSERT INTO companies (slug, name, owner_id) VALUES (${slug}, ${name}, ${owner.id}) RETURNING id`).rows[0];
        await tx`INSERT INTO users (company_id, name, email, password_hash, is_admin)
                 VALUES (${company.id}, ${owner.name}, ${owner.email}, ${owner.password_hash}, true)`;
        for (const [key, value] of Object.entries(starterContent(name, owner.email))) {
          await tx`INSERT INTO site_content (company_id, key, value) VALUES (${company.id}, ${key}, ${value})`;
        }
        // The wizard starts at step 2: creating the store was step 1.
        await tx`INSERT INTO onboarding_state (company_id, step) VALUES (${company.id}, 2)`;
        created = company.id;
      });
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'That store address is already taken.' });
      throw err;
    }
    res.json({ store: { id: created, slug, name, url: storeUrl(req, slug), adminUrl: storeUrl(req, slug) + '/admin' }, stores: await storesOf(req, owner.id) });
  }));

  // ---------- setup wizard (runs on the platform address, as the owner) ----------
  app.get('/api/platform/stores/:id/onboarding', requireOwner, ah(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const s = await ownedStore(req, req.params.id);
    if (!s) return res.status(404).json({ error: 'Store not found.' });
    const o = (await query('SELECT step, template, data, completed_at FROM onboarding_state WHERE company_id = $1', [s.id])).rows[0];
    const url = storeUrl(req, s.slug);
    const t = (await query("SELECT value FROM settings WHERE company_id = $1 AND key = 'theme_published'", [s.id])).rows[0];
    let theme = themes.DEFAULT_THEME;
    try { const c = t && themes.cleanTheme(JSON.parse(t.value)).value; if (c) theme = c.id; } catch (e) { /* fall back to the default */ }
    res.json({
      store: { id: s.id, slug: s.slug, name: s.name, url, adminUrl: url + '/admin' },
      step: o ? o.step : 5, template: o ? o.template : null, theme, data: o ? o.data : {}, completed: o ? !!o.completed_at : true,
      isHome: !!s.is_primary, homeUrl: homeUrl(req)
    });
  }));

  // Setup step 3: fill the new store with sample products (removable later in Admin → Products).
  app.post('/api/platform/stores/:id/sample-products', requireOwner, requireCsrf, ah(async (req, res) => {
    const s = await ownedStore(req, req.params.id);
    if (!s) return res.status(404).json({ error: 'Store not found.' });
    if ((await sampleRows(sql, s.id)).length) return res.json({ ok: true, added: 0, already: true });
    const added = await transaction((tx) => addSamples(tx, s.id));
    res.json({ ok: true, added });
  }));

  // The looks an owner can pick from while setting up a store (the same list as Admin → Themes).
  app.get('/api/platform/themes', requireOwner, (req, res) => { res.json({ themes: themes.publicThemes() }); });

  // Choose a store's look during setup. The store is not open to the public yet, so the theme takes effect
  // straight away; the owner can change or customize it later in Admin → Themes (and restore the old one there).
  app.put('/api/platform/stores/:id/theme', requireOwner, requireCsrf, ah(async (req, res) => {
    const s = await ownedStore(req, req.params.id);
    if (!s) return res.status(404).json({ error: 'Store not found.' });
    const t = themes.cleanTheme(req.body);
    if (t.error) return res.status(400).json({ error: t.error });
    const old = (await query("SELECT value FROM settings WHERE company_id = $1 AND key = 'theme_published'", [s.id])).rows[0];
    const put = (key, value) => query(`INSERT INTO settings (company_id, key, value) VALUES ($1, $2, $3)
      ON CONFLICT (company_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [s.id, key, value]);
    if (old) await put('theme_previous', old.value);
    await put('theme_published', JSON.stringify({ id: t.value.id, settings: t.value.settings }));
    await query("DELETE FROM settings WHERE company_id = $1 AND key = 'theme_draft'", [s.id]);
    await query('UPDATE onboarding_state SET template = $2, updated_at = now() WHERE company_id = $1', [s.id, t.value.id]);
    res.json({ ok: true, theme: t.value });
  }));

  // Save progress: { step?: 1-5, template?: string|null, data?: {small object}, complete?: true }
  app.put('/api/platform/stores/:id/onboarding', requireOwner, requireCsrf, ah(async (req, res) => {
    const s = await ownedStore(req, req.params.id);
    if (!s) return res.status(404).json({ error: 'Store not found.' });
    const b = req.body || {};
    const sets = [], vals = [s.id];
    const add = (col, val) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
    if (b.step !== undefined) {
      if (!Number.isInteger(b.step) || b.step < 1 || b.step > 5) return res.status(400).json({ error: 'Invalid step.' });
      add('step', b.step);
    }
    if (b.template !== undefined) {
      if (b.template !== null && !(typeof b.template === 'string' && /^[a-z0-9-]{1,40}$/.test(b.template))) return res.status(400).json({ error: 'Invalid template.' });
      add('template', b.template);
    }
    if (b.data !== undefined) {
      if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data) || JSON.stringify(b.data).length > 4000) return res.status(400).json({ error: 'Invalid setup data.' });
      // merged into what is already saved, so each step only sends its own bits
      vals.push(JSON.stringify(b.data)); sets.push(`data = data || $${vals.length}::jsonb`);
    }
    if (b.complete === true) { sets.push('completed_at = COALESCE(completed_at, now())'); add('step', 5); }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to save.' });
    const { rows } = await query(`UPDATE onboarding_state SET ${sets.join(', ')}, updated_at = now() WHERE company_id = $1 RETURNING step, template, data, completed_at`, vals);
    if (!rows[0]) return res.status(404).json({ error: 'This store has no setup in progress.' });
    const homePage = b.complete === true ? await claimHomePage(s.id) : !!s.is_primary;
    res.json({ step: rows[0].step, template: rows[0].template, data: rows[0].data, completed: !!rows[0].completed_at, homePage, homeUrl: homeUrl(req) });
  }));

  // Step 1 can be revisited: rename the store, or change its address while setup is still in progress
  // (once setup is done the address is public and stays put).
  app.put('/api/platform/stores/:id', requireOwner, requireCsrf, ah(async (req, res) => {
    const s = await ownedStore(req, req.params.id);
    if (!s) return res.status(404).json({ error: 'Store not found.' });
    const b = req.body || {};
    const sets = [], vals = [s.id];
    if (b.name !== undefined) {
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Please enter a store name (2–60 characters).' });
      vals.push(name); sets.push(`name = $${vals.length}`);
    }
    if (b.slug !== undefined && b.slug !== s.slug) {
      const slug = String(b.slug).toLowerCase().trim();
      const problem = validateSlug(slug);
      if (problem) return res.status(400).json({ error: problem });
      const setup = (await query('SELECT completed_at FROM onboarding_state WHERE company_id = $1', [s.id])).rows[0];
      if (!setup || setup.completed_at || s.published_at) return res.status(400).json({ error: 'The address can only be changed while the store is being set up.' });
      vals.push(slug); sets.push(`slug = $${vals.length}`);
    }
    if (!sets.length) return res.json({ ok: true, unchanged: true });
    try {
      await query(`UPDATE companies SET ${sets.join(', ')} WHERE id = $1`, vals);
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'That store address is already taken.' });
      throw err;
    }
    forgetCompany();
    const row = (await query('SELECT slug, name FROM companies WHERE id = $1', [s.id])).rows[0];
    res.json({ ok: true, store: { id: s.id, slug: row.slug, name: row.name, url: storeUrl(req, row.slug), adminUrl: storeUrl(req, row.slug) + '/admin' } });
  }));
};
