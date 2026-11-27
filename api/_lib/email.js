// Order confirmation emails over SMTP (Brevo's free relay, or any SMTP server).
// Env vars (set in Vercel → Settings → Environment Variables):
//   SMTP_USER  — the SMTP login shown in Brevo → SMTP & API → SMTP (looks like xxxx@smtp-brevo.com)
//   SMTP_PASS  — the SMTP key from the same page (starts with xsmtpsib-)
//   EMAIL_FROM — e.g. "Fresh Fusion <you@example.com>"; the address must be a verified sender in Brevo
//   SMTP_HOST / SMTP_PORT — optional; default smtp-relay.brevo.com / 587
// If SMTP_USER or SMTP_PASS is unset, emails are skipped.
const nodemailer = require('nodemailer');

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

function buildShippedEmail(user, order, shipment) {
  const courier = shipment.courier || '';
  const tracking = shipment.trackingNumber || '';
  const html = `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#2b2622">
    <h1 style="font-size:22px;margin-bottom:4px">Your order is on its way, ${esc(user.name)}!</h1>
    <p style="color:#8a8074;margin-top:0">Order #${esc(order.id)} has been shipped.</p>
    ${courier || tracking ? `<p style="font-size:14px">${courier ? `Courier: <strong>${esc(courier)}</strong><br>` : ''}${tracking ? `Tracking number: <strong>${esc(tracking)}</strong>` : ''}</p>` : ''}
    ${shipment.note ? `<p style="font-size:14px;white-space:pre-line">${esc(shipment.note)}</p>` : ''}
    <h2 style="font-size:15px;margin-bottom:4px">Delivering to</h2>
    <p style="font-size:14px;white-space:pre-line;margin-top:0">${esc(order.address)}</p>
    <p style="font-size:12px;color:#a39a8d">Fresh Fusion</p>
  </div>`;
  const text = [
    `Your order is on its way, ${user.name}!`,
    `Order #${order.id} has been shipped.`,
    ...(courier ? [`Courier: ${courier}`] : []),
    ...(tracking ? [`Tracking number: ${tracking}`] : []),
    ...(shipment.note ? ['', shipment.note] : []),
    '', 'Delivering to:', order.address
  ].join('\n');
  return { subject: `Your Fresh Fusion order #${order.id} has shipped`, html, text };
}

let transport;
function getTransport() {
  if (!transport) {
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp-relay.brevo.com',
      port: Number(process.env.SMTP_PORT) || 587,
      secure: false, // STARTTLS on 587
      requireTLS: true,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000
    });
  }
  return transport;
}

// Never throws: an email problem must not fail an order that's already placed.
async function sendOrderConfirmation(user, order) {
  return deliver(user, () => buildOrderEmail(user, order));
}

async function sendShippedEmail(user, order, shipment) {
  return deliver(user, () => buildShippedEmail(user, order, shipment));
}

async function deliver(user, build) {
  if (!user || !user.email) return false; // guest checkout without an email
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS || !process.env.EMAIL_FROM) {
    console.warn('SMTP_USER / SMTP_PASS / EMAIL_FROM not set — skipping order confirmation email.');
    return false;
  }
  try {
    const { subject, html, text } = build();
    await getTransport().sendMail({ from: process.env.EMAIL_FROM, to: user.email, subject, html, text });
    return true;
  } catch (err) {
    console.error('Could not send order confirmation email:', err.message);
    return false;
  }
}

module.exports = { sendOrderConfirmation, sendShippedEmail, buildOrderEmail };
