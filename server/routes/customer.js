'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { get, all, run, insert, tx } = require('../db');
const config = require('../config');
const A = require('../lib/auth');
const B = require('../lib/booking');
const P = require('../lib/payments');
const D = require('../lib/discounts');
const C = require('../lib/corporate');
const AC = require('../lib/access');
const W = require('../lib/wallet');
const { getSetting, slotPriceCents } = require('../lib/settings');
const { fail, localDate, addDays, isDateStr, sha256, weekStart } = require('../lib/util');
const { notifyLater } = require('../lib/notify');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clean = (s, max = 100) => String(s ?? '').trim().slice(0, max);

// ---------------------------------------------------------------- availability (public read)
r.get('/availability', (req, res) => {
  res.json(B.getAvailability(String(req.query.date || localDate(Date.now())), req.user?.id));
});
/** A whole week of slots (Monday to Sunday) for the week calendar. */
r.get('/availability/week', (req, res) => {
  const d = isDateStr(req.query.date) ? req.query.date : localDate(Date.now());
  const ws = weekStart(d);
  res.json({ week_start: ws, days: Array.from({ length: 7 }, (_, i) => ({ date: addDays(ws, i), ...B.getAvailability(addDays(ws, i), req.user?.id) })) });
});
/** Per-day summary for the calendar (free / joinable counts). */
r.get('/availability/range', (req, res) => {
  const from = isDateStr(req.query.from) ? req.query.from : localDate(Date.now());
  const days = Math.min(Number(req.query.days) || 14, 62);
  const out = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(from, i);
    const a = B.getAvailability(d, req.user?.id);
    out.push({
      date: d, closed: a.closed,
      available: (a.halves || a.slots).filter((s) => s.status === 'available').length,
      joinable: a.slots.filter((s) => s.status === 'joinable').length,
      mine: a.slots.filter((s) => s.status === 'mine').length,
    });
  }
  res.json({ days: out });
});
r.get('/open-sessions', (req, res) => res.json({ sessions: B.openSessions(req.user?.id) }));

// ---------------------------------------------------------------- everything below needs login
r.use(A.requireAuth);

r.get('/me/dashboard', (req, res) => {
  const u = req.user;
  const bookings = B.myBookings(u.id);
  const now = Date.now();
  const upcoming = bookings.filter((b) => b.my && ['confirmed', 'pending'].includes(b.my.status) && b.end_at > now && ['confirmed', 'pending'].includes(b.status));
  const recent = bookings.filter((b) => !upcoming.includes(b)).sort((a, b) => b.start_at - a.start_at).slice(0, 5);
  const today = localDate(now);
  const slotsToday = B.getAvailability(today, u.id).slots.filter((s) => ['available', 'joinable'].includes(s.status));
  const tomorrow = B.getAvailability(addDays(today, 1), u.id).slots.filter((s) => ['available', 'joinable'].includes(s.status));
  const m = C.membershipFor(u.id);
  res.json({
    user: A.publicUser(u),
    next: upcoming[0] || null,
    upcoming: upcoming.slice(0, 5),
    recent,
    quick_slots: [...slotsToday.map((s) => ({ ...s, date: today })), ...tomorrow.map((s) => ({ ...s, date: addDays(today, 1) }))].slice(0, 6),
    open_sessions: B.openSessions(u.id, 7).filter((s) => !s.mine).slice(0, 4),
    discounts: D.activeCodesFor(u.id),
    corporate: m ? { company: m.name, package: m.package_name, role: m.employee_role,
      next_session: get("SELECT start_at, end_at FROM reservations WHERE corporate_account_id=? AND type='blocked' AND status='confirmed' AND end_at > ? ORDER BY start_at LIMIT 1", m.id, Date.now()) || null } : null,
    stats: {
      sessions: get("SELECT COUNT(*) n FROM reservation_participants rp JOIN reservations r ON r.id=rp.reservation_id WHERE rp.user_id=? AND rp.status='confirmed' AND r.end_at < ?", u.id, now).n,
      upcoming: upcoming.length,
    },
    price_cents: slotPriceCents(),
    wallet: { balance_cents: W.balance(u.id) },
  });
});

// ---------------------------------------------------------------- wallet
r.get('/wallet', (req, res) => {
  const w = getSetting('wallet');
  res.json({
    balance_cents: W.balance(req.user.id), transactions: W.history(req.user.id),
    settings: { min_topup_cents: w.min_topup_cents, max_topup_cents: w.max_topup_cents, max_balance_cents: w.max_balance_cents, presets_cents: w.presets_cents },
    provider: P.provider(), mode: config.paymentMode,
  });
});
r.post('/wallet/topup', A.rateLimit('topup', 20, 15 * 60e3), wrap(async (req, res) => {
  res.status(201).json(await B.startTopup(req.user, Math.round(Number(req.body?.amount_cents))));
}));

