// Delivery serviceability by PIN code, via Delhivery's pin-codes API.
// Token: the store's own (admin → Settings), else the platform's DELHIVERY_TOKEN env. If neither, checks are skipped.
const { request } = require('./http');
const { getConfig } = require('./tenant');

const TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // pin -> { at, result } (per serverless instance)

// → { serviceable, prepaid, cod, district, stateCode }, or null when the
// check couldn't be done (no token, timeout, Delhivery error). Callers decide
// what to do on null; this never throws.
async function hasToken() {
  return !!((await getConfig()).delhivery_token || process.env.DELHIVERY_TOKEN);
}

async function checkPincode(pin) {
  const token = (await getConfig()).delhivery_token || process.env.DELHIVERY_TOKEN;
  if (!token) return null;

  const hit = cache.get(pin); // the answer is about the PIN code, the same for every store
  if (hit && Date.now() - hit.at < TTL_MS) return hit.result;

  try {
    // Token goes in a header, not the URL, so it never ends up in access logs.
    const res = await request(
      `https://track.delhivery.com/c/api/pin-codes/json/?filter_codes=${encodeURIComponent(pin)}`,
      { headers: { Accept: 'application/json', Authorization: `Token ${token}` }, timeoutMs: 6000 }
    );
    if (!res.ok) {
      console.error('Delhivery pin-code check failed:', res.status);
      return null;
    }
    const data = JSON.parse(res.text);
    const entry = (data.delivery_codes || [])[0];
    const pc = entry && entry.postal_code;

    // No entry = Delhivery doesn't serve this PIN. "Embargo" in remarks =
    // temporarily suspended.
    const result = pc
      ? {
          // Prepaid only: we don't offer cash on delivery, so a PIN that
          // only supports COD counts as not serviceable.
          serviceable: pc.pre_paid === 'Y' && !/embargo/i.test(pc.remarks || ''),
          prepaid: pc.pre_paid === 'Y',
          cod: pc.cod === 'Y',
          district: pc.district || null,
          stateCode: pc.state_code || null
        }
      : { serviceable: false, prepaid: false, cod: false, district: null, stateCode: null };

    if (cache.size > 500) cache.clear();
    cache.set(pin, { at: Date.now(), result });
    return result;
  } catch (err) {
    console.error('Delhivery pin-code check error:', err.message);
    return null;
  }
}

// Does this token work? Asks Delhivery about one well-known PIN code, bypassing the cache (which is about PIN codes,
// not tokens, and would hide a bad token). → { ok } or { ok: false, reason }.
async function verifyToken(token) {
  try {
    const res = await request('https://track.delhivery.com/c/api/pin-codes/json/?filter_codes=400001',
      { headers: { Accept: 'application/json', Authorization: `Token ${token}` }, timeoutMs: 8000 });
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'rejected' };
    if (!res.ok) return { ok: false, reason: 'unavailable' };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: 'unavailable' };
  }
}

module.exports = { checkPincode, hasToken, verifyToken };
