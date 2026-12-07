'use strict';
const express = require('express');
const { get, run, insert, tx, all } = require('../db');
const config = require('../config');
const A = require('../lib/auth');
const { fail } = require('../lib/util');
const { notifyLater, emailMode } = require('../lib/notify');
const corporate = require('../lib/corporate');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clean = (s, max = 100) => String(s ?? '').trim().slice(0, max);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function sendVerification(userId, firstName) {
  const token = A.issueToken(userId, 'verify_email', 48 * 3600e3);
  notifyLater(userId, 'verify_email', { first_name: firstName, url: `${config.appUrl}/app/#/verify/${token}` });
}

r.post('/register', A.rateLimit('register', 10, 15 * 60e3), wrap(async (req, res) => {
  const b = req.body || {};
  const email = clean(b.email, 200).toLowerCase();
  const first = clean(b.first_name, 60); const last = clean(b.last_name, 60); const phone = clean(b.phone, 30);
  if (!first || !last) fail(400, 'Please enter your first and last name');
  if (!EMAIL_RE.test(email)) fail(400, 'Please enter a valid email address');
  if (phone && !/^\+?[0-9 ()-]{6,20}$/.test(phone)) fail(400, 'Please enter a valid telephone number');
  if (!b.accept_terms) fail(400, 'Please accept the terms and privacy policy');
  A.checkPasswordStrength(b.password);
  if (get('SELECT 1 FROM users WHERE email=?', email)) fail(409, 'An account with this email already exists. Try logging in.', 'email_taken');
  const hash = A.hashPassword(b.password);
  const id = tx(() => {
    const now = Date.now();
    const uid = insert('INSERT INTO users (email, password_hash, role, lang, created_at, updated_at) VALUES (?,?,?,?,?,?)', email, hash, 'customer', b.lang === 'nl' ? 'nl' : 'en', now, now);
    insert('INSERT INTO customer_profiles (user_id, first_name, last_name, phone, marketing_opt_in) VALUES (?,?,?,?,?)', uid, first, last, phone || null, b.marketing ? 1 : 0);
    return uid;
  });
  sendVerification(id, first);
  A.createSession(res, id, req.headers['user-agent']);
  res.status(201).json({ user: A.publicUser(A.loadUser(id)), email_delivery: emailMode() });
}));

r.post('/login', A.rateLimit('login', 20, 15 * 60e3), wrap(async (req, res) => {
  const email = clean(req.body?.email, 200);
  const u = get('SELECT id, password_hash, status FROM users WHERE email=?', email);
  // Same error for unknown email and wrong password.
  if (!u || !A.verifyPassword(String(req.body?.password || ''), u.password_hash)) fail(401, 'Incorrect email or password', 'bad_credentials');
  if (u.status !== 'active') fail(403, 'This account is suspended. Please contact Privora.', 'suspended');
  A.createSession(res, u.id, req.headers['user-agent']);
  const user = A.loadUser(u.id);
  res.json({ user: A.publicUser(user), permissions: A.permissionsFor(user.role) });
}));

r.post('/logout', (req, res) => { A.destroySession(req, res); res.json({ ok: true }); });

r.get('/me', (req, res) => {
  if (!req.user) return res.json({ user: null });
  res.json({ user: A.publicUser(req.user), permissions: [...req.perms], corporate: corporate.membershipFor(req.user.id) ? summary(req.user.id) : null });
});
function summary(uid) {
  const m = corporate.membershipFor(uid);
  return { account_id: m.id, company: m.name, package: m.package_name, role: m.employee_role };
}

r.post('/verify', wrap(async (req, res) => {
  const t = A.consumeToken(req.body?.token, 'verify_email');
  run('UPDATE users SET email_verified_at=COALESCE(email_verified_at, ?), updated_at=? WHERE id=?', Date.now(), Date.now(), t.user_id);
  notifyLater(t.user_id, 'welcome', {});
  res.json({ ok: true });
}));

r.post('/resend-verification', A.requireAuth, A.rateLimit('resend', 5, 15 * 60e3), (req, res) => {
  if (req.user.email_verified_at) return res.json({ ok: true, already: true });
  sendVerification(req.user.id, req.user.first_name);
  res.json({ ok: true });
});