/** Preferred language for the app and emails ('en' | 'nl'). */
r.put('/me/lang', (req, res) => {
  const lang = req.body?.lang === 'nl' ? 'nl' : 'en';
  run('UPDATE users SET lang=? WHERE id=?', lang, req.user.id);
  res.json({ lang });
});
r.patch('/me', wrap(async (req, res) => {
  const b = req.body || {};
  const first = clean(b.first_name, 60); const last = clean(b.last_name, 60); const phone = clean(b.phone, 30);
  if (!first || !last) fail(400, 'First and last name are required');
  if (phone && !/^\+?[0-9 ()-]{6,20}$/.test(phone)) fail(400, 'Please enter a valid telephone number');
  run('UPDATE customer_profiles SET first_name=?, last_name=?, phone=? WHERE user_id=?', first, last, phone || null, req.user.id);
  if (b.email && clean(b.email, 200).toLowerCase() !== req.user.email.toLowerCase()) {
    const email = clean(b.email, 200).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) fail(400, 'Invalid email');
    if (get('SELECT 1 FROM users WHERE email=? AND id != ?', email, req.user.id)) fail(409, 'This email is already in use');
    run('UPDATE users SET email=?, email_verified_at=NULL, updated_at=? WHERE id=?', email, Date.now(), req.user.id);
    const token = A.issueToken(req.user.id, 'verify_email', 48 * 3600e3);
    notifyLater(req.user.id, 'verify_email', { first_name: first, url: `${config.appUrl}/app/#/verify/${token}` });
  }
  res.json({ user: A.publicUser(A.loadUser(req.user.id)) });
}));

r.post('/me/password', wrap(async (req, res) => {
  const u = get('SELECT password_hash FROM users WHERE id=?', req.user.id);
  if (!A.verifyPassword(String(req.body?.current_password || ''), u.password_hash)) fail(400, 'Current password is incorrect');
  A.checkPasswordStrength(req.body?.new_password);
  run('UPDATE users SET password_hash=?, updated_at=? WHERE id=?', A.hashPassword(req.body.new_password), Date.now(), req.user.id);
  res.json({ ok: true });
}));

