// Order confirmation emails over SMTP (Brevo's free relay, or any SMTP server).
// Each store can set its own SMTP login and sender in admin → Settings. A store
// that hasn't falls back to the platform's env vars (SMTP_USER, SMTP_PASS,
// EMAIL_FROM, optional SMTP_HOST / SMTP_PORT — default smtp-relay.brevo.com / 587),
// with the store's name shown as the sender name. If neither is set, emails are skipped.
const nodemailer = require('nodemailer');
const { currentCompany, getConfig } = require('./tenant');

const storeName = () => (currentCompany() && currentCompany().name) || 'Our store';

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
    <p style="font-size:12px;color:#a39a8d">${esc(storeName())}</p>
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

  return { subject: `Your ${storeName()} order #${order.id} is confirmed`, html, text };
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
    <p style="font-size:12px;color:#a39a8d">${esc(storeName())}</p>
  </div>`;
  const text = [
    `Your order is on its way, ${user.name}!`,
    `Order #${order.id} has been shipped.`,
    ...(courier ? [`Courier: ${courier}`] : []),
    ...(tracking ? [`Tracking number: ${tracking}`] : []),
    ...(shipment.note ? ['', shipment.note] : []),
    '', 'Delivering to:', order.address
  ].join('\n');
  return { subject: `Your ${storeName()} order #${order.id} has shipped`, html, text };
}

const transports = new Map(); // one per distinct SMTP login
function getTransport(smtp) {
  const key = [smtp.host, smtp.port, smtp.user, smtp.pass].join('|');
  if (!transports.has(key)) {
    if (transports.size > 50) transports.clear();
    transports.set(key, nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.port === 465,
      requireTLS: smtp.port !== 465, // STARTTLS on 587
      auth: { user: smtp.user, pass: smtp.pass },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000
    }));
  }
  return transports.get(key);
}

// The store's own SMTP details if it has set them, else the platform's.
// `from` for the platform's fallback shows the store's name as the sender.
async function smtpFor() {
  const c = await getConfig();
  if (c.smtp_user && c.smtp_pass && c.email_from) {
    return { host: c.smtp_host || 'smtp-relay.brevo.com', port: Number(c.smtp_port) || 587, user: c.smtp_user, pass: c.smtp_pass, from: c.email_from };
  }
  const e = process.env;
  if (e.SMTP_USER && e.SMTP_PASS && e.EMAIL_FROM) {
    const address = (e.EMAIL_FROM.match(/<([^>]+)>/) || [null, e.EMAIL_FROM])[1].trim();
    const name = storeName().replace(/["<>\r\n]/g, '');
    return { host: e.SMTP_HOST || 'smtp-relay.brevo.com', port: Number(e.SMTP_PORT) || 587, user: e.SMTP_USER, pass: e.SMTP_PASS, from: `"${name}" <${address}>` };
  }
  return null;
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
  const smtp = await smtpFor();
  if (!smtp) {
    console.warn('No SMTP settings for this store (or the platform) — skipping email.');
    return false;
  }
  try {
    const { subject, html, text } = build();
    await getTransport(smtp).sendMail({ from: smtp.from, to: user.email, subject, html, text });
    return true;
  } catch (err) {
    console.error('Could not send order confirmation email:', err.message);
    return false;
  }
}

// Does the email account accept this login? (Connects and authenticates; sends nothing.)
// → { ok, source: 'own' | 'platform' } or { ok: false, reason }.
async function verifySmtp() {
  const smtp = await smtpFor();
  if (!smtp) return { ok: false, reason: 'not-set' };
  const c = await getConfig();
  const source = c.smtp_user && c.smtp_pass && c.email_from ? 'own' : 'platform';
  try {
    await getTransport(smtp).verify();
    return { ok: true, source };
  } catch (err) {
    return { ok: false, reason: /auth|credential|535|534|invalid login/i.test(err.message) ? 'rejected' : 'unreachable', source };
  }
}

module.exports = { sendOrderConfirmation, sendShippedEmail, buildOrderEmail, verifySmtp };
