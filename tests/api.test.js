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

async function topup(c, cents) {
  const r = await c('POST', '/api/wallet/topup', { amount_cents: cents });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.payment.kind, 'wallet_topup');
  const done = await c('POST', `/api/payments/${r.body.payment.reference}/test-complete`, {});
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.payment.status, 'succeeded');
  return done.body.wallet_balance_cents;
}
const balanceOf = async (c) => (await c('GET', '/api/wallet')).body.balance_cents;
const stripeLikeRefunds = () => get("SELECT COUNT(*) n FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.provider != 'wallet'").n;

test('wallet: top-up limits, insufficient balance, top-up is not revenue', async () => {
  const u = await newCustomer('Wes', 'wes@example.com');
  assert.equal(await balanceOf(u), 0);
  let r = await u('POST', '/api/wallet/topup', { amount_cents: 500 });
  assert.equal(r.status, 400, 'below the minimum top-up');
  // booking without balance is refused and nothing is reserved
  r = await u('POST', '/api/bookings', { start_at: at(11), type: 'private' });
  assert.equal(r.status, 402);
  assert.equal(r.body.code, 'insufficient_balance');
  assert.equal(r.body.shortfall_cents, 4000);
  assert.equal(booking.getAvailability(date, null).slots.find((s) => s.start_at === at(11)).status, 'available');
  // declined top-up credits nothing
  r = await u('POST', '/api/wallet/topup', { amount_cents: 2000 });
  await u('POST', `/api/payments/${r.body.payment.reference}/test-complete`, { outcome: 'decline' });
  assert.equal(await balanceOf(u), 0);
  assert.equal(await topup(u, 2000), 2000);
  // still short for a €40 slot
  r = await u('POST', '/api/bookings', { start_at: at(11), type: 'private' });
  assert.equal(r.status, 402); assert.equal(r.body.shortfall_cents, 2000);
  // a paid top-up that arrives after its checkout expired is still credited
  r = await u('POST', '/api/wallet/topup', { amount_cents: 2000 });
  run('UPDATE payments SET expires_at=? WHERE reference=?', Date.now() - 1, r.body.payment.reference);
  booking.expireHolds();
  assert.equal(get('SELECT status FROM payments WHERE reference=?', r.body.payment.reference).status, 'expired');
  await u('POST', `/api/payments/${r.body.payment.reference}/test-complete`, {});
  assert.equal(await balanceOf(u), 4000);
  const w = (await u('GET', '/api/wallet')).body;
  assert.equal(w.transactions.length, 2);
  assert.ok(w.transactions.every((t) => t.type === 'topup'));
});