r.post('/me/avatar', express.json({ limit: '3mb' }), wrap(async (req, res) => {
  const m = String(req.body?.data_url || '').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) fail(400, 'Please upload a PNG, JPEG or WebP image');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 2 * 1024 * 1024) fail(400, 'Image must be smaller than 2 MB');
  const sig = buf.subarray(0, 4).toString('hex');
  if (!(sig.startsWith('89504e47') || sig.startsWith('ffd8ff') || buf.subarray(8, 12).toString() === 'WEBP')) fail(400, 'File is not a valid image');
  fs.mkdirSync(config.uploadsDir, { recursive: true });
  const name = `avatar-${req.user.id}-${Date.now()}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(config.uploadsDir, name), buf);
  const old = req.user.avatar_path;
  run('UPDATE customer_profiles SET avatar_path=? WHERE user_id=?', name, req.user.id);
  if (old) fs.rm(path.join(config.uploadsDir, path.basename(old)), () => {});
  res.json({ avatar_url: `/uploads/${name}` });
}));
r.delete('/me/avatar', (req, res) => {
  if (req.user.avatar_path) fs.rm(path.join(config.uploadsDir, path.basename(req.user.avatar_path)), () => {});
  run('UPDATE customer_profiles SET avatar_path=NULL WHERE user_id=?', req.user.id);
  res.json({ ok: true });
});

r.get('/me/payments', (req, res) => {
  const pays = all("SELECT * FROM payments WHERE user_id=? AND status != 'expired' ORDER BY created_at DESC LIMIT 200", req.user.id).map(P.publicPayment);
  const refunds = all('SELECT f.*, p.reference payment_reference FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.user_id=? ORDER BY f.created_at DESC', req.user.id);
  res.json({ payments: pays, refunds });
});
r.get('/me/discounts', (req, res) => res.json({ discounts: D.activeCodesFor(req.user.id) }));
r.get('/me/notifications', (req, res) => {
  res.json({ notifications: all('SELECT id, template, subject, body_text, status, created_at, read_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 50', req.user.id) });
});
r.post('/me/push-subscription', wrap(async (req, res) => {
  // Prepared for Web Push (VAPID). Stored now; delivery activates when VAPID keys are configured.
  const s = req.body || {};
  if (!s.endpoint || !s.keys) fail(400, 'Invalid subscription');
  run('INSERT OR REPLACE INTO push_subscriptions (user_id, endpoint, keys, created_at) VALUES (?,?,?,?)', req.user.id, String(s.endpoint).slice(0, 1000), JSON.stringify(s.keys), Date.now());
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- bookings
r.post('/bookings/quote', wrap(async (req, res) => {
  const b = req.body || {};
  res.json({ quote: B.quote(req.user, { start_at: Number(b.start_at), type: b.type, reservation_id: b.reservation_id ? Number(b.reservation_id) : null, code: b.code, use_corporate: !!b.use_corporate, duration_minutes: b.duration_minutes }), wallet_balance_cents: W.balance(req.user.id) });
}));
r.post('/bookings', A.rateLimit('book', 30, 60e3), wrap(async (req, res) => {
  const b = req.body || {};
  res.status(201).json(await B.createBooking(req.user, { start_at: Number(b.start_at), type: b.type, code: b.code, use_corporate: !!b.use_corporate, duration_minutes: b.duration_minutes }));
}));
r.post('/bookings/:id/join', A.rateLimit('book', 30, 60e3), wrap(async (req, res) => {
  res.status(201).json(await B.joinShared(req.user, Number(req.params.id), { code: req.body?.code }));
}));
r.get('/bookings', (req, res) => res.json({ bookings: B.myBookings(req.user.id) }));
r.get('/bookings/:id', (req, res) => res.json({ booking: B.reservationDetail(Number(req.params.id), req.user.id) }));
r.post('/participants/:pid/cancel', wrap(async (req, res) => {
  const part = get('SELECT reservation_id FROM reservation_participants WHERE id=? AND user_id=?', Number(req.params.pid), req.user.id);
  if (!part) fail(404, 'Booking not found');
  B.cancelParticipant(req.user, Number(req.params.pid), { reason: 'Cancelled by customer' });
  res.json({ booking: B.reservationDetail(part.reservation_id, req.user.id) });
}));

// ---------------------------------------------------------------- payments
function myPayment(req) {
  const p = get('SELECT * FROM payments WHERE reference=? AND user_id=?', req.params.ref, req.user.id);
  if (!p) fail(404, 'Payment not found');
  return p;
}
r.get('/payments/:ref', (req, res) => {
  const p = myPayment(req);
  res.json({ payment: P.publicPayment(p), booking: p.reservation_id ? B.reservationDetail(p.reservation_id, req.user.id) : null, provider: P.provider(), wallet_balance_cents: W.balance(req.user.id) });
});
/** TEST MODE ONLY: completes a sandbox payment. Refused whenever Stripe is configured or test payments are disabled. */
r.post('/payments/:ref/test-complete', wrap(async (req, res) => {
  const p = myPayment(req);
  if (p.provider !== 'test' || !config.allowTestPayments || config.paymentProvider !== 'test') fail(403, 'Test payments are disabled', 'test_disabled');
  if (p.status !== 'pending' && p.status !== 'expired') fail(409, `Payment is already ${p.status}`);
  if (req.body?.outcome === 'decline') {
    B.abandonPayment(req.user, p.reference); // releases the hold
    run("UPDATE payments SET status='failed' WHERE id=?", p.id);
    return res.json({ payment: P.publicPayment(get('SELECT * FROM payments WHERE id=?', p.id)) });
  }
  B.confirmPayment(p.id, { paymentIntent: `test_${p.reference}` });
  res.json({ payment: P.publicPayment(get('SELECT * FROM payments WHERE id=?', p.id)), booking: p.reservation_id ? B.reservationDetail(p.reservation_id, req.user.id) : null, wallet_balance_cents: W.balance(req.user.id) });
}));
/** Stripe redirect return: verify server-side against Stripe (does not trust the URL). */
r.post('/payments/:ref/verify', wrap(async (req, res) => {
  const p = myPayment(req);
  if (p.provider === 'stripe' && (p.status === 'pending' || p.status === 'expired') && p.provider_session_id) {
    const s = await P.fetchStripeSession(p.provider_session_id);
    if (s.payment_status === 'paid' && s.client_reference_id === p.reference) B.confirmPayment(p.id, { paymentIntent: s.payment_intent });
  }
  const fresh = get('SELECT * FROM payments WHERE id=?', p.id);
  res.json({ payment: P.publicPayment(fresh), booking: p.reservation_id ? B.reservationDetail(p.reservation_id, req.user.id) : null, wallet_balance_cents: W.balance(req.user.id) });
}));
r.post('/payments/:ref/abandon', wrap(async (req, res) => {
  B.abandonPayment(req.user, req.params.ref);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- access credentials
r.get('/access/:id/qr.svg', wrap(async (req, res) => {
  const c = get('SELECT * FROM access_credentials WHERE id=? AND user_id=?', Number(req.params.id), req.user.id);
  if (!c || c.status !== 'active') fail(404, 'Access pass not found');
  if (AC.credentialState(c) !== 'active') fail(403, 'Your access code becomes available shortly before your session', 'not_yet_available');
  const svg = await QRCode.toString(`PRIVORA:ACCESS:${c.token}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#080808', light: '#ffffff' } });
  res.set('Cache-Control', 'private, no-store').type('image/svg+xml').send(svg);
}));
r.get('/access', (req, res) => {
  res.json({ provider: AC.providerStatus(), credentials: AC.credentialsForUser(req.user.id).slice(0, 20).map((c) => ({ id: c.id, reservation_id: c.reservation_id, valid_from: c.valid_from, valid_until: c.valid_until, state: AC.credentialState(c) })) });
});

