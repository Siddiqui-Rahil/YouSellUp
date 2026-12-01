// Gives an existing account on one store access to its /admin portal (or takes it away).
//   set -a; . ./.env.local; set +a; node scripts/make-admin.js <store-slug> you@example.com
//   node scripts/make-admin.js <store-slug> you@example.com --remove
const { sql } = require('../api/_lib/db');

const slug = (process.argv[2] || '').toLowerCase().trim();
const email = (process.argv[3] || '').toLowerCase().trim();
const remove = process.argv.includes('--remove');
if (!slug || !email) {
  console.error('Usage: node scripts/make-admin.js <store-slug> <email> [--remove]');
  process.exit(1);
}

sql`UPDATE users SET is_admin = ${!remove}
    WHERE email = ${email} AND company_id = (SELECT id FROM companies WHERE slug = ${slug})
    RETURNING id, email, is_admin`
  .then(({ rows }) => {
    if (!rows[0]) { console.error(`No account with the email ${email} in store "${slug}". Sign up on that store first.`); process.exit(1); }
    console.log(`${rows[0].email}: admin ${rows[0].is_admin ? 'ON' : 'OFF'}`);
    process.exit(0);
  })
  .catch((err) => { console.error(err.message); process.exit(1); });
