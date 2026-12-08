// ---------- Shared structured-address form (India) ----------
// Renders the address fields, reads them back, and validates them with the
// same rules as api/_lib/address.js (the server re-checks everything).

// HTML for the fields; `prefix` keeps ids unique per form, `parts` prefills them.
function ffAddressFields(prefix, parts) {
  const a = parts || {};
  const v = (k) => ffEscapeHtml(a[k] || '');
  return `
    <div class="addr-fields">
      <label for="${prefix}Line1">Flat / room no. and building <span class="addr-hint">(e.g. Flat 302, Sunrise Apartments)</span></label>
      <input type="text" id="${prefix}Line1" maxlength="100" autocomplete="address-line1" value="${v('line1')}">
      <label for="${prefix}Line2">Lane and area <span class="addr-hint">(e.g. 4th Lane, Andheri West)</span></label>
      <input type="text" id="${prefix}Line2" maxlength="100" autocomplete="address-line2" value="${v('line2')}">
      <label for="${prefix}Landmark">Landmark <span class="addr-hint">(e.g. near Shivaji Temple, opposite the school)</span></label>
      <input type="text" id="${prefix}Landmark" maxlength="100" value="${v('landmark')}">
      <label for="${prefix}Pin">PIN code</label>
      <input type="text" id="${prefix}Pin" class="addr-pin" maxlength="6" inputmode="numeric" pattern="[1-9][0-9]{5}" autocomplete="postal-code" value="${v('pincode')}">
      <p class="pin-status" aria-live="polite"></p>
    </div>`;
}

function ffReadAddress(prefix) {
  const val = (id) => document.getElementById(prefix + id).value.replace(/\s+/g, ' ').trim();
  return { line1: val('Line1'), line2: val('Line2'), landmark: val('Landmark'), pincode: val('Pin') };
}

function ffAddressIsEmpty(a) {
  return !a.line1 && !a.line2 && !a.landmark && !a.pincode;
}

// Returns an error message, or '' when the address is valid.
function ffValidateAddress(a) {
  if (a.line1.length < 3) return 'Please enter your flat / room number and building.';
  if (a.line2.length < 3) return 'Please enter your lane and area.';
  if (a.landmark.length < 3) return 'Please enter a landmark, for example near a temple, school or shop.';
  if (!/^[1-9][0-9]{5}$/.test(a.pincode)) return 'PIN code must be 6 digits and cannot start with 0.';
  return '';
}

// Live delivery check: as soon as a PIN field holds 6 digits, ask the server
// (which asks Delhivery) whether we deliver there. Delegated, so it works for
// every address form on every page without extra wiring.
//
// Each change of state is announced as a bubbling "ff:pincheck" event on the
// PIN input, with detail { state, pin } where state is one of:
//   idle (no valid PIN yet) | checking | ok (we deliver) | no (we don't) | error (couldn't check)
// and shipping: the delivery charge in rupees for that PIN (only when state is "ok").
// Checkout uses this to show the Pay button only when state is "ok".
const FF_PIN_RE = /^[1-9][0-9]{5}$/;
const ffPinTimers = new WeakMap();

function ffCheckPin(input, { delay = 0 } = {}) {
  const status = input.closest('.addr-fields').querySelector('.pin-status');
  const pin = input.value.trim();
  const announce = (state, shipping = null) => input.dispatchEvent(new CustomEvent('ff:pincheck', { bubbles: true, detail: { state, pin, shipping } }));

  clearTimeout(ffPinTimers.get(input));
  status.className = 'pin-status';
  status.textContent = '';
  if (!FF_PIN_RE.test(pin)) { announce('idle'); return; }

  status.textContent = 'Checking delivery\u2026';
  announce('checking'); // right away, so nothing is offered while the answer is pending
  ffPinTimers.set(input, setTimeout(async () => {
    const stale = () => input.value.trim() !== pin; // the PIN changed while we waited
    try {
      const res = await fetch('/api/serviceability/' + pin);
      const data = await res.json();
      if (stale()) return;
      if (!res.ok) { status.textContent = ''; announce('error'); return; }
      status.className = 'pin-status ' + (data.serviceable ? 'ok' : 'no');
      status.textContent = data.serviceable
        ? 'Serviceable' + (data.district ? ' \u2014 ' + data.district + (data.state ? ', ' + data.state : '') : '') + '.'
        : "Sorry, we can't deliver to this PIN code yet.";
      announce(data.serviceable ? 'ok' : 'no', data.serviceable ? data.shipping : null);
    } catch (err) {
      if (stale()) return;
      status.textContent = '';
      announce('error');
    }
  }, delay));
}

['input', 'change'].forEach((evt) => document.addEventListener(evt, (e) => {
  if (e.target.classList && e.target.classList.contains('addr-pin')) ffCheckPin(e.target, { delay: 300 });
}));
