'use strict';
// End-to-end API tests: run with `npm test`. Uses an isolated temporary database.
const os = require('os');
const path = require('path');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'privora-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.UPLOADS_DIR = path.join(tmp, 'uploads');
process.env.SAMPLE_DATA = 'false';
process.env.DISABLE_RATE_LIMIT = 'true';
process.env.ACCESS_DEVICE_KEY = 'test-device-key';
delete process.env.STRIPE_SECRET_KEY;
delete process.env.SMTP_HOST;

const test = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('../server/index');
const { get, run } = require('../server/db');
const util = require('../server/lib/util');
const booking = require('../server/lib/booking');

let base;
const server = app.listen(0);
base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

function client() {
  let cookie = '';
  return async function call(method, url, body) {
    const res = await fetch(base + url, {
      method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : await res.text() };
  };
}

async function newCustomer(first, email) {
  const c = client();
  const r = await c('POST', '/api/auth/register', { first_name: first, last_name: 'Tester', email, phone: '+32 470 12 34 56', password: 'StrongPass123', accept_terms: true });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  // read the verification email from the development outbox (SMTP not configured in tests)
  const out = await c('GET', '/api/auth/dev-outbox');
  const mail = out.body.emails.find((e) => e.template === 'verify_email');
  const token = mail.body_text.match(/#\/verify\/([\w-]+)/)[1];
  const v = await c('POST', '/api/auth/verify', { token });
  assert.equal(v.status, 200);
  return c;
}

// next weekday 3 days ahead at 10:00 local (always open)
const date = util.addDays(util.localDate(Date.now()), 3);
const at = (h) => util.localToUtc(date, h * 60);

test('registration, login, logout, password reset', async () => {
  const c = client();
  let r = await c('POST', '/api/auth/register', { first_name: 'Ann', last_name: 'A', email: 'ann@example.com', password: 'short', accept_terms: true });
  assert.equal(r.status, 400);
  r = await c('POST', '/api/auth/register', { first_name: 'Ann', last_name: 'A', email: 'ann@example.com', password: 'StrongPass123', accept_terms: true });
  assert.equal(r.status, 201);
  assert.equal(r.body.user.email_verified, false);
  // unverified users cannot book
  r = await c('POST', '/api/bookings', { start_at: at(10), type: 'private' });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'email_unverified');
  r = await c('POST', '/api/auth/logout');
  r = await c('GET', '/api/auth/me');
  assert.equal(r.body.user, null);
  r = await c('POST', '/api/auth/login', { email: 'ann@example.com', password: 'wrong-pass-1' });
  assert.equal(r.status, 401);
  await c('POST', '/api/auth/forgot', { email: 'ann@example.com' });
  r = await c('POST', '/api/auth/dev-outbox', { email: 'ann@example.com' });
  const token = r.body.emails.find((e) => e.template === 'password_reset').body_text.match(/#\/reset\/([\w-]+)/)[1];
  r = await c('POST', '/api/auth/reset', { token, password: 'NewStrongPass456' });
  assert.equal(r.status, 200);
  r = await c('POST', '/api/auth/reset', { token, password: 'NewStrongPass456' });
  assert.equal(r.status, 400, 'reset token is single-use');
  r = await c('POST', '/api/auth/login', { email: 'ann@example.com', password: 'NewStrongPass456' });
  assert.equal(r.status, 200);
});

test('private booking: price, VAT split, test-mode payment, access credential, double-booking prevention', async () => {
  const a = await newCustomer('Pia', 'pia@example.com');
  const b = await newCustomer('Bo', 'bo@example.com');
  let q = await a('POST', '/api/bookings/quote', { start_at: at(10), type: 'private' });
  assert.equal(q.body.quote.total_cents, 4000);
  assert.equal(q.body.quote.vat_cents, 694); // 40 / 1.21 = 33.06 net, 6.94 VAT
  assert.equal(q.body.quote.net_cents, 3306);

  let r = await a('POST', '/api/bookings', { start_at: at(10), type: 'private' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.confirmed, false);
  assert.equal(r.body.payment.mode, 'test');
  const ref = r.body.payment.reference;
  // slot is held while paying -> nobody else can take it
  r = await b('POST', '/api/bookings', { start_at: at(10), type: 'shared' });
  assert.equal(r.status, 409);
  // other user cannot pay someone else's payment
  r = await b('POST', `/api/payments/${ref}/test-complete`, {});
  assert.equal(r.status, 404);
  r = await a('POST', `/api/payments/${ref}/test-complete`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.payment.status, 'succeeded');
  const bk = r.body.booking;
  assert.equal(bk.status, 'confirmed');
  assert.match(bk.my.access.pin, /^\d{6}$/);
  // private sessions cannot be joined
  r = await b('POST', `/api/bookings/${bk.id}/join`, {});
  assert.equal(r.status, 404);
  // access: before window -> denied
  let v = await fetch(base + '/api/access/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'test-device-key' }, body: JSON.stringify({ pin: bk.my.access.pin }) }).then((x) => x.json());
  assert.equal(v.result, 'denied');
  assert.equal(v.reason, 'not_yet_valid');
  // move the reservation into "now" to check the window logic, then cancel and check revocation
  const now = Date.now();
  run('UPDATE access_credentials SET valid_from=?, valid_until=? WHERE reservation_id=?', now - 60000, now + 60000, bk.id);
  v = await fetch(base + '/api/access/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'test-device-key' }, body: JSON.stringify({ pin: bk.my.access.pin }) }).then((x) => x.json());
  assert.equal(v.result, 'granted');
  v = await fetch(base + '/api/access/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'wrong' }, body: JSON.stringify({ pin: bk.my.access.pin }) });
  assert.equal(v.status, 401);
  // full refund (> 24h before start)
  r = await a('POST', `/api/participants/${bk.my.participant_id}/cancel`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.booking.status, 'cancelled');
  await new Promise((res) => setTimeout(res, 50));
  const pay = get('SELECT * FROM payments WHERE reference=?', ref);
  assert.equal(pay.refunded_cents, 4000);
  assert.equal(pay.status, 'refunded');
  v = await fetch(base + '/api/access/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'test-device-key' }, body: JSON.stringify({ pin: bk.my.access.pin }) }).then((x) => x.json());
  assert.equal(v.result, 'denied', 'cancelled credential no longer opens');
  // slot is free again
  const av = booking.getAvailability(date, null).slots.find((s) => s.start_at === at(10));
  assert.equal(av.status, 'available');
});

test('shared booking: equal split with automatic refunds, discount, race for last space, auto-close when full', async () => {
  const host = await newCustomer('Hana', 'hana@example.com');
  const p2 = await newCustomer('Ivo', 'ivo@example.com');
  const p3 = await newCustomer('Jan', 'jan@example.com');
  const p4 = await newCustomer('Kim', 'kim@example.com');
  const p5 = await newCustomer('Lea', 'lea@example.com');

  let r = await host('POST', '/api/bookings', { start_at: at(18), type: 'shared' });
  assert.equal(r.status, 201);
  assert.equal(r.body.payment.amount_cents, 4000, 'host pays the full price up front');
  const rid = r.body.reservation.id;
  // cannot join while the host has not paid
  r = await p2('POST', `/api/bookings/${rid}/join`, {});
  assert.equal(r.status, 409);
  await host('POST', `/api/payments/${r.body ? (await host('GET', '/api/bookings/' + rid)).body.booking.my.payments[0].reference : ''}/test-complete`, {});

  // 2nd participant: €20, with WELCOME10 -> €18
  let q = await p2('POST', '/api/bookings/quote', { reservation_id: rid, code: 'WELCOME10' });
  assert.equal(q.body.quote.share_cents, 2000);
  assert.equal(q.body.quote.discount_cents, 200);
  assert.equal(q.body.quote.total_cents, 1800);
  r = await p2('POST', `/api/bookings/${rid}/join`, { code: 'WELCOME10' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await p2('POST', `/api/payments/${r.body.payment.reference}/test-complete`, {});
  await new Promise((res) => setTimeout(res, 50));
  let hostView = (await host('GET', `/api/bookings/${rid}`)).body.booking;
  assert.equal(hostView.my.paid_cents, 2000, 'host refunded €20 after the 2nd person joined');
  assert.equal(hostView.participants_count, 2);

  // 3rd: €13.33
  r = await p3('POST', `/api/bookings/${rid}/join`, {});
  assert.equal(r.body.payment.amount_cents, 1333);
  await p3('POST', `/api/payments/${r.body.payment.reference}/test-complete`, {});
  hostView = (await host('GET', `/api/bookings/${rid}`)).body.booking;
  assert.equal(hostView.my.paid_cents, 1334);
  const ivo = (await p2('GET', `/api/bookings/${rid}`)).body.booking;
  assert.equal(ivo.my.share_cents, 1333);
  assert.equal(ivo.my.paid_cents, 1200, 'discounted participant pays share minus 10%');

  // race: two customers try to take the 4th (last) place at the same time
  const [x, y] = await Promise.all([
    p4('POST', `/api/bookings/${rid}/join`, {}),
    p5('POST', `/api/bookings/${rid}/join`, {}),
  ]);
  const statuses = [x.status, y.status].sort();
  assert.deepEqual(statuses, [201, 409], 'exactly one wins the last space');
  const winner = x.status === 201 ? x : y;
  const loser = x.status === 201 ? p5 : p4;
  assert.equal(winner.body.payment.amount_cents, 1000, '4th participant pays €10');
  const winnerClient = x.status === 201 ? p4 : p5;
  await winnerClient('POST', `/api/payments/${winner.body.payment.reference}/test-complete`, {});
  r = await loser('POST', `/api/bookings/${rid}/join`, {});
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'session_full');

  // totals: everybody pays €10 (minus discount), total collected = €40 - €1 discount
  const sum = get("SELECT SUM(paid_cents) s FROM reservation_participants WHERE reservation_id=? AND status='confirmed'", rid).s;
  assert.equal(sum, 3900);
  const slot = booking.getAvailability(date, null).slots.find((s) => s.start_at === at(18));
  assert.equal(slot.status, 'full');
  // personal discount code of another user cannot be used
});

test('discount rules: personal codes, expiry, usage limit', async () => {
  const u = await newCustomer('Mia', 'mia@example.com');
  const other = await newCustomer('Noa', 'noa@example.com');
  const uid = get("SELECT id FROM users WHERE email='mia@example.com'").id;
  run(`INSERT INTO discount_codes (code, kind, value, visibility, assigned_user_id, applies_to, max_uses, active, source, created_at) VALUES ('MIA50','percent',5000,'personal',?,'all',1,1,'manual',?)`, uid, Date.now());
  run(`INSERT INTO discount_codes (code, kind, value, visibility, applies_to, valid_until, active, source, created_at) VALUES ('OLD','fixed',500,'public','all',?,1,'manual',?)`, Date.now() - 1000, Date.now());
  let r = await other('POST', '/api/bookings/quote', { start_at: at(12), type: 'private', code: 'MIA50' });
  assert.equal(r.status, 400); assert.equal(r.body.code, 'discount_not_yours');
  r = await u('POST', '/api/bookings/quote', { start_at: at(12), type: 'private', code: 'OLD' });
  assert.equal(r.body.code, 'discount_expired');
  r = await u('POST', '/api/bookings', { start_at: at(12), type: 'private', code: 'MIA50' });
  assert.equal(r.body.payment.amount_cents, 2000);
  assert.equal(r.body.payment.discount_cents, 2000);
  await u('POST', `/api/payments/${r.body.payment.reference}/test-complete`, {});
  r = await u('POST', '/api/bookings/quote', { start_at: at(13), type: 'private', code: 'MIA50' });
  assert.equal(r.body.code, 'discount_used_up');
});

test('abandoned checkout releases the slot; expired holds are cleaned up', async () => {
  const u = await newCustomer('Oli', 'oli@example.com');
  let r = await u('POST', '/api/bookings', { start_at: at(14), type: 'private' });
  await u('POST', `/api/payments/${r.body.payment.reference}/abandon`, {});
  assert.equal(booking.getAvailability(date, null).slots.find((s) => s.start_at === at(14)).status, 'available');
  r = await u('POST', '/api/bookings', { start_at: at(15), type: 'private' });
  run('UPDATE reservation_participants SET hold_expires_at=? WHERE reservation_id=?', Date.now() - 1, r.body.reservation.id);
  booking.expireHolds();
  assert.equal(booking.getAvailability(date, null).slots.find((s) => s.start_at === at(15)).status, 'available');
});

test('corporate: credits deducted, balance enforced, ELITE employee code', async () => {
  const admin = client();
  let r = await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  assert.equal(r.status, 200);
  const pk = (await admin('GET', '/api/admin/corporate/packages')).body.packages;
  const bronze = pk.find((p) => p.code === 'BRONZE'); const elite = pk.find((p) => p.code === 'ELITE');
  assert.equal(bronze.monthly_price_cents, 32000);
  const emp = await newCustomer('Pat', 'pat@corp.example');
  r = await admin('POST', '/api/admin/corporate/accounts', { name: 'Acme NV', billing_email: 'billing@corp.example', package_id: bronze.id, admin_email: 'pat@corp.example' });
  assert.equal(r.status, 201);
  const accId = r.body.id;
  const inviteMail = get("SELECT body_text FROM notifications WHERE template='corporate_invite' AND to_address='pat@corp.example' ORDER BY id DESC");
  const token = inviteMail.body_text.match(/#\/invite\/([\w-]+)/)[1];
  r = await emp('POST', '/api/auth/accept-invite', { token });
  assert.equal(r.status, 200);
  // Bronze = 2h/week: two bookings OK, third in the same week refused
  const d2 = util.addDays(date, 1);
  const s1 = util.localToUtc(d2, 9 * 60), s2 = util.localToUtc(d2, 11 * 60), s3 = util.localToUtc(d2, 13 * 60);
  r = await emp('POST', '/api/bookings', { start_at: s1, type: 'private', use_corporate: true });
  assert.equal(r.status, 201); assert.equal(r.body.confirmed, true); assert.equal(r.body.payment, null);
  if (util.weekStart(d2) === util.weekStart(util.localDate(s2))) {
    r = await emp('POST', '/api/bookings', { start_at: s2, type: 'private', use_corporate: true });
    assert.equal(r.status, 201);
    r = await emp('POST', '/api/bookings', { start_at: s3, type: 'private', use_corporate: true });
    assert.equal(r.status, 409); assert.equal(r.body.code, 'corporate_balance');
  }
  const corp = (await emp('GET', '/api/corporate/me')).body;
  assert.equal(corp.membership.role, 'admin');
  assert.ok(corp.balance.minutes_used >= 60);
  // upgrade to ELITE -> employee code with 15% appears
  r = await admin('PATCH', `/api/admin/corporate/accounts/${accId}`, { package_id: elite.id });
  const codes = (await emp('GET', '/api/me/discounts')).body.discounts;
  const ec = codes.find((c) => c.visibility === 'corporate');
  assert.ok(ec); assert.equal(ec.value, 1500);
  const outsider = await newCustomer('Rex', 'rex@example.com');
  r = await outsider('POST', '/api/bookings/quote', { start_at: at(16), type: 'private', code: ec.code });
  assert.equal(r.status, 400);
});

test('roles: customers cannot reach admin API', async () => {
  const u = await newCustomer('Sam', 'sam@example.com');
  const r = await u('GET', '/api/admin/overview');
  assert.equal(r.status, 403);
  const anon = client();
  assert.equal((await anon('GET', '/api/bookings')).status, 401);
});

test('loyalty: 3 bookings in a week issues a personal code', async () => {
  const u = await newCustomer('Tess', 'tess@example.com');
  const d = util.addDays(date, 5);
  for (const h of [7, 8, 9]) {
    const r = await u('POST', '/api/bookings', { start_at: util.localToUtc(d, h * 60), type: 'private' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await u('POST', `/api/payments/${r.body.payment.reference}/test-complete`, {});
  }
  await new Promise((res) => setTimeout(res, 100));
  const codes = (await u('GET', '/api/me/discounts')).body.discounts;
  assert.ok(codes.find((c) => c.source === 'loyalty'), 'loyalty code issued');
});

test('admin: overview, settings change applies to prices', async () => {
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  let r = await admin('GET', '/api/admin/overview');
  assert.equal(r.status, 200);
  assert.ok(r.body.total_bookings > 0);
  r = await admin('PUT', '/api/admin/settings/pricing', { hourly_price_cents: 5000, vat_rate_bp: 2100 });
  assert.equal(r.status, 200);
  const cfg = (await admin('GET', '/api/public/config')).body;
  assert.equal(cfg.slot_price_cents, 5000);
  r = await admin('PUT', '/api/admin/settings/pricing', { hourly_price_cents: 4000 });
  r = await admin('GET', '/api/admin/finance?period=month');
  assert.equal(r.status, 200);
  assert.ok(r.body.totals.all_time.gross_cents > 0);
  assert.equal(r.body.totals.all_time.gross_cents, r.body.totals.all_time.net_cents + r.body.totals.all_time.vat_cents);
});
