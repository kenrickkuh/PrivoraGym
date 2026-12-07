'use strict';
const crypto = require('crypto');
const { get, all, run, insert } = require('../db');
const { fail, randomToken, sha256 } = require('./util');
const config = require('../config');

const SESSION_DAYS = 30;
const COOKIE = 'privora_session';

// ---- Roles & permissions (stored in DB, seeded here) ----
const ROLES = {
  customer: { label: 'Customer', perms: ['booking.self', 'profile.self'] },
  corporate_employee: { label: 'Corporate employee', perms: ['booking.self', 'profile.self', 'corporate.book'] },
  corporate_admin: { label: 'Corporate administrator', perms: ['booking.self', 'profile.self', 'corporate.book', 'corporate.manage'] },
  admin: { label: 'Privora administrator', perms: ['booking.self', 'profile.self', 'admin.access', 'admin.bookings', 'admin.customers', 'admin.finance', 'admin.settings', 'admin.corporate', 'admin.discounts', 'admin.access_control'] },
};
function seedRoles() {
  for (const [name, r] of Object.entries(ROLES)) {
    run('INSERT OR IGNORE INTO roles (name, label) VALUES (?,?)', name, r.label);
    for (const p of r.perms) run('INSERT OR IGNORE INTO role_permissions (role, permission) VALUES (?,?)', name, p);
  }
}
function permissionsFor(role) {
  return all('SELECT permission FROM role_permissions WHERE role = ?', role).map((r) => r.permission);
}

// ---- Passwords (scrypt) ----
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function verifyPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const hash = crypto.scryptSync(pw, Buffer.from(s, 'base64'), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(h, 'base64');
  return expected.length === hash.length && crypto.timingSafeEqual(expected, hash);
}
function checkPasswordStrength(pw) {
  if (typeof pw !== 'string' || pw.length < 10) fail(400, 'Password must be at least 10 characters');
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) fail(400, 'Password must contain letters and numbers');
  if (pw.length > 200) fail(400, 'Password too long');
}

// ---- Sessions ----
function createSession(res, userId, ua) {
  const token = randomToken(32);
  const now = Date.now();
  insert('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)',
    sha256(token), userId, now, now + SESSION_DAYS * 864e5, String(ua || '').slice(0, 200));
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: SESSION_DAYS * 864e5, path: '/',
  });
}
function destroySession(req, res) {
  const t = readCookie(req);
  if (t) run('DELETE FROM sessions WHERE token_hash = ?', sha256(t));
  res.clearCookie(COOKIE, { path: '/' });
}
function readCookie(req) {
  const h = req.headers.cookie || '';
  for (const part of h.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
}

function loadUser(id) {
  const u = get(`SELECT u.id, u.email, u.role, u.status, u.email_verified_at, u.created_at, u.lang,
      p.first_name, p.last_name, p.phone, p.avatar_path, p.discount_eligible
    FROM users u LEFT JOIN customer_profiles p ON p.user_id = u.id WHERE u.id = ?`, id);
  return u || null;
}

/** Express middleware: attaches req.user when a valid session cookie exists. */
function sessionMiddleware(req, _res, next) {
  const t = readCookie(req);
  if (t) {
    const s = get('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?', sha256(t));
    if (s && s.expires_at > Date.now()) {
      const u = loadUser(s.user_id);
      if (u && u.status === 'active') {
        req.user = u;
        req.perms = new Set(permissionsFor(u.role));
      }
    }
  }
  next();
}
function requireAuth(req, _res, next) {
  if (!req.user) return next(new (require('./util').AppError)(401, 'Please log in', 'unauthenticated'));
  next();
}
function requirePerm(perm) {
  return (req, _res, next) => {
    if (!req.user) return next(new (require('./util').AppError)(401, 'Please log in', 'unauthenticated'));
    if (!req.perms.has(perm)) return next(new (require('./util').AppError)(403, 'You are not authorised to access this', 'forbidden'));
    next();
  };
}

// ---- One-time tokens (email verify, password reset, corporate invite) ----
function issueToken(userId, type, ttlMs, payload) {
  const token = randomToken(32);
  insert('INSERT INTO auth_tokens (user_id, type, token_hash, payload, expires_at, created_at) VALUES (?,?,?,?,?,?)',
    userId, type, sha256(token), payload ? JSON.stringify(payload) : null, Date.now() + ttlMs, Date.now());
  return token;
}
function consumeToken(token, type) {
  const row = get('SELECT * FROM auth_tokens WHERE token_hash = ? AND type = ?', sha256(String(token || '')), type);
  if (!row || row.used_at || row.expires_at < Date.now()) fail(400, 'This link is invalid or has expired', 'invalid_token');
  run('UPDATE auth_tokens SET used_at = ? WHERE id = ?', Date.now(), row.id);
  return { ...row, payload: row.payload ? JSON.parse(row.payload) : null };
}

// ---- Simple in-memory rate limiter (per IP + bucket) ----
const buckets = new Map();
function rateLimit(name, max, windowMs) {
  return (req, _res, next) => {
    if (process.env.DISABLE_RATE_LIMIT === 'true') return next();
    const key = `${name}:${req.ip}`;
    const now = Date.now();
    const b = buckets.get(key) || { n: 0, reset: now + windowMs };
    if (now > b.reset) { b.n = 0; b.reset = now + windowMs; }
    b.n++;
    buckets.set(key, b);
    if (b.n > max) return next(new (require('./util').AppError)(429, 'Too many attempts. Please wait a moment and try again.'));
    next();
  };
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, email: u.email, role: u.role, status: u.status,
    email_verified: !!u.email_verified_at,
    first_name: u.first_name, last_name: u.last_name, phone: u.phone,
    avatar_url: u.avatar_path ? `/uploads/${u.avatar_path}` : null,
    created_at: u.created_at, lang: u.lang || 'en',
  };
}

module.exports = {
  ROLES, seedRoles, permissionsFor, hashPassword, verifyPassword, checkPasswordStrength,
  createSession, destroySession, sessionMiddleware, requireAuth, requirePerm, loadUser,
  issueToken, consumeToken, rateLimit, publicUser,
};
