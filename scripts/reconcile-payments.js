// Checks every order still marked "awaiting payment" against Razorpay and
// marks the ones that were actually paid (e.g. the buyer closed the page
// before the site could confirm). Unpaid orders are left alone. Also fills
// in the `payments` table for any paid order that has no record there yet.
//   set -a; . ./.env.local; set +a; node scripts/reconcile-payments.js
const { reconcilePendingOrders, backfillPayments } = require('../api/index.js');

reconcilePendingOrders()
  .then(async (results) => {
    if (!results.length) console.log('No orders awaiting payment.');
    results.forEach((r) => console.log(`Order #${r.id}: ${r.result}${r.payment ? ` (${r.payment})` : ''}`));
    const filled = await backfillPayments();
    if (filled.length) console.log(`Added missing payment records for order(s): ${filled.join(', ')}`);
    process.exit(0);
  })
  .catch((err) => { console.error('Reconcile failed:', err); process.exit(1); });
