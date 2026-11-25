// Creates a dedicated admin account for /admin with a long random password.
// The password is printed ONCE and never stored anywhere (only its bcrypt
// hash goes in the database) — save it in a password manager.
//   set -a; . ./.env.local; set +a; node scripts/create-admin.js admin@yourdomain.com
//   node scripts/create-admin.js admin@yourdomain.com --reset    (new password for an existing admin)
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { sql } = require('../api/_lib/db');

const email = (process.argv[2] || '').toLowerCase().trim();
const reset = process.argv.includes('--reset');
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Usage: node scripts/create-admin.js <login-id-in-email-form> [--reset]');
  process.exit(1);
}

// 28 characters from letters, digits and symbols, chosen without bias, with at
// least one of each kind. (The site accepts up to 72.)
function strongPassword(length = 28) {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*-_=+?'];
  const all = sets.join('');
  const pick = (chars) => {
    const limit = 256 - (256 % chars.length);
    for (;;) { const b = crypto.randomBytes(1)[0]; if (b < limit) return chars[b % chars.length]; }
  };
  const out = sets.map(pick);
  while (out.length < length) out.push(pick(all));
  for (let i = out.length - 1; i > 0; i--) { // shuffle
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join('');
}

(async () => {
  const existing = (await sql`SELECT id FROM users WHERE email = ${email}`).rows[0];
  if (existing && !reset) {
    console.error(`${email} already exists. Use --reset to give it a new password.`);
    process.exit(1);
  }
  const password = strongPassword();
  const hash = await bcrypt.hash(password, 12);
  if (existing) {
    await sql`UPDATE users SET password_hash = ${hash}, is_admin = true WHERE id = ${existing.id}`;
    // Anyone logged in as this account must log in again.
    await sql`DELETE FROM sessions WHERE data LIKE ${'%"userId":' + existing.id + '%'}`;
  } else {
    await sql`INSERT INTO users (name, email, password_hash, is_admin) VALUES ('Fresh Fusion Admin', ${email}, ${hash}, true)`;
  }
  console.log(`Admin ID:  ${email}`);
  console.log(`Password:  ${password}`);
  console.log('Shown once — save it now.');
  process.exit(0);
})().catch((err) => { console.error(err.message); process.exit(1); });
