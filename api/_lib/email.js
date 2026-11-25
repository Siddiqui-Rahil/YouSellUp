// Order confirmation emails via Resend's REST API (no SDK needed).
// Env vars:
//   RESEND_API_KEY  — from resend.com → API Keys. If unset, emails are skipped.
//   EMAIL_FROM      — e.g. "Fresh Fusion <orders@yourdomain.com>". Must be on a domain
//                     verified in Resend; the default sandbox sender
//                     (onboarding@resend.dev) can only email your own Resend
//                     account address.
const { request } = require('./http');

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));
const rupees = (n) => '₹' + Number(n).toLocaleString('en-IN');

function buildOrderEmail(user, order) {
  const items = JSON.parse(order.items);
  const rows = items.map((i) => `
    <tr>
      <td style="padding:8px 0;border-bottom:1px solid #eee">${esc(i.name)} × ${esc(i.qty)}</td>
      <td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right">${rupees(i.lineTotal)}</td>
    </tr>`).join('');

  const html = `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#2b2622">
    <h1 style="font-size:22px;margin-bottom:4px">Thank you for your order, ${esc(user.name)}!</h1>
    <p style="color:#8a8074;margin-top:0">Order #${esc(order.id)} is confirmed.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px">${rows}
      ${Number(order.shipping) > 0 ? `<tr>
        <td style="padding:8px 0;border-bottom:1px solid #eee">Delivery</td>
        <td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right">${rupees(order.shipping)}</td>
      </tr>` : ''}
      <tr>
        <td style="padding:12px 0;font-weight:bold">Total</td>
        <td style="padding:12px 0;text-align:right;font-weight:bold">${rupees(order.total)}</td>
      </tr>
    </table>
    <h2 style="font-size:15px;margin-bottom:4px">Delivery address</h2>
    <p style="font-size:14px;white-space:pre-line;margin-top:0">${esc(order.address)}</p>
    <p style="font-size:12px;color:#a39a8d">Fresh Fusion</p>
  </div>`;

  const text = [
    `Thank you for your order, ${user.name}!`,
    `Order #${order.id} is confirmed.`,
    '',
    ...items.map((i) => `${i.name} x ${i.qty} — ${rupees(i.lineTotal)}`),
    ...(Number(order.shipping) > 0 ? [`Delivery: ${rupees(order.shipping)}`] : []),
    `Total: ${rupees(order.total)}`,
    '',
    'Delivery address:',
    order.address
  ].join('\n');

  return { subject: `Your Fresh Fusion order #${order.id} is confirmed`, html, text };
}

// Never throws: an email problem must not fail an order that's already placed.
async function sendOrderConfirmation(user, order) {
  if (!user.email) return false; // guest checkout without an email
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.warn('RESEND_API_KEY not set — skipping order confirmation email.');
    return false;
  }
  try {
    const { subject, html, text } = buildOrderEmail(user, order);
    const res = await request('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM || 'Fresh Fusion <onboarding@resend.dev>',
        to: [user.email],
        subject, html, text
      }),
      timeoutMs: 8000
    });
    if (!res.ok) {
      console.error('Resend rejected the email:', res.status, res.text);
      return false;
    }
    return true;
  } catch (err) {
    console.error('Could not send order confirmation email:', err.message);
    return false;
  }
}

module.exports = { sendOrderConfirmation, buildOrderEmail };
