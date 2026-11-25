// Delivery charge, in rupees, added once per order (not per item).
// Set by the state Delhivery reports for the delivery PIN code: ₹80 for
// Maharashtra (MH) and Gujarat (GJ), ₹120 for everywhere else.
const DEFAULT_CHARGE = 120;
const REDUCED_CHARGE = 80;
const REDUCED_STATE_CODES = ['MH', 'GJ'];

// Charge for Delhivery's state code (e.g. 'GJ'). null/unknown → the standard charge.
function shippingForStateCode(code) {
  return REDUCED_STATE_CODES.includes(code) ? REDUCED_CHARGE : DEFAULT_CHARGE;
}

module.exports = { DEFAULT_CHARGE, REDUCED_CHARGE, shippingForStateCode };
