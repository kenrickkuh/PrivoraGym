'use strict';
const express = require('express');
const path = require('path');
const config = require('./config');
const { get, all, insert } = require('./db');
const { seed, clearSample } = require('./seed');
const A = require('./lib/auth');
const B = require('./lib/booking');
const P = require('./lib/payments');
const C = require('./lib/corporate');
const AC = require('./lib/access');
const S = require('./lib/settings');
const { AppError, fail } = require('./lib/util');
const { emailMode } = require('./lib/notify');

seed();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// ---- security headers
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': [
      "default-src 'self'", "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'",
      "form-action 'self' https://checkout.stripe.com", "base-uri 'self'",
    ].join('; '),
  });
  if (config.isProd) res.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  next();
});

// ---- Stripe webhook needs the raw body (before JSON parser)
app.post('/api/webhooks/stripe', express.raw({ type: 'application/json', limit: '1mb' }), (req, res) => {
  const raw = req.body.toString('utf8');
  if (!P.verifyStripeSignature(raw, req.headers['stripe-signature'])) return res.status(400).json({ error: 'Invalid signature' });
  const event = JSON.parse(raw);
  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const s = event.data.object;
      const p = get('SELECT * FROM payments WHERE reference=? AND provider_session_id=?', s.client_reference_id, s.id);
      if (p && s.payment_status === 'paid') B.confirmPayment(p.id, { paymentIntent: s.payment_intent });
    }
    if (event.type === 'checkout.session.expired') {
      const s = event.data.object;
      const p = get("SELECT * FROM payments WHERE provider_session_id=? AND status='pending'", s.id);
      if (p) { const user = A.loadUser(p.user_id); B.abandonPayment(user, p.reference); }
    }
  } catch (e) { console.error('[stripe webhook]', e); return res.status(500).json({ error: 'processing_failed' }); }
  res.json({ received: true });
});

app.use(express.json({ limit: '200kb' }));
app.use(A.sessionMiddleware);

// ---- CSRF defence: state-changing API calls must be same-origin JSON
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/access/verify')) return next();
  const origin = req.headers.origin;
  if (origin) {
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    try { if (new URL(origin).host !== host) return next(new AppError(403, 'Cross-origin request blocked')); } catch { return next(new AppError(403, 'Bad origin')); }
  }
  if (!req.is('application/json') && req.headers['content-length'] !== '0' && req.headers['content-length']) return next(new AppError(415, 'JSON required'));
  next();
});

// ---- public API
app.get('/api/public/config', (req, res) => {
  const p = S.getSetting('pricing'); const b = S.getSetting('booking');
  res.json({
    hourly_price_cents: p.hourly_price_cents, vat_rate_bp: p.vat_rate_bp, slot_price_cents: S.slotPriceCents(),
    duration_minutes: b.duration_minutes, step_minutes: b.step_minutes || 30, max_duration_minutes: b.max_duration_minutes || b.duration_minutes, max_participants: b.max_participants, horizon_days: b.horizon_days,
    opening_hours: S.getSetting('opening_hours'), cancellation: S.getSetting('cancellation'),
    loyalty: (({ enabled, bookings_required, window_days, discount_percent }) => ({ enabled, bookings_required, window_days, discount_percent }))(S.getSetting('loyalty')),
    business: S.getSetting('business'),
    packages: all('SELECT code, name, monthly_price_cents, hours_per_week, days_per_week, session_hours, package_discount_bp, reference_hourly_cents, employee_discount_bp, description FROM corporate_packages WHERE active=1 ORDER BY sort'),
    payments: { provider: P.provider(), mode: config.paymentMode },
    wallet: S.getSetting('wallet'),
    access_reveal_minutes: S.getSetting('access').early_entry_minutes,
    email_mode: emailMode(),
    dev: config.devTools,
  });
});
app.post('/api/public/contact', A.rateLimit('contact', 5, 3600e3), (req, res, next) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 120); const email = String(b.email || '').trim().slice(0, 200); const message = String(b.message || '').trim().slice(0, 4000);
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || message.length < 5) fail(400, 'Please enter your name, a valid email and a message');
    insert('INSERT INTO contact_messages (name, email, subject, message, created_at) VALUES (?,?,?,?,?)', name, email, String(b.subject || '').slice(0, 200), message, Date.now());
    res.json({ ok: true });
  } catch (e) { next(e); }
});

/** Hardware endpoint for door controllers. Requires ACCESS_DEVICE_KEY; refuses otherwise. */
app.post('/api/access/verify', (req, res) => {
  if (!config.access.deviceKey) return res.status(503).json({ result: 'denied', reason: 'device_integration_not_configured' });
  const key = String(req.headers['x-device-key'] || '');
  const crypto = require('crypto');
  const a = Buffer.from(key); const b = Buffer.from(config.access.deviceKey);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ result: 'denied', reason: 'bad_device_key' });
  res.json(AC.verify({ token: req.body?.token, pin: req.body?.pin, door_id: req.body?.door_id }, 'device'));
});

app.use('/api/auth', require('./routes/auth'));
app.use('/api/admin', require('./routes/admin'));
app.post('/api/admin-tools/clear-sample', A.requirePerm('admin.settings'), (req, res) => { clearSample(); res.json({ ok: true }); });
app.use('/api', require('./routes/customer').router);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---- static
const pub = path.join(__dirname, '..', 'public');
app.use('/uploads', express.static(config.uploadsDir, { maxAge: '7d', fallthrough: false }));
app.get('/sw.js', (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(pub, 'sw.js')); });
// HTML, CSS and JS are revalidated on every load (ETag, cheap 304s) so a deploy never mixes new pages with old styles;
// images and fonts may be cached for a week.
app.use(express.static(pub, {
  extensions: ['html'],
  setHeaders(res, file) {
    if (/\.(html|css|js|mjs|webmanifest|json)$/.test(file)) res.set('Cache-Control', 'no-cache');
    else res.set('Cache-Control', config.isProd ? 'public, max-age=604800' : 'no-cache');
  },
}));
app.get(['/app', '/app/{*rest}'], (req, res) => res.sendFile(path.join(pub, 'app', 'index.html')));
app.get(['/admin', '/admin/{*rest}'], (req, res) => res.sendFile(path.join(pub, 'admin', 'index.html')));

// ---- errors
app.use((err, req, res, _next) => {
  if (err instanceof AppError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.details || {}) });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Upload too large' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  if (String(err.message).includes('UNIQUE constraint failed: reservations.start_at')) return res.status(409).json({ error: 'Sorry — this time slot was just taken.', code: 'slot_taken' });
  if (err.status === 404 && req.path.startsWith('/uploads')) return res.status(404).end();
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

// ---- background jobs (every minute)
function jobs() {
  try {
    B.expireHolds();
    B.sendReminders();
    for (const inv of C.renewDue()) console.log('[corporate] renewed, invoice', inv.number);
    P.retryFailedRefunds().catch(() => {});
    // recurring blocks roll forward with the booking horizon (once an hour is plenty)
    if (!jobs.lastRecurring || Date.now() - jobs.lastRecurring > 3600e3) { jobs.lastRecurring = Date.now(); B.materializeRecurring(); }
  } catch (e) { console.error('[jobs]', e); }
}
if (require.main === module) {
  setInterval(jobs, 60e3).unref();
  jobs();
  app.listen(config.port, () => {
    console.log(`PRIVORA running on ${config.appUrl}`);
    console.log(`  payments: ${P.provider()} (${config.paymentMode})  ·  email: ${emailMode()}  ·  access hardware: ${AC.providerStatus().label}`);
  });
}
module.exports = { app, jobs };
