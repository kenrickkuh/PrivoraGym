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

// --- templates: return {subject, text, html}; one set per language ---
const APP = () => `${config.appUrl}/app/#`;
const testLine = (mode, L) => (mode === 'live' ? L.live : L.test);
const EN = {
  live: 'Live payment', test: 'TEST MODE — no money was charged',
  verify_email: (d) => ({
    subject: 'Confirm your email — PRIVORA',
    text: `Welcome to PRIVORA, ${d.first_name}. Confirm your email: ${d.url}`,
    html: layout(`Welcome, ${d.first_name}.`, 'Your private training space is one step away. Please confirm your email address to start booking.', { url: d.url, label: 'Confirm email' }),
  }),
  welcome: (d) => ({
    subject: 'Your PRIVORA account is ready',
    text: `Welcome to PRIVORA, ${d.first_name}. Your account is ready.`,
    html: layout('Your account is ready.', 'Top up your wallet, then reserve the entire gym for yourself, or open a session and share the cost with others. Your space, your session, your performance.', { url: `${APP()}/book`, label: 'Book a session' }),
  }),
  password_reset: (d) => ({
    subject: 'Reset your PRIVORA password',
    text: `Reset your password (valid 1 hour): ${d.url}`,
    html: layout('Reset your password', 'We received a request to reset your password. This link is valid for one hour. If this was not you, you can ignore this email.', { url: d.url, label: 'Choose a new password' }),
  }),
  booking_confirmed: (d) => ({
    subject: `Booking confirmed — ${d.when}`,
    text: `Your ${d.type === 'private' ? 'private' : 'open'} session on ${d.when} is confirmed. Reference ${d.reference}. Your QR code and PIN appear in the app ${d.reveal_minutes} minutes before the start.`,
    html: layout('Your session is confirmed.', table([
      ['Reference', d.reference], ['Session', d.type === 'private' ? 'Private training' : 'Open training'], ['When', d.when], ['Access', d.window],
    ]) + `<p style="color:#929292;font-size:13px">For security, your personal QR code and door PIN appear in the app under My Bookings ${d.reveal_minutes} minutes before your session starts.</p>`, { url: `${APP()}/booking/${d.reservation_id}`, label: 'View booking' }),
  }),
  payment_receipt: (d) => ({
    subject: `Payment received — ${d.reference}`,
    text: `Payment ${d.reference}: ${eur(d.amount)} incl. VAT (${eur(d.vat)} VAT).`,
    html: layout('Payment received', table([
      ['Payment reference', d.reference], ['Description', d.description],
      ['Amount excl. VAT', eur(d.net)], [`VAT (${(d.vat_rate_bp / 100).toFixed(2)}%)`, eur(d.vat)],
      ['Total incl. VAT', eur(d.amount)], ...(d.discount ? [['Discount applied', '−' + eur(d.discount)]] : []),
      d.method === 'wallet' ? ['Paid with', d.mode === 'live' ? 'PRIVORA wallet' : 'PRIVORA wallet (TEST MODE credit — no real money)'] : ['Mode', testLine(d.mode, EN)],
    ])),
  }),
  wallet_topup: (d) => ({
    subject: `Wallet topped up — ${eur(d.amount)}`,
    text: `Your PRIVORA wallet was topped up with ${eur(d.amount)}. New balance: ${eur(d.balance)}.`,
    html: layout('Your wallet is topped up.', table([['Reference', d.reference], ['Top-up', eur(d.amount)], ['New balance', eur(d.balance)], ['Mode', testLine(d.mode, EN)]])
      + '<p style="color:#929292;font-size:13px">Your balance is used to pay bookings instantly. Refunds are credited back to your wallet.</p>', { url: `${APP()}/book`, label: 'Book a session' }),
  }),
  reminder: (d) => ({
    subject: `Reminder: your session ${d.when}`,
    text: `Reminder: your PRIVORA session starts ${d.when}. Your QR code and PIN appear in the app ${d.reveal_minutes} minutes before the start.`,
    html: layout('Your session is coming up.', table([['When', d.when], ['Reference', d.reference]])
      + `<p style="color:#929292;font-size:13px">Your QR code and door PIN appear in the app ${d.reveal_minutes} minutes before the start.</p>`, { url: `${APP()}/booking/${d.reservation_id}`, label: 'Open booking' }),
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
    html: layout('A reward for your dedication.', `${esc(d.loyalty ? `You completed ${d.loyalty.bookings} bookings within ${d.loyalty.days} days. Here is a personal thank-you.` : d.reason)}${codeBox(d.code)}${d.percent}% off · valid until ${esc(d.until)} · personal code, only valid on your account.`, { url: `${APP()}/book`, label: 'Use it now' }),
  }),
  corporate_invite: (d) => ({
    subject: `${d.company} invited you to PRIVORA`,
    text: `${d.company} gives you access to PRIVORA. Accept: ${d.url}`,
    html: layout(`${d.company} invited you.`, `Your employer has a <b style="color:#C5A45A">${esc(d.package)}</b> package with PRIVORA. Your company trains in fixed time slots; in the app you see them together with your company's door code.`, { url: d.url, label: 'Accept invitation' }),
  }),
  corporate_invoice: (d) => ({
    subject: `Invoice ${d.number} — PRIVORA ${d.package}`,
    text: `Invoice ${d.number}: ${eur(d.amount)} incl. VAT, to be paid by ${d.due}.`,
    html: layout(`Invoice ${d.number}`, table([['Package', d.package], ['Period', d.period], ['Excl. VAT', eur(d.net)], ['VAT', eur(d.vat)], ['Total', eur(d.amount)], ['Payment due', `on our account by ${d.due}`]])),
  }),
  corporate_invoice_overdue: (d) => ({
    subject: `Payment reminder — invoice ${d.number}`,
    text: `Invoice ${d.number} (${eur(d.amount)}) was due on ${d.due} and has not been received yet. Please pay it as soon as possible.`,
    html: layout('Payment reminder', `We have not yet received payment for invoice <b>${esc(d.number)}</b>, due on ${esc(d.due)}. Please pay it as soon as possible. Already paid? Then you can ignore this message.${table([['Package', d.package], ['Period', d.period], ['Total', eur(d.amount)]])}`),
  }),
};
const NL = {
  live: 'Echte betaling', test: 'TESTMODUS — er werd geen geld afgeschreven',
  verify_email: (d) => ({
    subject: 'Bevestig je e-mailadres — PRIVORA',
    text: `Welkom bij PRIVORA, ${d.first_name}. Bevestig je e-mailadres: ${d.url}`,
    html: layout(`Welkom, ${d.first_name}.`, 'Je eigen trainingsruimte is nog één stap verwijderd. Bevestig je e-mailadres om te kunnen boeken.', { url: d.url, label: 'E-mailadres bevestigen' }),
  }),
  welcome: (d) => ({
    subject: 'Je PRIVORA-account is klaar',
    text: `Welkom bij PRIVORA, ${d.first_name}. Je account is klaar.`,
    html: layout('Je account is klaar.', 'Laad je wallet op en reserveer de volledige gym voor jezelf, of open een sessie en deel de kosten. Your space, your session, your performance.', { url: `${APP()}/book`, label: 'Sessie boeken' }),
  }),
  password_reset: (d) => ({
    subject: 'Stel je PRIVORA-wachtwoord opnieuw in',
    text: `Stel je wachtwoord opnieuw in (1 uur geldig): ${d.url}`,
    html: layout('Nieuw wachtwoord instellen', 'We ontvingen een aanvraag om je wachtwoord te wijzigen. Deze link is één uur geldig. Was jij dit niet? Dan kun je deze e-mail negeren.', { url: d.url, label: 'Nieuw wachtwoord kiezen' }),
  }),
  booking_confirmed: (d) => ({
    subject: `Boeking bevestigd — ${d.when}`,
    text: `Je ${d.type === 'private' ? 'privé' : 'open'} sessie op ${d.when} is bevestigd. Referentie ${d.reference}. Je QR-code en pincode verschijnen in de app ${d.reveal_minutes} minuten voor de start.`,
    html: layout('Je sessie is bevestigd.', table([
      ['Referentie', d.reference], ['Sessie', d.type === 'private' ? 'Privétraining' : 'Open training'], ['Wanneer', d.when], ['Toegang', d.window],
    ]) + `<p style="color:#929292;font-size:13px">Voor je veiligheid verschijnen je persoonlijke QR-code en deurcode in de app onder Mijn boekingen, ${d.reveal_minutes} minuten voor je sessie begint.</p>`, { url: `${APP()}/booking/${d.reservation_id}`, label: 'Boeking bekijken' }),
  }),
  payment_receipt: (d) => ({
    subject: `Betaling ontvangen — ${d.reference}`,
    text: `Betaling ${d.reference}: ${eur(d.amount)} incl. btw (${eur(d.vat)} btw).`,
    html: layout('Betaling ontvangen', table([
      ['Betalingsreferentie', d.reference], ['Omschrijving', d.description],
      ['Bedrag excl. btw', eur(d.net)], [`Btw (${(d.vat_rate_bp / 100).toFixed(2)}%)`, eur(d.vat)],
      ['Totaal incl. btw', eur(d.amount)], ...(d.discount ? [['Korting', '−' + eur(d.discount)]] : []),
      d.method === 'wallet' ? ['Betaald met', d.mode === 'live' ? 'PRIVORA-wallet' : 'PRIVORA-wallet (TESTMODUS-tegoed — geen echt geld)'] : ['Modus', testLine(d.mode, NL)],
    ])),
  }),
  wallet_topup: (d) => ({
    subject: `Wallet opgeladen — ${eur(d.amount)}`,
    text: `Je PRIVORA-wallet werd opgeladen met ${eur(d.amount)}. Nieuw saldo: ${eur(d.balance)}.`,
    html: layout('Je wallet is opgeladen.', table([['Referentie', d.reference], ['Opgeladen', eur(d.amount)], ['Nieuw saldo', eur(d.balance)], ['Modus', testLine(d.mode, NL)]])
      + '<p style="color:#929292;font-size:13px">Met je saldo betaal je boekingen meteen. Terugbetalingen komen terug in je wallet.</p>', { url: `${APP()}/book`, label: 'Sessie boeken' }),
  }),
  reminder: (d) => ({
    subject: `Herinnering: je sessie ${d.when}`,
    text: `Herinnering: je PRIVORA-sessie begint ${d.when}. Je QR-code en pincode verschijnen in de app ${d.reveal_minutes} minuten voor de start.`,
    html: layout('Je sessie komt eraan.', table([['Wanneer', d.when], ['Referentie', d.reference]])
      + `<p style="color:#929292;font-size:13px">Je QR-code en deurcode verschijnen in de app ${d.reveal_minutes} minuten voor de start.</p>`, { url: `${APP()}/booking/${d.reservation_id}`, label: 'Boeking openen' }),
  }),
  cancellation: (d) => ({
    subject: `Geannuleerd — ${d.reference}`,
    text: `Je sessie ${d.when} werd geannuleerd. Terugbetaling: ${eur(d.refund)}${d.refund ? ' (teruggestort op je PRIVORA-wallet)' : ''}.`,
    html: layout('Je boeking werd geannuleerd.', table([
      ['Referentie', d.reference], ['Sessie', d.when], ['Terugbetaling', d.refund ? `${eur(d.refund)} · teruggestort op je wallet` : eur(0)],
      ...(d.minutes_restored ? [['Bedrijfsuren teruggezet', `${d.minutes_restored / 60} u`]] : []),
    ]) + (d.reason ? `<p style="color:#929292">${esc(d.reason)}</p>` : '')),
  }),
  shared_refund: (d) => ({
    subject: 'Iemand sloot aan bij je sessie — je prijs daalde',
    text: `${d.participants} personen delen nu je sessie ${d.when}. ${eur(d.refund)} werd teruggestort op je wallet.`,
    html: layout('Je prijs is net gedaald.', `Je open sessie op <b style="color:#fff">${esc(d.when)}</b> heeft nu ${d.participants} deelnemers. De kosten worden gelijk verdeeld, dus <b style="color:#C5A45A">${eur(d.refund)}</b> werd meteen teruggestort op je PRIVORA-wallet.`),
  }),
  discount_issued: (d) => ({
    subject: `Een persoonlijke beloning: ${d.percent}% korting`,
    text: `Je persoonlijke code ${d.code} geeft ${d.percent}% korting. Geldig tot ${d.until}.`,
    html: layout('Een beloning voor je inzet.', `${esc(d.loyalty ? `Je boekte ${d.loyalty.bookings} sessies binnen ${d.loyalty.days} dagen. Hierbij een persoonlijk bedankje.` : d.reason)}${codeBox(d.code)}${d.percent}% korting · geldig tot ${esc(d.until)} · persoonlijke code, enkel geldig op jouw account.`, { url: `${APP()}/book`, label: 'Nu gebruiken' }),
  }),
  corporate_invite: (d) => ({
    subject: `${d.company} nodigt je uit voor PRIVORA`,
    text: `${d.company} geeft je toegang tot PRIVORA. Accepteren: ${d.url}`,
    html: layout(`${d.company} nodigt je uit.`, `Je werkgever heeft een <b style="color:#C5A45A">${esc(d.package)}</b>-pakket bij PRIVORA. Jullie trainen op vaste tijdsloten; in de app zie je die samen met de deurcode van je bedrijf.`, { url: d.url, label: 'Uitnodiging accepteren' }),
  }),
  corporate_invoice: (d) => ({
    subject: `Factuur ${d.number} — PRIVORA ${d.package}`,
    text: `Factuur ${d.number}: ${eur(d.amount)} incl. btw, te betalen vóór ${d.due}.`,
    html: layout(`Factuur ${d.number}`, table([['Pakket', d.package], ['Periode', d.period], ['Excl. btw', eur(d.net)], ['Btw', eur(d.vat)], ['Totaal', eur(d.amount)], ['Te betalen', `op onze rekening uiterlijk ${d.due}`]])),
  }),
  corporate_invoice_overdue: (d) => ({
    subject: `Betalingsherinnering — factuur ${d.number}`,
    text: `Factuur ${d.number} (${eur(d.amount)}) moest betaald zijn op ${d.due} en is nog niet ontvangen. Gelieve ze zo snel mogelijk te betalen.`,
    html: layout('Betalingsherinnering', `We hebben de betaling van factuur <b>${esc(d.number)}</b>, te betalen uiterlijk ${esc(d.due)}, nog niet ontvangen. Gelieve ze zo snel mogelijk te betalen. Al betaald? Dan mag je dit bericht negeren.${table([['Pakket', d.package], ['Periode', d.period], ['Totaal', eur(d.amount)]])}`),
  }),
};
const codeBox = (code) => `<div style="margin:22px 0;padding:18px;border:1px solid #C5A45A;border-radius:12px;text-align:center;font-size:22px;letter-spacing:.2em;color:#C5A45A">${esc(code)}</div>`;

