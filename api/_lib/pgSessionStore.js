const session = require('express-session');
const { sql } = require('./db');

// Postgres-backed session store for the serverless deployment. Async (Postgres over the
// network) and without a setInterval sweep — serverless functions don't run
// continuously, so a background timer would never fire reliably. Instead,
// expired rows are deleted when they're read, and every hour (per server
// instance) a write also sweeps out all expired rows nobody came back for.
let lastPurge = 0;
async function purgeExpired() {
  if (Date.now() - lastPurge < 60 * 60 * 1000) return;
  lastPurge = Date.now();
  try {
    await sql`DELETE FROM sessions WHERE expires < now()`;
  } catch (err) {
    console.error('Could not purge expired sessions:', err.message);
  }
}

class PgSessionStore extends session.Store {
  async get(sid, cb) {
    try {
      const { rows } = await sql`SELECT data, expires FROM sessions WHERE sid = ${sid}`;
      const row = rows[0];
      if (!row) return cb(null, null);
      if (new Date(row.expires).getTime() < Date.now()) {
        await sql`DELETE FROM sessions WHERE sid = ${sid}`;
        return cb(null, null);
      }
      cb(null, JSON.parse(row.data));
    } catch (err) {
      cb(err);
    }
  }

  async set(sid, sessionData, cb) {
    try {
      const maxAge = (sessionData.cookie && sessionData.cookie.maxAge) || 24 * 60 * 60 * 1000;
      const expires = new Date(Date.now() + maxAge).toISOString();
      const data = JSON.stringify(sessionData);
      await purgeExpired();
      await sql`
        INSERT INTO sessions (sid, data, expires) VALUES (${sid}, ${data}, ${expires})
        ON CONFLICT (sid) DO UPDATE SET data = EXCLUDED.data, expires = EXCLUDED.expires
      `;
      cb && cb(null);
    } catch (err) {
      cb && cb(err);
    }
  }

  async destroy(sid, cb) {
    try {
      await sql`DELETE FROM sessions WHERE sid = ${sid}`;
      cb && cb(null);
    } catch (err) {
      cb && cb(err);
    }
  }

  async touch(sid, sessionData, cb) {
    try {
      const maxAge = (sessionData.cookie && sessionData.cookie.maxAge) || 24 * 60 * 60 * 1000;
      const expires = new Date(Date.now() + maxAge).toISOString();
      await sql`UPDATE sessions SET expires = ${expires} WHERE sid = ${sid}`;
      cb && cb(null);
    } catch (err) {
      cb && cb(err);
    }
  }
}

module.exports = PgSessionStore;
