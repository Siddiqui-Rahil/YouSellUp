// Postgres connection for the backend, pointed at Supabase. Supabase is plain
// Postgres, so we talk to it with `pg` over the connection string in
// SUPABASE_DB_URL (Supabase dashboard → Project Settings → Database →
// Connection string → "Transaction pooler" — the pooler is the right choice
// for serverless functions, which open many short-lived connections).
//
// `sql` is a tagged-template helper with the same shape the old
// @vercel/postgres one had (`await sql\`SELECT ... ${value}\`` → { rows }),
// so the queries in api/index.js didn't need to change. Values are always
// sent as bind parameters, never string-concatenated.
const { Pool, types } = require('pg');
const SUPABASE_CA = require('./supabase-ca');

// NUMERIC columns (rupee amounts like 200.00) come back as strings by default;
// read them as plain numbers.
types.setTypeParser(1700, (v) => parseFloat(v));

let pool;
function getPool() {
  if (!pool) {
    const e = process.env;
    let config;
    if (e.SUPABASE_DB_HOST) {
      // Separate parts: the password is used as-is, so special characters
      // (? * ! @ #) don't need URL-encoding like they do in a URL.
      config = {
        host: e.SUPABASE_DB_HOST,
        port: parseInt(e.SUPABASE_DB_PORT || '6543', 10),
        user: e.SUPABASE_DB_USER,
        password: e.SUPABASE_DB_PASSWORD,
        database: e.SUPABASE_DB_NAME || 'postgres'
      };
    } else if (e.SUPABASE_DB_URL) {
      config = { connectionString: e.SUPABASE_DB_URL };
    } else {
      throw new Error('Set SUPABASE_DB_URL, or SUPABASE_DB_HOST/USER/PASSWORD. See README → Supabase setup.');
    }
    // A Postgres on this machine (local development / tests) has no TLS.
    const local = /^(localhost|127\.0\.0\.1|::1)$/.test(config.host || '');
    pool = new Pool({
      ...config,
      // Verify the server's certificate against Supabase's CA (not just encrypt).
      ssl: local ? false : { ca: SUPABASE_CA, rejectUnauthorized: true },
      max: 1, // one connection per serverless instance; the pooler fans out
      // Give a connection back soon after a burst and fail fast when none is available, so idle serverless
      // instances don't sit on the pooler's limited slots, and a refused connection is an error, not a long wait.
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 8000
    });
    // A pooled connection that is idle can be dropped by the database or the pooler at any time (a restart, a
    // limit, a network blip). pg reports that as an 'error' event on the pool, and with no listener Node treats it
    // as unhandled and CRASHES the process. Log it instead: the pool discards that connection and opens a new one
    // for the next query.
    pool.on('error', (err) => console.error('Database connection dropped (the pool will reconnect):', err.message));
  }
  return pool;
}

function build(strings, values) {
  return { text: strings.reduce((acc, s, i) => acc + '$' + i + s), values };
}

// For queries built from a fixed SQL string plus bind parameters ($1, $2 …).
function query(text, values) {
  return getPool().query(text, values);
}

function sql(strings, ...values) {
  return getPool().query(build(strings, values));
}

// Runs fn(tx) inside BEGIN/COMMIT on a single connection; rolls back if fn
// throws. tx has the same tagged-template shape as `sql`.
async function transaction(fn) {
  const client = await getPool().connect();
  const tx = (strings, ...values) => client.query(build(strings, values));
  try {
    await client.query('BEGIN');
    const result = await fn(tx);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { sql, query, transaction };
