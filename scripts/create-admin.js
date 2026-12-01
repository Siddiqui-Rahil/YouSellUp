// Creates a dedicated admin account for one store's /admin with a long random password.
// The password is printed ONCE and never stored anywhere (only its bcrypt
// hash goes in the database) — save it in a password manager.
//   set -a; . ./.env.local; set +a; node scripts/create-admin.js <store-slug> admin@yourdomain.com
//   node scripts/create-admin.js <store-slug> admin@yourdomain.com --reset    (new password for an existing admin)
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { sql } = require('../api/_lib/db');

const slug = (process.argv[2] || '').toLowerCase().trim();
const email = (process.argv[3] || '').toLowerCase().trim();
const reset = process.argv.includes('--reset');
if (!slug || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Usage: node scripts/create-admin.js <store-slug> <login-id-in-email-form> [--reset]');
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
  const company = (await sql`SELECT id, name FROM companies WHERE slug = ${slug}`).rows[0];
  if (!company) { console.error(`No store "${slug}".`); process.exit(1); }
  const existing = (await sql`SELECT id FROM users WHERE company_id = ${company.id} AND email = ${email}`).rows[0];
  if (existing && !reset) {
    console.error(`${email} already exists. Use --reset to give it a new password.`);
    process.exit(1);
  }
  const password = strongPassword();
  const hash = await bcrypt.hash(password, 12);
  if (existing) {
    await sql`UPDATE users SET password_hash = ${hash}, is_admin = true WHERE id = ${existing.id} AND company_id = ${company.id}`;
    // Anyone logged in as this account must log in again.
    await sql`DELETE FROM sessions WHERE data LIKE ${'%"userId":' + existing.id + '%'}`;
  } else {
    await sql`INSERT INTO users (company_id, name, email, password_hash, is_admin) VALUES (${company.id}, ${company.name + ' Admin'}, ${email}, ${hash}, true)`;
  }
  console.log(`Store:     ${slug}`);
  console.log(`Admin ID:  ${email}`);
  console.log(`Password:  ${password}`);
  console.log('Shown once — save it now.');
  process.exit(0);
})().catch((err) => { console.error(err.message); process.exit(1); });
