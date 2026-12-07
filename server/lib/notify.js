'use strict';
const { get, insert, run } = require('../db');
const config = require('../config');
const { getSetting } = require('./settings');
const { fmtDateTime, eur } = require('./util');

let transporter = null;
if (config.smtp.host) {
  const nodemailer = require('nodemailer');
  transporter = nodemailer.createTransport({
    host: config.smtp.host, port: config.smtp.port, secure: config.smtp.port === 465,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  });
}
const emailMode = () => (transporter ? 'smtp' : 'log');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function layout(title, bodyHtml, cta) {
  const biz = getSetting('business');
  return `<!doctype html><html><body style="margin:0;background:#080808;font-family:Helvetica,Arial,sans-serif;color:#fff">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#080808;padding:40px 0"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#111;border:1px solid #292929;border-radius:16px">
<tr><td style="padding:36px 40px 8px;letter-spacing:.42em;font-size:13px;color:#C5A45A;font-weight:600">PRIVORA</td></tr>
<tr><td style="padding:8px 40px 0;font-size:26px;line-height:1.25;color:#fff;font-weight:300">${esc(title)}</td></tr>
<tr><td style="padding:20px 40px 8px;font-size:15px;line-height:1.65;color:#cfcfcf">${bodyHtml}</td></tr>
${cta ? `<tr><td style="padding:18px 40px 8px"><a href="${esc(cta.url)}" style="display:inline-block;background:#C5A45A;color:#080808;text-decoration:none;padding:14px 26px;border-radius:999px;font-weight:600;font-size:14px;letter-spacing:.04em">${esc(cta.label)}</a></td></tr>` : ''}
<tr><td style="padding:32px 40px 36px;font-size:12px;color:#929292;border-top:1px solid #292929">YOUR SPACE. YOUR SESSION. YOUR PERFORMANCE.<br>${esc(biz.legal_name)} · ${esc(biz.address)} · ${esc(biz.email)}</td></tr>
</table></td></tr></table></body></html>`;
}

const row = (k, v) => `<tr><td style="padding:6px 0;color:#929292">${esc(k)}</td><td style="padding:6px 0;color:#fff;text-align:right">${esc(v)}</td></tr>`;
const table = (rows) => `<table width="100%" style="border-collapse:collapse;margin:14px 0;font-size:14px">${rows.map(([k, v]) => row(k, v)).join('')}</table>`;

