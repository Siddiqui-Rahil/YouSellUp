// Gives an existing account access to the /admin portal (or takes it away).
//   set -a; . ./.env.local; set +a; node scripts/make-admin.js you@example.com
//   node scripts/make-admin.js you@example.com --remove
const { sql } = require('../api/_lib/db');

const email = (process.argv[2] || '').toLowerCase().trim();
const remove = process.argv.includes('--remove');
if (!email) {
  console.error('Usage: node scripts/make-admin.js <email> [--remove]');
  process.exit(1);
}

sql`UPDATE users SET is_admin = ${!remove} WHERE email = ${email} RETURNING id, email, is_admin`
  .then(({ rows }) => {
    if (!rows[0]) { console.error(`No account with the email ${email}. Sign up on the site first.`); process.exit(1); }
    console.log(`${rows[0].email}: admin ${rows[0].is_admin ? 'ON' : 'OFF'}`);
    process.exit(0);
  })
  .catch((err) => { console.error(err.message); process.exit(1); });