// ---------------------------------------------------------------- corporate (employee + corporate admin)
function corpAdmin(req) {
  const m = C.membershipFor(req.user.id);
  if (!m || m.employee_role !== 'admin') fail(403, 'Only company administrators can do this');
  return m;
}
r.get('/corporate/me', (req, res) => {
  const m = C.membershipFor(req.user.id);
  if (!m) return res.json({ membership: null });
  const s = C.accountSummary(m.id);
  const isAdmin = m.employee_role === 'admin';
  res.json({
    membership: { company: m.name, package: m.package_name, role: m.employee_role, status: m.status },
    sessions: s.sessions,
    hours_per_week: s.account.hours_per_week,
    // the company's shared door code: valid only during the fixed company hours, while the account is active
    access: { pin: AC.companyPin(m.id), active: s.account.status === 'active', ...AC.companyWindow(m.id) },
    account: isAdmin ? s.account : { name: s.account.name, package_name: s.account.package_name, hours_per_week: s.account.hours_per_week, employee_code: s.account.employee_code, employee_discount_bp: s.account.employee_discount_bp, current_period_end: s.account.current_period_end },
    employees: isAdmin ? s.employees : undefined,
    reservations: isAdmin ? s.reservations : undefined,
    invoices: isAdmin ? s.invoices : undefined,
  });
});
r.post('/corporate/invite', wrap(async (req, res) => {
  const m = corpAdmin(req);
  res.json(inviteEmployee(m.id, req.body?.email, req.body?.role === 'admin' ? 'admin' : 'employee'));
}));
r.post('/corporate/employees/:id/remove', wrap(async (req, res) => {
  const m = corpAdmin(req);
  removeEmployee(m.id, Number(req.params.id), req.user.id);
  res.json({ ok: true });
}));

function inviteEmployee(accountId, rawEmail, role) {
  const email = clean(rawEmail, 200).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) fail(400, 'Please enter a valid email');
  const a = get('SELECT a.name, p.name pname FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id WHERE a.id=?', accountId);
  let emp = get("SELECT * FROM corporate_employees WHERE corporate_account_id=? AND email=? AND status != 'removed'", accountId, email);
  if (emp && emp.status === 'active') fail(409, 'This person is already an active employee');
  const user = get('SELECT id FROM users WHERE email=?', email);
  if (user) {
    const other = C.membershipFor(user.id);
    if (other && other.id !== accountId) fail(409, 'This person is linked to another company');
  }
  const id = emp ? emp.id : insert('INSERT INTO corporate_employees (corporate_account_id, email, role, status, invited_at) VALUES (?,?,?,?,?)', accountId, email, role, 'invited', Date.now());
  if (emp) run('UPDATE corporate_employees SET role=?, invited_at=? WHERE id=?', role, Date.now(), id);
  const token = A.issueToken(null, 'corporate_invite', 14 * 864e5, { employee_id: id });
  require('../lib/notify').notifyLater(user ? user.id : null, 'corporate_invite', { company: a.name, package: a.pname, url: `${config.appUrl}/app/#/invite/${token}` }, { to: email });
  return { ok: true, employee_id: id };
}
function removeEmployee(accountId, empId, actorId) {
  const e = get('SELECT * FROM corporate_employees WHERE id=? AND corporate_account_id=?', empId, accountId);
  if (!e) fail(404, 'Employee not found');
  if (e.user_id === actorId) fail(400, 'You cannot remove yourself');
  tx(() => {
    run("UPDATE corporate_employees SET status='removed' WHERE id=?", e.id);
    if (e.user_id) run("UPDATE users SET role='customer' WHERE id=? AND role IN ('corporate_employee','corporate_admin')", e.user_id);
  });
}

module.exports = { router: r, inviteEmployee, removeEmployee };