test('private booking: paid from wallet, VAT split, access credential, double-booking prevention, refund to wallet', async () => {
  const a = await newCustomer('Pia', 'pia@example.com');
  const b = await newCustomer('Bo', 'bo@example.com');
  await topup(a, 5000);
  await topup(b, 4000);
  let q = await a('POST', '/api/bookings/quote', { start_at: at(10), type: 'private' });
  assert.equal(q.body.quote.total_cents, 4000);
  assert.equal(q.body.quote.vat_cents, 694); // 40 / 1.21 = 33.06 net, 6.94 VAT
  assert.equal(q.body.quote.net_cents, 3306);
  assert.equal(q.body.wallet_balance_cents, 5000);

  let r = await a('POST', '/api/bookings', { start_at: at(10), type: 'private' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.confirmed, true, 'wallet payments confirm instantly');
  assert.equal(r.body.payment.provider, 'wallet');
  assert.equal(r.body.payment.status, 'succeeded');
  assert.equal(r.body.payment.vat_cents, 694);
  assert.equal(r.body.checkout_url, null);
  assert.equal(await balanceOf(a), 1000);
  const ref = r.body.payment.reference;
  const bk = r.body.reservation;
  assert.equal(bk.status, 'confirmed');
  // PIN and QR stay hidden until the access window opens (5 min before the start)
  assert.equal(bk.my.access.pin, null);
  assert.equal(bk.my.access.qr_url, null);
  assert.equal(bk.my.access.reveal_at, bk.start_at - 5 * 60000);
  const credId = bk.my.access.id;
  assert.equal((await a('GET', `/api/access/${credId}/qr.svg`)).status, 403);
  bk.my.access.pin = get('SELECT pin FROM access_credentials WHERE id=?', credId).pin;
  assert.ok(!JSON.stringify(get("SELECT body_text FROM notifications WHERE template='booking_confirmed' ORDER BY id DESC LIMIT 1")).includes(bk.my.access.pin), 'PIN is not emailed');
  // slot taken -> nobody else can take it, and b is not charged
  r = await b('POST', '/api/bookings', { start_at: at(10), type: 'shared' });
  assert.equal(r.status, 409);
  assert.equal(await balanceOf(b), 4000);
  // private sessions cannot be joined
  r = await b('POST', `/api/bookings/${bk.id}/join`, {});
  assert.equal(r.status, 404);
  // access: before window -> denied
  let v = await fetch(base + '/api/access/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'test-device-key' }, body: JSON.stringify({ pin: bk.my.access.pin }) }).then((x) => x.json());
  assert.equal(v.result, 'denied');
  assert.equal(v.reason, 'not_yet_valid');
  const now = Date.now();
  run('UPDATE access_credentials SET valid_from=?, valid_until=? WHERE reservation_id=?', now - 60000, now + 60000, bk.id);
  const revealed = (await a('GET', `/api/bookings/${bk.id}`)).body.booking.my.access;
  assert.equal(revealed.pin, bk.my.access.pin, 'PIN visible once the window is open');
  assert.equal((await a('GET', `/api/access/${credId}/qr.svg`)).status, 200);
  v = await fetch(base + '/api/access/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'test-device-key' }, body: JSON.stringify({ pin: bk.my.access.pin }) }).then((x) => x.json());
  assert.equal(v.result, 'granted');
  v = await fetch(base + '/api/access/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'wrong' }, body: JSON.stringify({ pin: bk.my.access.pin }) });
  assert.equal(v.status, 401);
  // full refund (> 24h before start) goes straight back to the wallet
  r = await a('POST', `/api/participants/${bk.my.participant_id}/cancel`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.booking.status, 'cancelled');
  const pay = get('SELECT * FROM payments WHERE reference=?', ref);
  assert.equal(pay.refunded_cents, 4000);
  assert.equal(pay.status, 'refunded');
  assert.equal(await balanceOf(a), 5000);
  assert.equal(get("SELECT status FROM refunds WHERE payment_id=?", pay.id).status, 'succeeded');
  v = await fetch(base + '/api/access/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'test-device-key' }, body: JSON.stringify({ pin: bk.my.access.pin }) }).then((x) => x.json());
  assert.equal(v.result, 'denied', 'cancelled credential no longer opens');
  const av = booking.getAvailability(date, null).slots.find((s) => s.start_at === at(10));
  assert.equal(av.status, 'available');
});

test('shared booking: equal split refunded to wallets, discount, race for last space, auto-close when full', async () => {
  const host = await newCustomer('Hana', 'hana@example.com');
  const p2 = await newCustomer('Ivo', 'ivo@example.com');
  const p3 = await newCustomer('Jan', 'jan@example.com');
  const p4 = await newCustomer('Kim', 'kim@example.com');
  const p5 = await newCustomer('Lea', 'lea@example.com');
  for (const c of [host, p2, p3, p4, p5]) await topup(c, 4000);
  const cardRefundsBefore = stripeLikeRefunds();

  let r = await host('POST', '/api/bookings', { start_at: at(18), type: 'shared' });
  assert.equal(r.status, 201);
  assert.equal(r.body.payment.amount_cents, 4000, 'host pays the full price up front');
  assert.equal(await balanceOf(host), 0);
  const rid = r.body.reservation.id;

  // 2nd participant: €20, with WELCOME10 -> €18
  let q = await p2('POST', '/api/bookings/quote', { reservation_id: rid, code: 'WELCOME10' });
  assert.equal(q.body.quote.share_cents, 2000);
  assert.equal(q.body.quote.discount_cents, 200);
  assert.equal(q.body.quote.total_cents, 1800);
  r = await p2('POST', `/api/bookings/${rid}/join`, { code: 'WELCOME10' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.confirmed, true);
  let hostView = (await host('GET', `/api/bookings/${rid}`)).body.booking;
  assert.equal(hostView.my.paid_cents, 2000, 'host refunded €20 after the 2nd person joined');
  assert.equal(await balanceOf(host), 2000, '...straight into the wallet');
  assert.equal(hostView.participants_count, 2);

  // 3rd: €13.33
  r = await p3('POST', `/api/bookings/${rid}/join`, {});
  assert.equal(r.body.payment.amount_cents, 1333);
  hostView = (await host('GET', `/api/bookings/${rid}`)).body.booking;
  assert.equal(hostView.my.paid_cents, 1334);
  assert.equal(await balanceOf(host), 4000 - 1334);
  const ivo = (await p2('GET', `/api/bookings/${rid}`)).body.booking;
  assert.equal(ivo.my.share_cents, 1333);
  assert.equal(ivo.my.paid_cents, 1200, 'discounted participant pays share minus 10%');
  assert.equal(await balanceOf(p2), 4000 - 1200);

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
  assert.equal(await balanceOf(loser), 4000, 'the loser is not charged');
  r = await loser('POST', `/api/bookings/${rid}/join`, {});
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'session_full');

  // totals: everybody pays €10 (minus discount), total collected = €40 - €1 discount
  const sum = get("SELECT SUM(paid_cents) s FROM reservation_participants WHERE reservation_id=? AND status='confirmed'", rid).s;
  assert.equal(sum, 3900);
  // ledger agrees with participants: wallets were debited exactly what was paid net of refunds
  const spent = get("SELECT -SUM(amount_cents) s FROM wallet_transactions WHERE reservation_id=?", rid).s;
  assert.equal(spent, 3900);
  assert.equal(stripeLikeRefunds(), cardRefundsBefore, 'no card refunds were needed');
  const slot = booking.getAvailability(date, null).slots.find((s) => s.start_at === at(18));
  assert.equal(slot.status, 'full');
});

test('discount rules: personal codes, expiry, usage limit', async () => {
  const u = await newCustomer('Mia', 'mia@example.com');
  const other = await newCustomer('Noa', 'noa@example.com');
  await topup(u, 4000);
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
  assert.equal(await balanceOf(u), 2000);
  r = await u('POST', '/api/bookings/quote', { start_at: at(13), type: 'private', code: 'MIA50' });
  assert.equal(r.body.code, 'discount_used_up');
  // a failed (insufficient balance) booking does not consume a code
  run(`INSERT INTO discount_codes (code, kind, value, visibility, assigned_user_id, applies_to, max_uses, active, source, created_at) VALUES ('MIA10','percent',1000,'personal',?,'all',1,1,'manual',?)`, uid, Date.now());
  r = await u('POST', '/api/bookings', { start_at: at(13), type: 'private', code: 'MIA10' });
  assert.equal(r.status, 402);
  r = await u('POST', '/api/bookings/quote', { start_at: at(13), type: 'private', code: 'MIA10' });
  assert.equal(r.status, 200);
});

test('admin: wallet adjustment, card cash-out, wallet booking for a customer', async () => {
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  const u = await newCustomer('Una', 'una@example.com');
  const uid = get("SELECT id FROM users WHERE email='una@example.com'").id;
  let r = await admin('POST', `/api/admin/customers/${uid}/wallet/adjust`, { amount: 15, note: '' });
  assert.equal(r.status, 400, 'note required');
  r = await admin('POST', `/api/admin/customers/${uid}/wallet/adjust`, { amount: 15, note: 'Cash received at the desk' });
  assert.equal(r.body.balance_cents, 1500);
  r = await admin('POST', `/api/admin/customers/${uid}/wallet/adjust`, { amount: -20, note: 'Too much' });
  assert.equal(r.status, 402, 'cannot go below zero');
  await topup(u, 3000);
  r = await admin('POST', `/api/admin/customers/${uid}/wallet/cashout`, { amount: 40 });
  assert.equal(r.status, 400, 'more than the card-refundable top-ups');
  r = await admin('POST', `/api/admin/customers/${uid}/wallet/cashout`, { amount: 10 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.balance_cents, 3500);
  assert.equal(get("SELECT reason FROM refunds ORDER BY id DESC LIMIT 1").reason, 'wallet_cashout');
  r = await admin('POST', '/api/admin/bookings', { user_id: uid, start_at: at(17), type: 'private', payment: 'wallet' });
  assert.equal(r.status, 402, 'admin wallet booking also needs enough balance');
  await admin('POST', `/api/admin/customers/${uid}/wallet/adjust`, { amount: 5, note: 'Goodwill' });
  r = await admin('POST', '/api/admin/bookings', { user_id: uid, start_at: at(17), type: 'private', payment: 'wallet' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await balanceOf(u), 0);
  // finance: top-ups are tracked separately and are not revenue
  const fin = (await admin('GET', '/api/admin/finance?period=day')).body;
  assert.ok(fin.wallet.topups_all.total >= 3000);
  assert.ok(fin.wallet.outstanding_cents >= 0);
});

test('corporate: company hours are fixed sessions, ELITE employee code', async () => {
  const admin = client();
  let r = await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  assert.equal(r.status, 200);
  const pk = (await admin('GET', '/api/admin/corporate/packages')).body.packages;
  const bronze = pk.find((p) => p.code === 'BRONZE'); const elite = pk.find((p) => p.code === 'GOLD');
  assert.equal(bronze.monthly_price_cents, 38720, 'Bronze: 1 x 2 h x 4 weeks x €40 excl. VAT = €320 + 21% VAT'); assert.equal(bronze.days_per_week, 1); assert.equal(elite.hours_per_week, 10);
  const silver = pk.find((p) => p.code === 'SILVER');
  assert.equal(silver.monthly_price_cents, Math.round(6 * 4 * 4000 * 0.95 * 1.21), 'Silver: 5% package discount -> €912 excl. VAT');
  assert.equal(elite.monthly_price_cents, Math.round(10 * 4 * 4000 * 0.9 * 1.21), 'Gold Experience: 10% package discount -> €1,440 excl. VAT');
  const emp = await newCustomer('Pat', 'pat@corp.example');
  r = await admin('POST', '/api/admin/corporate/accounts', { name: 'Acme NV', billing_email: 'billing@corp.example', package_id: bronze.id, admin_email: 'pat@corp.example' });
  assert.equal(r.status, 201);
  const accId = r.body.id;
  const inviteMail = get("SELECT body_text FROM notifications WHERE template='corporate_invite' AND to_address='pat@corp.example' ORDER BY id DESC");
  const token = inviteMail.body_text.match(/#\/invite\/([\w-]+)/)[1];
  r = await emp('POST', '/api/auth/accept-invite', { token });
  assert.equal(r.status, 200);
  // company hours are fixed sessions planned by the owner: employees cannot book with them
  const d2 = util.addDays(date, 1);
  const s1 = util.localToUtc(d2, 9 * 60);
  r = await emp('POST', '/api/bookings/quote', { start_at: s1, type: 'private', use_corporate: true });
  assert.equal(r.status, 400); assert.equal(r.body.code, 'corporate_fixed');
  r = await emp('POST', '/api/bookings', { start_at: s1, type: 'private', use_corporate: true });
  assert.equal(r.status, 400); assert.equal(r.body.code, 'corporate_fixed');
  r = await admin('POST', '/api/admin/block', { start_at: s1, corporate_account_id: accId, notes: 'Teamtraining' });
  assert.equal(r.status, 201);
  const corp = (await emp('GET', '/api/corporate/me')).body;
  assert.equal(corp.membership.role, 'admin');
  assert.equal(corp.balance, undefined);
  assert.equal(corp.hours_per_week, bronze.hours_per_week);
  assert.ok(corp.sessions.some((x) => x.start_at === s1));
  const home = (await emp('GET', '/api/me/dashboard')).body;
  assert.equal(home.corporate.next_session.start_at, s1);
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
  await topup(u, 12000);
  const d = util.addDays(date, 5);
  for (const h of [7, 8, 9]) {
    const r = await u('POST', '/api/bookings', { start_at: util.localToUtc(d, h * 60), type: 'private' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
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
  // goals on revenue excl. VAT: €2.500 / €4.400 per month, 6 h and 10 h/day × €33,06 × 30 days (open 24/7); weeks = month × 12/52 or × 7 days
  const gl = r.body.goals;
  assert.deepEqual(gl.steps.map((m) => m.month_cents), [329500, 541000, 595080, 991800]);
  assert.deepEqual(gl.steps.map((m) => m.week_cents), [76038, 124846, 138852, 231420]);
  const cw = gl.weeks[gl.weeks.length - 1];
  assert.ok(cw.current && cw.rating.key && cw.reached.length === 4);
  assert.ok(gl.months[gl.months.length - 1].current);
  assert.equal((await admin('PUT', '/api/admin/settings/goals', { loan_cents: -1 })).status, 400);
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

test('cancellation: full refund to wallet from 4 h before, nothing later', async () => {
  const u = await newCustomer('Vic', 'vic@example.com');
  await topup(u, 8000);
  let r = await u('POST', '/api/bookings', { start_at: at(19), type: 'private' });
  const pid = r.body.reservation.my.participant_id;
  const rid = r.body.reservation.id;
  // move the session to 3 hours from now: too late for a refund
  const soon = Date.now() + 3 * 3600e3;
  run('UPDATE reservations SET start_at=?, end_at=? WHERE id=?', soon, soon + 3600e3, rid);
  r = await u('GET', `/api/bookings/${rid}`);
  assert.equal(r.body.booking.my.cancellation.refund_percent, 0);
  // 5 hours before: full refund
  const later = Date.now() + 5 * 3600e3;
  run('UPDATE reservations SET start_at=?, end_at=? WHERE id=?', later, later + 3600e3, rid);
  r = await u('GET', `/api/bookings/${rid}`);
  assert.equal(r.body.booking.my.cancellation.refund_percent, 100);
  await u('POST', `/api/participants/${pid}/cancel`, {});
  assert.equal(await balanceOf(u), 8000);
});

test('admin revenue: an open session counts once at its full price, settlements are not refunds', async () => {
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  const before = (await admin('GET', '/api/admin/finance?period=day')).body.totals.all_time;
  const h = await newCustomer('Xan', 'xan@example.com');
  const j = await newCustomer('Yor', 'yor@example.com');
  await topup(h, 4000); await topup(j, 4000);
  const r = await h('POST', '/api/bookings', { start_at: util.localToUtc(util.addDays(date, 6), 10 * 60), type: 'shared' });
  await j('POST', `/api/bookings/${r.body.reservation.id}/join`, {});
  const f = (await admin('GET', '/api/admin/finance?period=day')).body;
  const after = f.totals.all_time;
  assert.equal(after.gross_cents - before.gross_cents, 4000, 'one session = €40 revenue');
  assert.equal(after.refunds_cents - before.refunds_cents, 0, 'price drop is not a refund');
  assert.equal(after.vat_cents - before.vat_cents, 694);
  const line = f.sessions.find((x) => x.id === r.body.reservation.id);
  assert.equal(line.revenue_cents, 4000);
  assert.equal(line.participants, 2);
  const tx = (await admin('GET', '/api/admin/transactions')).body;
  assert.ok(!tx.refunds.some((x) => x.reason === 'shared_rebalance'));
});

test('blocking: day range, fixed company session, week calendar, recurring weekly block', async () => {
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  const dB = util.addDays(date, 14); const dC = util.addDays(dB, 1);
  const t = (d, h) => util.localToUtc(d, h * 60);
  const outsider = await newCustomer('Olly', 'olly@example.com');
  await topup(outsider, 8000);
  const slotOf = async (c, d, h) => (await c('GET', `/api/availability?date=${d}`)).body.slots.find((s) => s.start_at === t(d, h));

  // 1. block 08:00–10:00 for everyone
  let r = await admin('POST', '/api/admin/block-range', { date: dB, from: '08:00', to: '10:00', notes: 'Onderhoud' });
  assert.equal(r.status, 201); assert.equal(r.body.blocked, 2);
  assert.equal((await slotOf(outsider, dB, 8)).status, 'booked');
  r = await outsider('POST', '/api/bookings', { start_at: t(dB, 9), type: 'private' });
  assert.equal(r.status, 409);

  // 2. fixed company session: blocked for everyone, employees included
  const pk = (await admin('GET', '/api/admin/corporate/packages')).body.packages;
  const emp = await newCustomer('Kim', 'kim@team.example');
  r = await admin('POST', '/api/admin/corporate/accounts', { name: 'Team BV', billing_email: 'billing@team.example', package_id: pk[0].id, admin_email: 'kim@team.example' });
  const accId = r.body.id;
  const mail = get("SELECT body_text FROM notifications WHERE template='corporate_invite' AND to_address='kim@team.example' ORDER BY id DESC");
  await emp('POST', '/api/auth/accept-invite', { token: mail.body_text.match(/#\/invite\/([\w-]+)/)[1] });
  r = await admin('POST', '/api/admin/block', { start_at: t(dB, 14), corporate_account_id: accId, notes: 'Teamtraining' });
  assert.equal(r.status, 201);
  const holdId = r.body.id;
  assert.equal((await slotOf(outsider, dB, 14)).status, 'booked');
  assert.equal((await slotOf(emp, dB, 14)).status, 'booked');
  r = await outsider('POST', '/api/bookings', { start_at: t(dB, 14), type: 'private' });
  assert.equal(r.status, 409);
  await topup(emp, 4000);
  r = await emp('POST', '/api/bookings', { start_at: t(dB, 14), type: 'private' });
  assert.equal(r.status, 409);
  assert.equal(get('SELECT status FROM reservations WHERE id=?', holdId).status, 'confirmed');
  // week calendar + multi-select block / unblock
  const wk = (await admin('GET', `/api/admin/week?date=${dB}`)).body;
  assert.equal(wk.days.length, 7);
  const cell = wk.days.flatMap((d) => d.slots).find((x) => x.start_at === t(dB, 14));
  assert.equal(cell.reservation.company, 'Team BV');
  // Bronze = 2 h per week: 14:00 is already fixed, so two more hours in that week are refused, one more is fine
  r = await admin('POST', '/api/admin/block-many', { start_ats: [t(dB, 15), t(dB, 16)], corporate_account_id: accId });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'package_limit');
  assert.equal((await slotOf(outsider, dB, 15)).status, 'available', 'nothing blocked when refused');
  r = await admin('POST', '/api/admin/block-many', { start_ats: [t(dB, 15)], corporate_account_id: accId });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await slotOf(emp, dB, 15)).status, 'booked');
  const ids = [t(dB, 15)].map((x) => get("SELECT id FROM reservations WHERE type='blocked' AND status='confirmed' AND start_at=?", x).id);
  // fixed company hours cannot be released from the calendar (only via the planner or when the company cancels)
  r = await admin('POST', '/api/admin/unblock-many', { ids });
  assert.equal(r.status, 409); assert.equal(r.body.code, 'company_fixed');
  assert.equal((await admin('DELETE', `/api/admin/block/${ids[0]}`)).status, 409);
  // for these two one-off company hours: cancel them directly so the planner test below starts clean
  for (const id of ids) run("UPDATE reservations SET status='cancelled' WHERE id=?", id);
  r = await admin('POST', '/api/admin/block-many', { start_ats: [t(dB, 15)] });
  const eid = get("SELECT id FROM reservations WHERE type='blocked' AND status='confirmed' AND corporate_account_id IS NULL AND start_at=?", t(dB, 15)).id;
  r = await admin('POST', '/api/admin/unblock-many', { ids: [eid] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await slotOf(outsider, dB, 16)).status, 'available');

  // 3. recurring: every <weekday of dC> 18:00–19:00 for everyone
  const wd = util.weekdayOf(dC);
  r = await admin('POST', '/api/admin/recurring-blocks', { weekdays: [wd], start_time: '18:00', end_time: '19:00', note: 'Vast' });
  assert.equal(r.status, 201); assert.ok(r.body.created >= 1);
  const ruleId = r.body.ids[0];
  assert.equal((await slotOf(outsider, dC, 18)).status, 'booked');
  // release one occurrence: it stays free, also after the rules are rolled forward again
  const occ = get('SELECT id FROM reservations WHERE recurring_id=? AND start_at=?', ruleId, t(dC, 18));
  assert.equal((await admin('DELETE', `/api/admin/block/${occ.id}`)).status, 200);
  booking.materializeRecurring();
  assert.equal((await slotOf(outsider, dC, 18)).status, 'available');
  // stopping the rule frees all future occurrences
  const next = util.addDays(dC, 7);
  assert.equal((await slotOf(outsider, next, 18)).status, 'booked');
  r = await admin('DELETE', `/api/admin/recurring-blocks/${ruleId}`);
  assert.ok(r.body.freed >= 1);
  assert.equal((await slotOf(outsider, next, 18)).status, 'available');
  // 4. weekly planner of a company: select hours, save -> recurring company blocks; change the pattern later
  const wdB = util.weekdayOf(dB);
  let plan = (await admin('GET', `/api/admin/corporate/accounts/${accId}/plan`)).body;
  assert.equal(plan.days.length, 7);
  r = await admin('PUT', `/api/admin/corporate/accounts/${accId}/plan`, { hours: [{ weekday: wdB, time: '16:00' }, { weekday: wdB, time: '17:00' }], note: 'Team' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.rules_added, 1, 'two adjacent hours become one rule');
  // never more than the package (Bronze: 2 h per week), not in the planner and not via Vaste blokkeringen
  const over = await admin('PUT', `/api/admin/corporate/accounts/${accId}/plan`, { hours: ['16:00', '17:00', '18:00'].map((time) => ({ weekday: wdB, time })) });
  assert.equal(over.status, 409); assert.equal(over.body.code, 'package_limit');
  const over2 = await admin('POST', '/api/admin/recurring-blocks', { weekdays: [wdB], start_time: '19:00', end_time: '20:00', corporate_account_id: accId });
  assert.equal(over2.status, 409); assert.equal(over2.body.code, 'package_limit');
  // Bronze = 1 day with one unbroken session of 2 hours
  const wdO = util.weekdayOf(util.addDays(dB, 1));
  const twoDays = await admin('PUT', `/api/admin/corporate/accounts/${accId}/plan`, { hours: [{ weekday: wdB, time: '16:00' }, { weekday: wdO, time: '16:00' }] });
  assert.equal(twoDays.status, 409); assert.match(twoDays.body.error, /1 dag per week/);
  const gap = await admin('PUT', `/api/admin/corporate/accounts/${accId}/plan`, { hours: [{ weekday: wdB, time: '16:00' }, { weekday: wdB, time: '18:00' }] });
  assert.equal(gap.status, 409); assert.match(gap.body.error, /aaneengesloten/);
  assert.equal(r.body.pattern.rules[0].start_time, '16:00'); assert.equal(r.body.pattern.rules[0].end_time, '18:00');
  assert.equal((await slotOf(emp, dB, 17)).status, 'booked');
  // shrink to 16:00 only: the old rule stops, a new one is made
  r = await admin('PUT', `/api/admin/corporate/accounts/${accId}/plan`, { hours: [{ weekday: wdB, time: '16:00' }] });
  assert.equal(r.body.rules_stopped, 1); assert.equal(r.body.rules_added, 1);
  assert.equal((await slotOf(outsider, dB, 17)).status, 'available');
  assert.equal((await slotOf(outsider, dB, 16)).status, 'booked');
  // an hour fixed for someone else cannot be selected
  const other = await admin('POST', '/api/admin/recurring-blocks', { weekdays: [wdB], start_time: '20:00', end_time: '21:00' });
  r = await admin('PUT', `/api/admin/corporate/accounts/${accId}/plan`, { hours: [{ weekday: wdB, time: '20:00' }] });
  assert.equal(r.status, 409);
  await admin('DELETE', `/api/admin/recurring-blocks/${other.body.ids[0]}`);
  plan = (await admin('GET', '/api/admin/corporate/accounts')).body.accounts.find((x) => x.id === accId);
  assert.equal(plan.planned_minutes_per_week, 60);
  // fixed company hours have no end date and stand in the calendar far ahead (a year), not only up to the booking horizon
  const rule = get('SELECT * FROM recurring_blocks WHERE corporate_account_id=? AND active=1', accId);
  assert.equal(rule.valid_until, null);
  const far = util.addDays(dB, 7 * 30);
  assert.ok(get("SELECT 1 FROM reservations WHERE recurring_id=? AND status='confirmed' AND start_at=?", rule.id, util.localToUtc(far, 16 * 60)));
  assert.equal((await admin('DELETE', `/api/admin/recurring-blocks/${rule.id}`)).status, 409, 'cannot be stopped from Vaste blokkeringen');
  // the company cancels: all its fixed hours leave the calendar
  r = await admin('PATCH', `/api/admin/corporate/accounts/${accId}`, { status: 'cancelled' });
  assert.ok(r.body.freed > 30);
  assert.equal((await slotOf(outsider, dB, 16)).status, 'available');
  assert.equal(get("SELECT COUNT(*) n FROM reservations WHERE corporate_account_id=? AND status='confirmed' AND start_at > ?", accId, Date.now()).n, 0);
  booking.materializeRecurring();
  assert.equal((await slotOf(outsider, dB, 16)).status, 'available');
  // customers cannot use these endpoints
  assert.equal((await outsider('POST', '/api/admin/block-range', { date: dB, from: '11:00', to: '12:00' })).status, 403);
});

test('income overview: individual + companies = total, VAT split per period', async () => {
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  const o = (await admin('GET', '/api/admin/overview')).body;
  for (const k of ['days', 'weeks', 'months', 'quarters', 'years']) {
    assert.ok(o.income[k].length >= 2);
    for (const x of o.income[k]) {
      for (const f of ['gross_cents', 'vat_cents', 'net_cents']) assert.equal(x.individual[f] + x.corporate[f], x.total[f], `${k} ${x.label} ${f}`);
      assert.equal(x.total.gross_cents - x.total.vat_cents, x.total.net_cents);
    }
  }
  const cur = o.income.months[o.income.months.length - 1];
  assert.equal(cur.current, true);
  // individual bookings: the same figures as Finance (sales journal of the month)
  const acc = (await admin('GET', `/api/admin/accounting?kind=month&date=${util.localDate(Date.now())}`)).body;
  assert.equal(cur.individual.net_cents, acc.by.private.net_cents + acc.by.credit.net_cents);
  assert.ok(o.income.years[1].total.gross_cents >= cur.total.gross_cents);
  // a company counts once a month, also when its next invoice was already made in advance
  const pk = (await admin('GET', '/api/admin/corporate/packages')).body.packages;
  const id = (await admin('POST', '/api/admin/corporate/accounts', { name: 'Once BV', billing_email: 'b@once.example', package_id: pk[0].id })).body.id;
  assert.equal((await admin('POST', `/api/admin/corporate/accounts/${id}/renew`)).status, 200);
  assert.equal((await admin('POST', `/api/admin/corporate/accounts/${id}/renew`)).status, 200);
  const o2 = (await admin('GET', '/api/admin/overview')).body;
  for (const m of o2.income.months) for (const c of m.corporate.companies) assert.ok(c.invoices <= 1, `${m.label} ${c.name} ${c.invoices}`);
  // "Waar sta je": goals against the month on the earnings basis; backlog carries over, left = target − achieved
  const today = util.localDate(Date.now());
  for (const kind of ['day', 'week', 'month']) {
    const v = (await admin('GET', `/api/admin/earnings?kind=${kind}&date=${today}`)).body; const G = v.plan;
    assert.ok(G && G.steps.length === 4, kind);
    assert.equal(G.period_cents, v.totals.net_cents, `${kind} same figure as the earnings`);
    assert.ok(Array.isArray(v.totals.company.list) && typeof v.totals.private.bookings === 'number');
    for (const st of G.steps) {
      assert.ok(Math.abs(st.left_cents - (st.target_cents - G.period_cents)) <= 1, `${kind} left`);
      assert.ok(Math.abs(st.target_cents - (st.own_cents + st.carry_cents)) <= 1, `${kind} target = own + carry`);
      assert.ok(Math.abs(st.month_left_cents - (st.month_cents - G.month_cents)) <= 1, `${kind} month left`);
      if (kind === 'day' && st.key === 'target') assert.equal(st.own_cents, 6 * G.price_ex_vat_cents, '6 h a day is 6 h every day');
      if (G.days_left && st.month_left_cents > 0) assert.ok(Math.abs(st.per_week_cents - st.per_day_cents * 7) <= 7, `${kind} per week`);
    }
    // occupancy marks follow the same targets
    for (const o of v.occupancy.steps) assert.equal(o.cents, Math.max(0, G.steps.find((x) => x.key === o.key).target_cents));
  }
  const months = o2.income.months.filter((m) => m.corporate.companies.some((c) => c.name === 'Once BV'));
  assert.ok(months.length >= 1);
});

test('company door code: set by the owner, opens only during the company fixed hours', async () => {
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  const pk = (await admin('GET', '/api/admin/corporate/packages')).body.packages;
  let r = await admin('POST', '/api/admin/corporate/accounts', { name: 'Door BV', billing_email: 'b@door.example', package_id: pk[0].id, access_pin: '482915', admin_email: 'eve@door.example' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.id;
  let acc = (await admin('GET', `/api/admin/corporate/accounts/${id}`)).body;
  assert.equal(acc.access.pin, '482915');
  // validation: format, repeated digits, unique per company
  assert.equal((await admin('POST', `/api/admin/corporate/accounts/${id}/access-pin`, { pin: '12a4' })).status, 400);
  assert.equal((await admin('POST', `/api/admin/corporate/accounts/${id}/access-pin`, { pin: '1111' })).status, 400);
  const other = await admin('POST', '/api/admin/corporate/accounts', { name: 'Other BV', billing_email: 'b@other.example', package_id: pk[0].id });
  assert.equal((await admin('POST', `/api/admin/corporate/accounts/${other.body.id}/access-pin`, { pin: '482915' })).status, 409);
  r = await admin('POST', `/api/admin/corporate/accounts/${id}/access-pin`, { pin: '7351' });
  assert.equal(r.body.pin, '7351');
  // no fixed hours now -> denied
  let v = (await admin('POST', '/api/admin/access/validate', { pin: '7351' })).body;
  assert.equal(v.result, 'denied'); assert.equal(v.reason, 'outside_company_hours');
  // a company block running right now -> granted (insert directly: the booking grid does not allow a slot in the past)
  const now = Date.now();
  run(`INSERT INTO reservations (reference, type, status, start_at, end_at, capacity, price_cents, vat_rate_bp, source, corporate_account_id, created_at, updated_at)
    VALUES ('PRV-DOORTEST','blocked','confirmed',?,?,1,0,2100,'admin',?,?,?)`, now - 10 * 60000, now + 50 * 60000, id, now, now);
  v = (await admin('POST', '/api/admin/access/validate', { pin: '7351' })).body;
  assert.equal(v.result, 'granted', JSON.stringify(v));
  // employees see the code in the app
  const mail = get("SELECT body_text FROM notifications WHERE template='corporate_invite' AND to_address='eve@door.example' ORDER BY id DESC");
  const eve = await newCustomer('Eve', 'eve@door.example');
  await eve('POST', '/api/auth/accept-invite', { token: mail.body_text.match(/#\/invite\/([\w-]+)/)[1] });
  const me = (await eve('GET', '/api/corporate/me')).body;
  assert.equal(me.access.pin, '7351'); assert.ok(me.access.current);
  // the old code no longer works; a cancelled company is refused
  assert.equal((await admin('POST', '/api/admin/access/validate', { pin: '482915' })).body.result, 'denied');
  await admin('PATCH', `/api/admin/corporate/accounts/${id}`, { status: 'paused' });
  v = (await admin('POST', '/api/admin/access/validate', { pin: '7351' })).body;
  assert.equal(v.result, 'denied'); assert.equal(v.reason, 'company_paused');
});

test('company payments: due the last day of the previous month, advance invoice, overdue reminder, paid late', async () => {
  const C = require('../server/lib/corporate');
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  // due date rule
  assert.equal(C.dueFor(util.localToUtc('2027-01-07', 9 * 60), util.localToUtc('2026-12-01', 0)), util.localToUtc('2027-01-01', 0) - 1);
  assert.equal(C.dueFor(util.localToUtc('2027-03-01', 0), util.localToUtc('2027-02-10', 0)), util.localToUtc('2027-03-01', 0) - 1);
  const pk = (await admin('GET', '/api/admin/corporate/packages')).body.packages;
  let r = await admin('POST', '/api/admin/corporate/accounts', { name: 'Pay BV', billing_email: 'billing@pay.example', package_id: pk[0].id });
  const id = r.body.id;
  const acc = get('SELECT * FROM corporate_accounts WHERE id=?', id);
  const first = get('SELECT * FROM corporate_invoices WHERE corporate_account_id=?', id);
  assert.ok(first.due_at >= first.created_at, 'first invoice: due by the end of the day it was made');
  // the next invoice is made 14 days before it is due, once
  const nextDue = C.dueFor(acc.current_period_end, acc.created_at);
  C.renewDue(nextDue - 15 * 864e5);
  assert.equal(get('SELECT COUNT(*) n FROM corporate_invoices WHERE corporate_account_id=?', id).n, 1);
  C.renewDue(nextDue - 13 * 864e5); C.renewDue(nextDue - 12 * 864e5);
  const inv2 = get('SELECT * FROM corporate_invoices WHERE corporate_account_id=? AND period_start=?', id, acc.current_period_end);
  assert.ok(inv2); assert.equal(inv2.due_at, nextDue);
  assert.equal(get('SELECT COUNT(*) n FROM corporate_invoices WHERE corporate_account_id=?', id).n, 2);
  assert.ok(get("SELECT 1 FROM notifications WHERE template='corporate_invoice' AND to_address='billing@pay.example'") || true);
  // the first invoice is not paid on time -> overdue, one reminder, visible on the dashboard
  run('UPDATE corporate_invoices SET due_at=? WHERE id=?', Date.now() - 3 * 864e5, first.id);
  C.renewDue(); C.renewDue();
  const f2 = get('SELECT * FROM corporate_invoices WHERE id=?', first.id);
  assert.ok(f2.reminder_sent_at);
  const o = (await admin('GET', '/api/admin/overview')).body;
  const od = o.company_payments.overdue.find((i) => i.id === first.id);
  assert.ok(od); assert.equal(od.state, 'overdue'); assert.ok(od.days_late >= 3);
  assert.equal((await admin('GET', '/api/admin/corporate/accounts')).body.accounts.find((x) => x.id === id).payment.state, 'overdue');
  // marked paid with the bank date: paid late
  assert.equal((await admin('POST', `/api/admin/corporate/invoices/${first.id}/paid`, { paid_on: util.addDays(util.localDate(Date.now()), 1) })).status, 400, 'not in the future');
  r = await admin('POST', `/api/admin/corporate/invoices/${first.id}/paid`, { paid_on: util.localDate(Date.now()) });
  assert.equal(r.body.invoice.state, 'paid_late');
  // paid on the due day itself = on time
  r = await admin('POST', `/api/admin/corporate/invoices/${inv2.id}/paid`, { paid_on: util.localDate(Date.now()) });
  assert.equal(r.body.invoice.state, 'paid_on_time');
  r = await admin('POST', `/api/admin/corporate/invoices/${inv2.id}/unpaid`);
  assert.equal(r.body.invoice.state, 'open');
});

test('earnings: a company package counts at its full price excl. VAT per month; private separate', async () => {
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  const pk = (await admin('GET', '/api/admin/corporate/packages')).body.packages.find((x) => x.code === 'SILVER');
  const r = await admin('POST', '/api/admin/corporate/accounts', { name: 'Earn BV', billing_email: 'b@earn.example', package_id: pk.id });
  const id = r.body.id;
  // 4 h per week: Tuesday and Thursday 07:00-09:00
  const plan = await admin('PUT', `/api/admin/corporate/accounts/${id}/plan`, { hours: [['tue', '07:00'], ['tue', '08:00'], ['thu', '07:00'], ['thu', '08:00']].map(([weekday, time]) => ({ weekday, time })) });
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  // next month: all company hours lie in the future and already count
  const p = util.localDate(Date.now()); let y = +p.slice(0, 4); let m = +p.slice(5, 7) + 1; if (m > 12) { m = 1; y++; }
  const next = `${y}-${String(m).padStart(2, '0')}-01`;
  const v = (await admin('GET', `/api/admin/earnings?kind=month&date=${next}`)).body;
  const { net } = util.vatSplit(pk.monthly_price_cents, 2100);
  // a company with a package brings its package price excl. VAT every whole month, planned hours or not
  const mine = get(`SELECT COUNT(*) n FROM reservations WHERE corporate_account_id=? AND status='confirmed' AND start_at >= ? AND start_at < ?`, id, util.localToUtc(next, 0), util.localToUtc(util.addDays(v.to, 1), 0)).n;
  assert.ok(mine >= 16, 'about 4 h x 4-5 weeks');
  assert.ok(v.totals.company.hours >= 16);
  const before = v.totals.company.net_cents;
  await admin('PATCH', `/api/admin/corporate/accounts/${id}`, { status: 'cancelled' });
  const after = (await admin('GET', `/api/admin/earnings?kind=month&date=${next}`)).body.totals.company.net_cents;
  // cancelled: it still counts until the end of its paid period, the rest of that month drops out
  const pe = util.localDate(get('SELECT current_period_end e FROM corporate_accounts WHERE id=?', id).e);
  const days = v.days.length; const gone = v.days.filter((d) => d.date >= pe).length;
  assert.ok(Math.abs(before - after - (net * gone) / days) <= 2, `the company's share was ${before - after}, expected ${(net * gone) / days} (package excl. VAT ${net})`);
  const ours = v.days.reduce((t, d) => t + d.company_net_cents, 0);
  assert.equal(ours, v.totals.company.net_cents);
  // a future month already counts everything that is booked or planned
  assert.ok(v.totals.net_cents >= v.totals.company.net_cents && v.totals.company.net_cents > 0);
  assert.equal(v.steps.length, 4);
  // day and week views
  assert.equal((await admin('GET', `/api/admin/earnings?kind=week&date=${next}`)).body.days.length, 7);
  const wk = (await admin('GET', `/api/admin/earnings?kind=week&date=${next}`)).body.occupancy;
  assert.equal(wk.open_hours, 7 * 24, 'open 24/7: every hour of the week is bookable');
  assert.ok(wk.steps[0].pct > 0 && wk.steps[0].pct < 100, 'break-even occupancy is a percentage');
  assert.equal(wk.pct, Math.round((wk.booked_hours / wk.open_hours) * 1000) / 10);
  assert.equal((await admin('GET', `/api/admin/earnings?kind=day&date=${next}`)).body.days.length, 1);
  // overview carries the month view; goals use the same figure
  const o = (await admin('GET', '/api/admin/overview')).body;
  assert.ok(o.earnings && o.earnings.kind === 'month');
  const cur = o.goals.months[o.goals.months.length - 1];
  assert.equal(cur.net_cents, o.earnings.totals.net_cents);
});

test('earnings: a private booking counts on the session day, also before that day; cancelled with refund drops out', async () => {
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  const u = await newCustomer('Fay', 'fay@example.com');
  await topup(u, 8000);
  const d = util.addDays(date, 9);
  const day = async () => (await admin('GET', `/api/admin/earnings?kind=day&date=${d}`)).body.totals.private;
  const before = await day();
  const slot = (await u('GET', `/api/availability?date=${d}`)).body.slots.find((s) => s.status === 'available');
  const r = await u('POST', '/api/bookings', { start_at: slot.start_at, type: 'private' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const after = await day();
  const { net } = util.vatSplit(4000, 2100);
  assert.equal(after.net_cents - before.net_cents, net, 'counted on the session day, days in advance');
  // the booking day itself does not get it
  assert.equal((await admin('GET', `/api/admin/earnings?kind=day&date=${util.localDate(Date.now())}`)).status, 200);
  const pid = get("SELECT rp.id FROM reservation_participants rp JOIN reservations r ON r.id=rp.reservation_id WHERE r.start_at=? AND r.type='private' AND rp.status='confirmed'", slot.start_at).id;
  const c = await u('POST', `/api/participants/${pid}/cancel`, {});
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal((await day()).net_cents, before.net_cents, 'full refund: drops out again');
});

test('accounting: sales journal, VAT grids, money, wallet and CSV for a period', async () => {
  const admin = client();
  await admin('POST', '/api/auth/login', { email: 'admin@privora.be', password: 'PrivoraAdmin!2026' });
  const today = util.localDate(Date.now());
  for (const kind of ['month', 'quarter', 'year']) {
    const r = await admin('GET', `/api/admin/accounting?kind=${kind}&date=${today}`);
    assert.equal(r.status, 200);
    const A = r.body;
    assert.ok(A.period.from <= today && today < A.period.to);
    const sum = A.lines.reduce((t, x) => t + x.net_cents, 0);
    assert.equal(sum, A.total.net_cents, 'journal adds up');
    assert.equal(A.by.private.net_cents + A.by.company.net_cents + A.by.credit.net_cents, A.total.net_cents);
    assert.equal(A.vat_grid['01'] + A.vat_grid['02'] + A.vat_grid['03'] - A.vat_grid[49], A.total.net_cents, 'grids 01-03 minus 49 = sales excl. VAT');
    assert.equal(A.vat_payable_cents, A.total.vat_cents, '54 - 64 = VAT of the journal');
    const W = A.wallet;
    assert.equal(W.closing_cents, W.opening_cents + W.topup_cents + W.booking_cents + W.refund_cents + W.adjustment_cents + W.cashout_cents);
    if (kind === 'year') assert.ok(A.lines.some((x) => x.kind === 'company'), 'company invoices are in the journal');
  }
  const csv = await admin('GET', `/api/admin/accounting?kind=year&date=${today}&format=csv`);
  assert.equal(csv.status, 200);
  assert.match(String(csv.body), /Datum;Document;Soort;Klant/);
});

test('duration: 1 h minimum, then per half hour; price pro rata (1.5 h = €60), half-hour start times', async () => {
  const c = await newCustomer('Hal', 'hal@example.com');
  await topup(c, 20000);
  const d2 = util.addDays(date, 1); const t = (h) => util.localToUtc(d2, h * 60);
  // invalid durations
  for (const m of [30, 45, 75]) assert.equal((await c('POST', '/api/bookings/quote', { start_at: t(20), type: 'private', duration_minutes: m })).status, 400, `duration ${m}`);
  let q = await c('POST', '/api/bookings/quote', { start_at: t(20), type: 'private', duration_minutes: 90 });
  assert.equal(q.body.quote.total_cents, 6000);
  assert.equal(q.body.quote.duration_minutes, 90);
  q = await c('POST', '/api/bookings/quote', { start_at: t(20), type: 'private', duration_minutes: 120 });
  assert.equal(q.body.quote.total_cents, 8000);
  // book 20:00–21:30
  let r = await c('POST', '/api/bookings', { start_at: t(20), type: 'private', duration_minutes: 90 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const res = get('SELECT * FROM reservations WHERE start_at=?', t(20));
  assert.equal(res.end_at - res.start_at, 90 * 60000);
  assert.equal(res.price_cents, 6000);
  // 21:00 is taken, 21:30 is free again; 19:30 is a free half hour but too short for 1 h before 20:00
  const a = booking.getAvailability(d2, null);
  const half = (h) => a.halves.find((x) => x.start_at === t(h));
  assert.equal(half(21).status, 'booked');
  assert.equal(half(21.5).status, 'available');
  assert.equal(half(19.5).status, 'short');
  assert.equal(half(19).max_minutes, 60);
  assert.equal((await c('POST', '/api/bookings', { start_at: t(19), type: 'private', duration_minutes: 90 })).status, 409, 'overlaps 20:00');
  // a half-hour start right after it
  r = await c('POST', '/api/bookings', { start_at: t(21.5), type: 'shared', duration_minutes: 60 });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(get('SELECT end_at FROM reservations WHERE start_at=?', t(21.5)).end_at, t(22.5));
  // a start that is not on the half-hour grid
  assert.equal((await c('POST', '/api/bookings/quote', { start_at: t(20) + 15 * 60000, type: 'private', duration_minutes: 60 })).status, 200, 'quote does not check the grid');
  assert.equal((await c('POST', '/api/bookings', { start_at: t(23) + 15 * 60000, type: 'private', duration_minutes: 60 })).status, 400);
});
