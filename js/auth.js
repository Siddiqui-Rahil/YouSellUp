// ---------- Shared auth helpers (used on every page) ----------

// Escapes untrusted text before it's ever dropped into innerHTML, so a
// name/address containing markup can't execute as script (stored XSS).
function ffEscapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

// CSRF token handed back by /api/me, /api/login, /api/signup — attach it
// as an X-CSRF-Token header on every state-changing (POST/PUT) fetch.
window.ffCsrfToken = null;

async function ffFetchMe() {
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.csrfToken) window.ffCsrfToken = data.csrfToken;
    return data.user || null;
  } catch (err) {
    // Backend not running (e.g. static file:// preview) — fail quietly.
    return null;
  }
}

// Guests aren't logged in, so nothing has handed them a CSRF token yet.
// Call this before any POST/PUT; it fetches one (and starts a session) once.
async function ffEnsureCsrf() {
  if (window.ffCsrfToken) return window.ffCsrfToken;
  try {
    const res = await fetch('/api/csrf', { credentials: 'same-origin' });
    const data = await res.json();
    window.ffCsrfToken = data.csrfToken || null;
  } catch (err) {
    window.ffCsrfToken = null;
  }
  return window.ffCsrfToken;
}

// If a payment went through but the page was closed before the site could
// confirm it, the server can find out from Razorpay. Returns the paid order
// (the caller should then show its confirmation page) or null.
async function ffRecoverPayment() {
  try {
    const res = await fetch('/api/recover-payment', { method: 'POST', credentials: 'same-origin' });
    if (!res.ok) return null;
    const data = await res.json();
    return data.order || null;
  } catch (err) {
    return null;
  }
}

// Update the "Login" nav link to show the account name once we know
// whether the visitor is signed in. Also primes window.ffCsrfToken on
// every page load. Safe to call on any page.
(async function updateAccountNavLink() {
  const user = await ffFetchMe();
  const link = document.getElementById('navAccountLink');
  if (user && link) {
    link.textContent = user.name.split(' ')[0];
  }
})();

// ---------- Cart ----------
async function ffFetchCart() {
  try {
    const res = await fetch('/api/cart', { credentials: 'same-origin' });
    if (!res.ok) return { items: [], total: 0 };
    return await res.json();
  } catch (err) {
    return { items: [], total: 0 };
  }
}

function ffUpdateCartBadge(cart) {
  const link = document.getElementById('navCartLink');
  if (!link) return;
  const items = (cart && Array.isArray(cart.items)) ? cart.items : [];
  const count = items.reduce((sum, item) => sum + item.qty, 0);
  link.textContent = count > 0 ? `Cart (${count})` : 'Cart';
}

(async function initCartBadge() {
  if (!document.getElementById('navCartLink')) return;
  ffUpdateCartBadge(await ffFetchCart());
})();
