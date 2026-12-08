// Structured delivery-address validation (India). The users.address column
// is TEXT, so a validated address is stored as a JSON string; orders keep a
// plain formatted snapshot. Older free-text addresses (saved before this
// existed) still display fine — formatAddress() passes them through as-is.
const STATES = [
  'Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar',
  'Chandigarh', 'Chhattisgarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa',
  'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka',
  'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
  'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim',
  'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'
];

// Delhivery's state codes → state names. The state isn't typed by the
// customer any more; it's filled in from the PIN code's state. A code not in
// this list just leaves the state blank (the PIN code still identifies the place).
const STATE_BY_CODE = {
  AN: 'Andaman and Nicobar Islands', AP: 'Andhra Pradesh', AR: 'Arunachal Pradesh', AS: 'Assam',
  BR: 'Bihar', CH: 'Chandigarh', CG: 'Chhattisgarh', CT: 'Chhattisgarh',
  DN: 'Dadra and Nagar Haveli and Daman and Diu', DD: 'Dadra and Nagar Haveli and Daman and Diu',
  DH: 'Dadra and Nagar Haveli and Daman and Diu', DL: 'Delhi', GA: 'Goa', GJ: 'Gujarat',
  HR: 'Haryana', HP: 'Himachal Pradesh', JK: 'Jammu and Kashmir', JH: 'Jharkhand', KA: 'Karnataka',
  KL: 'Kerala', LA: 'Ladakh', LD: 'Lakshadweep', MP: 'Madhya Pradesh', MH: 'Maharashtra',
  MN: 'Manipur', ML: 'Meghalaya', MZ: 'Mizoram', NL: 'Nagaland', OR: 'Odisha', OD: 'Odisha',
  PY: 'Puducherry', PB: 'Punjab', RJ: 'Rajasthan', SK: 'Sikkim', TN: 'Tamil Nadu',
  TG: 'Telangana', TS: 'Telangana', TR: 'Tripura', UP: 'Uttar Pradesh', UK: 'Uttarakhand',
  UT: 'Uttarakhand', WB: 'West Bengal'
};

const CITY_RE = /^[\p{L}][\p{L} .'()-]*$/u;
const PIN_RE = /^[1-9][0-9]{5}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const clean = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

// True when the caller sent nothing useful (so the address is just "not provided").
function isEmptyAddress(input) {
  if (input == null || input === '') return true;
  if (typeof input !== 'object') return false;
  return ['line1', 'line2', 'landmark', 'city', 'state', 'pincode'].every((k) => !clean(input[k]));
}

// → { value: {line1,line2,landmark,city,state,pincode} } or { error: 'message' }
function parseAddress(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Please enter your address using the address fields.' };
  }
  for (const k of ['line1', 'line2', 'landmark', 'city', 'state', 'pincode']) {
    if (input[k] != null && typeof input[k] !== 'string') return { error: 'Invalid address.' };
    if (CONTROL_RE.test(input[k] || '')) return { error: 'Address contains invalid characters.' };
  }
  const a = {
    line1: clean(input.line1),
    line2: clean(input.line2),
    landmark: clean(input.landmark),
    city: clean(input.city),
    state: clean(input.state),
    pincode: clean(input.pincode)
  };

  if (a.line1.length < 3 || a.line1.length > 100) {
    return { error: 'Flat / room number and building must be 3–100 characters.' };
  }
  if (a.line2.length < 3 || a.line2.length > 100) {
    return { error: 'Lane and area must be 3–100 characters.' };
  }
  if (a.landmark.length < 3 || a.landmark.length > 100) return { error: 'Please enter a landmark (3–100 characters), for example "near the temple".' };
  // The city is optional: it is filled in from the PIN code when left out (see fillState in api/index.js).
  if (a.city && (a.city.length < 2 || a.city.length > 60 || !CITY_RE.test(a.city))) {
    return { error: 'Please enter a valid city.' };
  }
  // State is optional: it's filled in from the PIN code (see STATE_BY_CODE).
  if (a.state && !STATES.includes(a.state)) return { error: 'Invalid state.' };
  if (!PIN_RE.test(a.pincode)) return { error: 'PIN code must be 6 digits and cannot start with 0.' };
  return { value: a };
}

// Stored form of a validated address.
function serializeAddress(parts) {
  return JSON.stringify(parts);
}

// Structured parts from a stored value, or null for legacy free text / empty.
function addressParts(raw) {
  if (!raw || raw[0] !== '{') return null;
  try {
    const a = JSON.parse(raw);
    return a && typeof a === 'object' ? a : null;
  } catch {
    return null;
  }
}

// Human-readable, multi-line text (stored value → display / order snapshot).
function formatAddress(raw) {
  const a = addressParts(raw);
  if (!a) return raw || '';
  const place = [a.city, a.state].filter(Boolean).join(', ');
  return [a.line1, a.line2, a.landmark ? `Landmark: ${a.landmark}` : '', `${place}${place ? ' - ' : 'PIN '}${a.pincode}`].filter(Boolean).join('\n');
}

module.exports = { STATES, STATE_BY_CODE, isEmptyAddress, parseAddress, serializeAddress, addressParts, formatAddress };