r.post('/forgot', A.rateLimit('forgot', 5, 15 * 60e3), (req, res) => {
  const u = get('SELECT id FROM users WHERE email=?', clean(req.body?.email, 200));
  if (u) {
    const token = A.issueToken(u.id, 'reset_password', 3600e3);
    notifyLater(u.id, 'password_reset', { url: `${config.appUrl}/app/#/reset/${token}` });
  }
  // Never reveal whether the email exists.
  res.json({ ok: true });
});

r.post('/reset', A.rateLimit('reset', 10, 15 * 60e3), wrap(async (req, res) => {
  A.checkPasswordStrength(req.body?.password);
  const t = A.consumeToken(req.body?.token, 'reset_password');
  run('UPDATE users SET password_hash=?, email_verified_at=COALESCE(email_verified_at, ?), updated_at=? WHERE id=?', A.hashPassword(req.body.password), Date.now(), Date.now(), t.user_id);
  run('DELETE FROM sessions WHERE user_id=?', t.user_id); // sign out everywhere
  res.json({ ok: true });
}));

/** Corporate invite acceptance — the logged-in user's email must match the invitation. */
r.get('/invite/:token', wrap(async (req, res) => {
  const { sha256 } = require('../lib/util');
  const t = get("SELECT * FROM auth_tokens WHERE token_hash=? AND type='corporate_invite'", sha256(req.params.token));
  if (!t || t.used_at || t.expires_at < Date.now()) fail(400, 'This invitation is invalid or has expired');
  const p = JSON.parse(t.payload);
  const e = get('SELECT e.email, a.name company, pk.name package FROM corporate_employees e JOIN corporate_accounts a ON a.id=e.corporate_account_id JOIN corporate_packages pk ON pk.id=a.package_id WHERE e.id=?', p.employee_id);
  res.json({ email: e.email, company: e.company, package: e.package });
}));
r.post('/accept-invite', A.requireAuth, wrap(async (req, res) => {
  const { sha256 } = require('../lib/util');
  const t = get("SELECT * FROM auth_tokens WHERE token_hash=? AND type='corporate_invite'", sha256(req.body?.token || ''));
  if (!t || t.used_at || t.expires_at < Date.now()) fail(400, 'This invitation is invalid or has expired');
  const p = JSON.parse(t.payload);
  const emp = get('SELECT * FROM corporate_employees WHERE id=?', p.employee_id);
  if (!emp || emp.status === 'removed') fail(400, 'This invitation was withdrawn');
  if (emp.email.toLowerCase() !== req.user.email.toLowerCase()) fail(403, `This invitation was sent to ${emp.email}. Log in with that account to accept it.`);
  const other = corporate.membershipFor(req.user.id);
  if (other && other.id !== emp.corporate_account_id) fail(409, `You are already linked to ${other.name}.`);
  tx(() => {
    run("UPDATE auth_tokens SET used_at=? WHERE id=?", Date.now(), t.id);
    run("UPDATE corporate_employees SET status='active', user_id=?, joined_at=? WHERE id=?", req.user.id, Date.now(), emp.id);
    if (req.user.role !== 'admin') run('UPDATE users SET role=?, email_verified_at=COALESCE(email_verified_at, ?) WHERE id=?', emp.role === 'admin' ? 'corporate_admin' : 'corporate_employee', Date.now(), req.user.id);
  });
  res.json({ ok: true });
}));

/** Development helper: when SMTP is not configured, let a signed-in user read their own logged emails. */
r.get('/dev-outbox', A.requireAuth, (req, res) => {
  if (!config.devTools || emailMode() !== 'log') return res.status(404).json({ error: 'Not available' });
  res.json({ notice: 'Development only — SMTP is not configured, so emails are stored instead of sent.', emails: all('SELECT id, template, subject, body_text, body_html, created_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 20', req.user.id) });
});
// Unauthenticated variant for reset/verify links during development (by email, dev only).
r.post('/dev-outbox', (req, res) => {
  if (!config.devTools || emailMode() !== 'log') return res.status(404).json({ error: 'Not available' });
  const u = get('SELECT id FROM users WHERE email=?', clean(req.body?.email, 200));
  res.json({ notice: 'Development only — SMTP is not configured.', emails: u ? all('SELECT id, template, subject, body_text, created_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 10', u.id) : [] });
});

module.exports = r;
