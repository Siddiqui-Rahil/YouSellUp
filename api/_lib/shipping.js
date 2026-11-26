// Delivery charge, in rupees, added once per order (not per item).
// Two groups, set by the state Delhivery reports for the delivery PIN code and
// editable in /admin → Delivery: Maharashtra + Gujarat, and every other state.
// Stored in the `settings` table; these are only the fallbacks if nothing is saved.
const { query } = require('./db');

const DEFAULT_CHARGE = 120;
const REDUCED_CHARGE = 80;
const REDUCED_STATE_CODES = ['MH', 'GJ'];
const MAX_CHARGE = 10000;

let cache = null; // { at, value } per serverless instance, kept short so admin edits show quickly
const TTL_MS = 5000;

async function getShippingCharges() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const { rows } = await query("SELECT key, value FROM settings WHERE key IN ('ship_reduced', 'ship_default')");
  const get = (k, d) => {
    const r = rows.find((x) => x.key === k);
    const n = r ? Number(r.value) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : d;
  };
  const value = { reduced: get('ship_reduced', REDUCED_CHARGE), standard: get('ship_default', DEFAULT_CHARGE) };
  cache = { at: Date.now(), value };
  return value;
}

async function saveShippingCharges({ reduced, standard }) {
  for (const [key, v] of [['ship_reduced', reduced], ['ship_default', standard]]) {
    await query(`INSERT INTO settings (key, value) VALUES ($1, $2)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, String(v)]);
  }
  cache = null;
}

// Charge for Delhivery's state code (e.g. 'GJ'). null/unknown → the standard charge.
async function shippingForStateCode(code) {
  const c = await getShippingCharges();
  return REDUCED_STATE_CODES.includes(code) ? c.reduced : c.standard;
}

module.exports = { shippingForStateCode, getShippingCharges, saveShippingCharges, MAX_CHARGE };
