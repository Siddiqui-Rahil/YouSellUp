// Chooses which store is the home page of the site (what visitors see at the root address), or none.
// An operator tool: owners can release or claim it for their own store in Admin -> Settings, and the first
// store to finish the setup wizard gets it automatically; use this to hand it to a different store.
//   set -a; . ./.env.local; set +a; node scripts/set-home-page.js <store-slug>
//   node scripts/set-home-page.js none          (the platform is the home page again)
const { query, transaction } = require('../api/_lib/db');

const arg = (process.argv[2] || '').toLowerCase().trim();
if (!arg) {
  console.error('Usage: node scripts/set-home-page.js <store-slug | none>');
  process.exit(1);
}

(async () => {
  const before = (await query('SELECT slug FROM companies WHERE is_primary')).rows[0];
  await transaction(async (tx) => {
    await tx`UPDATE companies SET is_primary = false WHERE is_primary`;
    if (arg !== 'none') {
      const r = await tx`UPDATE companies SET is_primary = true WHERE slug = ${arg} AND status = 'active' RETURNING slug`;
      if (!r.rows[0]) throw new Error(`No active store "${arg}". Nothing was changed.`);
    }
  });
  console.log(`Home page: ${before ? before.slug : '(the platform)'} -> ${arg === 'none' ? '(the platform)' : arg}`);
  console.log('Visitors see the change within about 15 seconds.');
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