// --- templates: return {subject, text, html} ---
const T = {
  verify_email: (d) => ({
    subject: 'Confirm your email — PRIVORA',
    text: `Welcome to PRIVORA, ${d.first_name}. Confirm your email: ${d.url}`,
    html: layout(`Welcome, ${d.first_name}.`, `Your private training space is one step away. Please confirm your email address to start booking.`, { url: d.url, label: 'Confirm email' }),
  }),
  welcome: (d) => ({
    subject: 'Your PRIVORA account is ready',
    text: `Welcome to PRIVORA, ${d.first_name}. Your account is ready.`,
    html: layout('Your account is ready.', `Reserve the entire gym for yourself, or open a session and share the cost with others. Your space, your session, your performance.`, { url: `${config.appUrl}/app/#/book`, label: 'Book a session' }),
  }),
  password_reset: (d) => ({
    subject: 'Reset your PRIVORA password',
    text: `Reset your password (valid 1 hour): ${d.url}`,
    html: layout('Reset your password', 'We received a request to reset your password. This link is valid for one hour. If this was not you, you can ignore this email.', { url: d.url, label: 'Choose a new password' }),
  }),
  booking_confirmed: (d) => ({
    subject: `Booking confirmed — ${d.when}`,
    text: `Your ${d.type} session on ${d.when} is confirmed. Reference ${d.reference}. Access PIN: ${d.pin}`,
    html: layout('Your session is confirmed.', table([
      ['Reference', d.reference], ['Session', d.type === 'private' ? 'Private training' : 'Open training'],
      ['When', d.when], ['Access PIN', d.pin], ['Access valid', d.window],
    ]) + '<p style="color:#929292;font-size:13px">Your QR code and PIN are always available in the app under My Bookings.</p>', { url: `${config.appUrl}/app/#/booking/${d.reservation_id}`, label: 'View booking' }),
  }),
  payment_receipt: (d) => ({
    subject: `Payment received — ${d.reference}`,
    text: `Payment ${d.reference}: ${eur(d.amount)} incl. VAT (${eur(d.vat)} VAT).`,
    html: layout('Payment received', table([
      ['Payment reference', d.reference], ['Description', d.description],
      ['Amount excl. VAT', eur(d.net)], [`VAT (${(d.vat_rate_bp / 100).toFixed(2)}%)`, eur(d.vat)],
      ['Total incl. VAT', eur(d.amount)], ...(d.discount ? [['Discount applied', '−' + eur(d.discount)]] : []),
      ...(d.method === 'wallet' ? [['Paid with', d.mode === 'live' ? 'PRIVORA wallet' : 'PRIVORA wallet (TEST MODE credit — no real money)']]
        : [['Mode', d.mode === 'live' ? 'Live payment' : 'TEST MODE — no money was charged']]),
    ])),
  }),
  wallet_topup: (d) => ({
    subject: `Wallet topped up — ${eur(d.amount)}`,
    text: `Your PRIVORA wallet was topped up with ${eur(d.amount)}. New balance: ${eur(d.balance)}.`,
    html: layout('Your wallet is topped up.', table([
      ['Reference', d.reference], ['Top-up', eur(d.amount)], ['New balance', eur(d.balance)],
      ['Mode', d.mode === 'live' ? 'Live payment' : 'TEST MODE — no money was charged'],
    ]) + '<p style="color:#929292;font-size:13px">Your balance is used to pay bookings instantly. Refunds are credited back to your wallet.</p>', { url: `${config.appUrl}/app/#/book`, label: 'Book a session' }),
  }),
  reminder: (d) => ({
    subject: `Reminder: your session ${d.when}`,
    text: `Reminder: your PRIVORA session starts ${d.when}. PIN ${d.pin}.`,
    html: layout('Your session is coming up.', table([['When', d.when], ['Access PIN', d.pin], ['Reference', d.reference]]), { url: `${config.appUrl}/app/#/booking/${d.reservation_id}`, label: 'Open access pass' }),
  }),
  cancellation: (d) => ({
    subject: `Cancelled — ${d.reference}`,
    text: `Your session ${d.when} was cancelled. Refund: ${eur(d.refund)}${d.refund ? ' (credited to your PRIVORA wallet)' : ''}.`,
    html: layout('Your booking was cancelled.', table([
      ['Reference', d.reference], ['Session', d.when], ['Refund', d.refund ? `${eur(d.refund)} · credited to your wallet` : eur(0)],
      ...(d.minutes_restored ? [['Company hours restored', `${d.minutes_restored / 60} h`]] : []),
    ]) + (d.reason ? `<p style="color:#929292">${esc(d.reason)}</p>` : '')),
  }),
  shared_refund: (d) => ({
    subject: 'Someone joined your session — your price dropped',
    text: `${d.participants} people now share your session ${d.when}. ${eur(d.refund)} was credited back to your wallet.`,
    html: layout('Your price just dropped.', `Your open session on <b style="color:#fff">${esc(d.when)}</b> now has ${d.participants} participants. The cost is shared equally, so <b style="color:#C5A45A">${eur(d.refund)}</b> was credited back to your PRIVORA wallet instantly.`),
  }),
  discount_issued: (d) => ({
    subject: `A personal reward: ${d.percent}% off`,
    text: `Your personal code ${d.code} gives ${d.percent}% off. Valid until ${d.until}.`,
    html: layout('A reward for your dedication.', `${esc(d.reason)}<div style="margin:22px 0;padding:18px;border:1px solid #C5A45A;border-radius:12px;text-align:center;font-size:22px;letter-spacing:.2em;color:#C5A45A">${esc(d.code)}</div>${d.percent}% off · valid until ${esc(d.until)} · personal code, only valid on your account.`, { url: `${config.appUrl}/app/#/book`, label: 'Use it now' }),
  }),
  corporate_invite: (d) => ({
    subject: `${d.company} invited you to PRIVORA`,
    text: `${d.company} gives you access to PRIVORA. Accept: ${d.url}`,
    html: layout(`${d.company} invited you.`, `Your employer has a <b style="color:#C5A45A">${esc(d.package)}</b> package with PRIVORA. Book private training using company hours.`, { url: d.url, label: 'Accept invitation' }),
  }),
  corporate_invoice: (d) => ({
    subject: `Invoice ${d.number} — PRIVORA ${d.package}`,
    text: `Invoice ${d.number}: ${eur(d.amount)} incl. VAT.`,
    html: layout(`Invoice ${d.number}`, table([['Package', d.package], ['Period', d.period], ['Excl. VAT', eur(d.net)], ['VAT', eur(d.vat)], ['Total', eur(d.amount)]])),
  }),
};

/** Queue + deliver a notification. Without SMTP credentials emails are stored as 'logged' (visible to admins), never faked as sent. */
async function notify(userId, template, data, opts = {}) {
  const t = T[template];
  if (!t) throw new Error('Unknown template ' + template);
  const user = userId ? get('SELECT u.email, p.first_name FROM users u LEFT JOIN customer_profiles p ON p.user_id=u.id WHERE u.id = ?', userId) : null;
  const to = opts.to || (user && user.email);
  const content = t({ first_name: user?.first_name || '', ...data });
  const settings = getSetting('notifications');
  const id = insert(`INSERT INTO notifications (user_id, channel, template, to_address, subject, body_text, body_html, status, reservation_id, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, userId || null, 'email', template, to, content.subject, content.text, content.html, 'queued', opts.reservationId || null, Date.now());
  if (!settings.email_enabled) {
    run("UPDATE notifications SET status='logged', error='Email disabled in settings' WHERE id=?", id);
    return id;
  }
  if (!transporter) {
    run("UPDATE notifications SET status='logged', error='SMTP not configured' WHERE id=?", id);
    return id;
  }
  try {
    await transporter.sendMail({ from: config.smtp.from, to, subject: content.subject, text: content.text, html: content.html });
    run("UPDATE notifications SET status='sent', sent_at=? WHERE id=?", Date.now(), id);
  } catch (e) {
    run("UPDATE notifications SET status='failed', error=? WHERE id=?", String(e.message).slice(0, 500), id);
  }
  return id;
}
/** fire-and-forget wrapper so notifications never break a transaction */
function notifyLater(...args) {
  setImmediate(() => notify(...args).catch((e) => console.error('[notify]', e.message)));
}

module.exports = { notify, notifyLater, emailMode, fmtDateTime };