/** Dutch rendering of English server strings that are stored in data (dates, session labels, reasons). */
const NL_WORDS = {
  Monday: 'maandag', Tuesday: 'dinsdag', Wednesday: 'woensdag', Thursday: 'donderdag', Friday: 'vrijdag', Saturday: 'zaterdag', Sunday: 'zondag',
  January: 'januari', February: 'februari', March: 'maart', April: 'april', May: 'mei', June: 'juni', July: 'juli', August: 'augustus',
  September: 'september', October: 'oktober', November: 'november', December: 'december',
};
function toNl(str) {
  if (typeof str !== 'string') return str;
  return str
    .replace(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)\b/g, (w) => NL_WORDS[w])
    .replace(/ at (\d{2}:\d{2})/g, ' om $1')
    .replace('Private training', 'Privétraining').replace('Open training', 'Open training')
    .replace('further notice', 'nader bericht').replace('A personal code from the Privora team.', 'Een persoonlijke code van het Privora-team.').replace('Cancelled by customer', 'Geannuleerd door de klant').replace('Cancelled by Privora', 'Geannuleerd door Privora');
}
const T = EN;

/** Queue + deliver a notification. Without SMTP credentials emails are stored as 'logged' (visible to admins), never faked as sent. */
async function notify(userId, template, data, opts = {}) {
  if (!T[template]) throw new Error('Unknown template ' + template);
  const user = userId ? get('SELECT u.email, u.lang, p.first_name FROM users u LEFT JOIN customer_profiles p ON p.user_id=u.id WHERE u.id = ?', userId) : null;
  const to = opts.to || (user && user.email);
  const lang = opts.lang || user?.lang || 'en';
  let d = { first_name: user?.first_name || '', ...data };
  if (lang === 'nl') d = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, ['when', 'description', 'reason', 'until', 'window'].includes(k) ? toNl(v) : v]));
  const content = (lang === 'nl' ? NL : EN)[template](d);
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
