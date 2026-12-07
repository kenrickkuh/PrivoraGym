'use strict';
const { get, all, run, insert, tx } = require('./db');
const config = require('./config');
const A = require('./lib/auth');
const S = require('./lib/settings');
const C = require('./lib/corporate');
const AC = require('./lib/access');
const { localDate, addDays, localToUtc, reference, splitCents, vatSplit } = require('./lib/util');

// Company packages: fixed weekly sessions of 2 hours at €40 per hour excl. VAT (a month = 4 weeks),
// with a package discount for the bigger packages (Silver 5%, Gold Experience 10%).
// monthly_price_cents is stored incl. 21% VAT, like every other price; the site shows it excl. VAT.
const PACKAGES = [
  { code: 'BRONZE', name: 'Bronze', days_per_week: 1, session_hours: 2, reference_hourly_cents: 4000, package_discount_bp: 0, employee_discount_bp: 0, sort: 1, description: '1 fixed session of 2 hours per week for your team.' },
  { code: 'SILVER', name: 'Silver', days_per_week: 3, session_hours: 2, reference_hourly_cents: 4000, package_discount_bp: 500, employee_discount_bp: 0, sort: 2, description: '3 days per week, a fixed session of 2 hours each day, with 5% package discount.' },
  { code: 'GOLD', name: 'Gold Experience', days_per_week: 5, session_hours: 2, reference_hourly_cents: 4000, package_discount_bp: 1000, employee_discount_bp: 1500, sort: 3, description: '5 days per week, a fixed session of 2 hours each day, with 10% package discount, plus a 15% employee discount code on individual bookings.' },
].map((p) => ({ ...p, hours_per_week: p.days_per_week * p.session_hours, monthly_price_cents: Math.round(p.days_per_week * p.session_hours * 4 * p.reference_hourly_cents * (1 - p.package_discount_bp / 10000) * 1.21) }));
const OLD_CODES = { SILVER: 'PLATINUM', GOLD: 'ELITE' };

function seedBase() {
  A.seedRoles();
  S.ensureDefaults();
  // one-time switch of the old Bronze / Platinum / Elite packages to Bronze / Silver / Gold Experience (accounts keep their package)
  const migrate = !get("SELECT 1 FROM settings WHERE key='_migration_packages_v3'");
  for (const p of PACKAGES) {
    const cur = get('SELECT id FROM corporate_packages WHERE code=?', p.code) || (OLD_CODES[p.code] && get('SELECT id FROM corporate_packages WHERE code=?', OLD_CODES[p.code]));
    if (!cur) {
      insert(`INSERT INTO corporate_packages (code, name, monthly_price_cents, hours_per_week, days_per_week, session_hours, reference_hourly_cents, package_discount_bp, employee_discount_bp, description, active, sort)
        VALUES (?,?,?,?,?,?,?,?,?,?,1,?)`, p.code, p.name, p.monthly_price_cents, p.hours_per_week, p.days_per_week, p.session_hours, p.reference_hourly_cents, p.package_discount_bp, p.employee_discount_bp, p.description, p.sort);
    } else if (migrate) {
      run(`UPDATE corporate_packages SET code=?, name=?, monthly_price_cents=?, hours_per_week=?, days_per_week=?, session_hours=?, reference_hourly_cents=?, package_discount_bp=?, employee_discount_bp=?, description=?, sort=? WHERE id=?`,
        p.code, p.name, p.monthly_price_cents, p.hours_per_week, p.days_per_week, p.session_hours, p.reference_hourly_cents, p.package_discount_bp, p.employee_discount_bp, p.description, p.sort, cur.id);
    }
  }
  if (migrate) run('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)', '_migration_packages_v3', '1', Date.now());
  if (!get("SELECT 1 FROM users WHERE role='admin'")) {
    const now = Date.now();
    const id = insert('INSERT INTO users (email, password_hash, role, email_verified_at, created_at, updated_at) VALUES (?,?,?,?,?,?)',
      config.admin.email, A.hashPassword(config.admin.password), 'admin', now, now, now);
    insert('INSERT INTO customer_profiles (user_id, first_name, last_name) VALUES (?,?,?)', id, 'Privora', 'Admin');
    console.log(`[seed] Administrator created: ${config.admin.email} (change the password after first login)`);
  }
  if (!get("SELECT 1 FROM discount_codes WHERE code='WELCOME10'")) {
    insert(`INSERT INTO discount_codes (code, description, kind, value, visibility, applies_to, max_uses_per_user, active, source, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, 'WELCOME10', 'Welcome offer — 10% off your first session', 'percent', 1000, 'public', 'all', 1, 1, 'manual', Date.now());
  }
}

// ------------------------------------------------------------------ sample data (flagged is_sample = 1)
const SAMPLE_PEOPLE = [
  ['Laura', 'Peeters', 'laura.peeters@sample.privora.be'],
  ['Thomas', 'Janssens', 'thomas.janssens@sample.privora.be'],
  ['Sofie', 'Maes', 'sofie.maes@sample.privora.be'],
  ['Arno', 'Willems', 'arno.willems@sample.privora.be'],
  ['Elise', 'Claes', 'elise.claes@sample.privora.be'],
  ['Victor', 'Wouters', 'victor.wouters@sample.privora.be'],
];

function seedSample() {
  if (get('SELECT 1 FROM users WHERE is_sample=1')) return;
  const pw = A.hashPassword('SamplePass2026');
  const now = Date.now();
  const users = SAMPLE_PEOPLE.map(([f, l, e], i) => {
    const id = insert('INSERT INTO users (email, password_hash, role, email_verified_at, is_sample, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', e, pw, 'customer', now, now - (60 - i * 7) * 864e5, now);
    insert('INSERT INTO customer_profiles (user_id, first_name, last_name, phone) VALUES (?,?,?,?)', id, f, l, `+32 470 00 00 ${String(10 + i)}`);
    return id;
  });
  // Corporate sample: Gold Experience account with an admin and an employee
  const elite = get("SELECT * FROM corporate_packages WHERE code='GOLD'");
  const start = now - 10 * 864e5;
  const acc = insert(`INSERT INTO corporate_accounts (name, vat_number, billing_email, contact_name, package_id, status, current_period_start, current_period_end, auto_renew, is_sample, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,1,?)`, 'Northbay Advisory (sample)', 'BE0123.456.789', 'finance@sample.privora.be', 'Elise Claes', elite.id, 'active', start, C.addMonths(start, 1), 1, start);
  C.syncEmployeeCode(acc);
  const inv = C.createInvoice(acc, start, C.addMonths(start, 1), 1);
  run("UPDATE corporate_invoices SET status='paid', paid_at=? WHERE id=?", start + 864e5, inv.id);
  run("UPDATE users SET role='corporate_admin' WHERE id=?", users[4]);
  run("UPDATE users SET role='corporate_employee' WHERE id=?", users[5]);
  insert("INSERT INTO corporate_employees (corporate_account_id, user_id, email, role, status, invited_at, joined_at) VALUES (?,?,?,?,?,?,?)", acc, users[4], SAMPLE_PEOPLE[4][2], 'admin', 'active', start, start);
  insert("INSERT INTO corporate_employees (corporate_account_id, user_id, email, role, status, invited_at, joined_at) VALUES (?,?,?,?,?,?,?)", acc, users[5], SAMPLE_PEOPLE[5][2], 'employee', 'active', start, start);

  const price = S.slotPriceCents();
  const vatBp = S.getSetting('pricing').vat_rate_bp;
  const today = localDate(now);
  const hourStart = (d, h) => localToUtc(d, h * 60);
  const mk = (type, startAt, participantIds, corporateAcc) => {
    const end = startAt + 60 * 60000;
    if (get("SELECT 1 FROM reservations WHERE status IN ('pending','confirmed') AND start_at < ? AND end_at > ?", end, startAt)) return;
    const created = Math.min(now, startAt) - 3 * 864e5;
    const rid = insert(`INSERT INTO reservations (reference, type, status, start_at, end_at, capacity, price_cents, vat_rate_bp, created_by, source, is_sample, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`, reference('PRV'), type, 'confirmed', startAt, end, type === 'shared' ? 4 : 1, price, vatBp, participantIds[0], corporateAcc ? 'corporate' : 'customer', created, created);
    const shares = splitCents(price, participantIds.length);
    participantIds.forEach((uid, i) => {
      const pid = insert(`INSERT INTO reservation_participants (reservation_id, user_id, status, is_host, share_cents, amount_due_cents, paid_cents, corporate_account_id, corporate_minutes, joined_at, confirmed_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`, rid, uid, 'confirmed', i === 0 ? 1 : 0, shares[i], corporateAcc ? 0 : shares[i], corporateAcc ? 0 : shares[i], corporateAcc || null, corporateAcc ? 60 : 0, created + i * 3600e3, created + i * 3600e3);
      if (corporateAcc) {
        const b = C.balance(corporateAcc, localDate(startAt));
        run('UPDATE package_balances SET minutes_used=minutes_used+60 WHERE id=?', b.id);
        insert('INSERT INTO corporate_usage (corporate_account_id, user_id, reservation_id, week_start, minutes, note, created_at) VALUES (?,?,?,?,?,?,?)', corporateAcc, uid, rid, b.week_start, 60, 'Booking (sample)', created);
      } else {
        const { net, vat } = vatSplit(shares[i], vatBp);
        insert(`INSERT INTO payments (reference, kind, user_id, reservation_id, participant_id, provider, mode, status, amount_cents, vat_cents, net_cents, vat_rate_bp, description, is_sample, created_at, paid_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`, reference('PAY'), 'booking', uid, rid, pid, 'manual', 'test', 'succeeded', shares[i], vat, net, vatBp,
        `Sample data — ${type === 'private' ? 'Private' : 'Open'} training`, created, created + i * 3600e3);
      }
      if (startAt > now - 864e5) AC.issueCredential(pid);
    });
  };
  // Past 21 days: a realistic spread of sessions
  const hours = [7, 8, 12, 17, 18, 19, 20];
  for (let d = -21; d < 0; d++) {
    const date = addDays(today, d);
    const n = 2 + ((d * 7 + 21) % 4);
    for (let k = 0; k < n; k++) {
      const h = hours[(k * 3 + d + 30) % hours.length];
      const u = users[(k + d + 30) % 4];
      if ((k + d) % 3 === 0) mk('shared', hourStart(date, h), [u, users[(k + d + 31) % 4], users[(k + d + 32) % 4]].filter((v, i, a) => a.indexOf(v) === i));
      else if ((k + d) % 5 === 0) mk('private', hourStart(date, h), [users[5]], acc);
      else mk('private', hourStart(date, h), [u]);
    }
  }
  // Upcoming: a few private sessions and open sessions that customers can join
  mk('private', hourStart(addDays(today, 1), 7), [users[0]]);
  mk('shared', hourStart(addDays(today, 1), 18), [users[1], users[2]]);
  mk('shared', hourStart(addDays(today, 2), 19), [users[3]]);
  mk('private', hourStart(addDays(today, 2), 12), [users[5]], acc);
  mk('shared', hourStart(addDays(today, 3), 8), [users[0], users[2], users[3]]);
  // Sample wallet balances (no real money): lets you try booking as a sample customer.
  users.slice(0, 5).forEach((uid, i) => {
    const amt = [8000, 4000, 12000, 2000, 6000][i];
    insert(`INSERT INTO wallet_transactions (user_id, type, amount_cents, balance_after_cents, description, is_sample, created_at)
      VALUES (?,?,?,?,?,1,?)`, uid, 'adjustment', amt, amt, 'Sample data — starting balance (no real money)', now - 3 * 864e5);
  });
  console.log('[seed] Sample data created (flagged as sample).');
}

function clearSample() {
  tx(() => {
    const users = all('SELECT id FROM users WHERE is_sample=1').map((u) => u.id);
    const accs = all('SELECT id, employee_code_id FROM corporate_accounts WHERE is_sample=1');
    const resIds = all('SELECT id FROM reservations WHERE is_sample=1').map((r) => r.id);
    const inList = (arr) => `(${arr.length ? arr.join(',') : '0'})`;
    run(`DELETE FROM access_events WHERE credential_id IN (SELECT id FROM access_credentials WHERE reservation_id IN ${inList(resIds)})`);
    run(`DELETE FROM access_credentials WHERE reservation_id IN ${inList(resIds)} OR user_id IN ${inList(users)}`);
    run(`DELETE FROM discount_usages WHERE user_id IN ${inList(users)}`);
    run(`DELETE FROM wallet_transactions WHERE is_sample=1 OR user_id IN ${inList(users)}`);
    run(`DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE user_id IN ${inList(users)} OR reservation_id IN ${inList(resIds)})`);
    run(`DELETE FROM payments WHERE user_id IN ${inList(users)} OR reservation_id IN ${inList(resIds)}`);
    run(`DELETE FROM notifications WHERE user_id IN ${inList(users)} OR reservation_id IN ${inList(resIds)}`);
    run(`DELETE FROM corporate_usage WHERE reservation_id IN ${inList(resIds)} OR corporate_account_id IN ${inList(accs.map((a) => a.id))}`);
    run(`DELETE FROM reservation_participants WHERE reservation_id IN ${inList(resIds)} OR user_id IN ${inList(users)}`);
    run(`DELETE FROM reservations WHERE id IN ${inList(resIds)}`);
    run(`DELETE FROM corporate_invoices WHERE corporate_account_id IN ${inList(accs.map((a) => a.id))}`);
    run(`DELETE FROM package_balances WHERE corporate_account_id IN ${inList(accs.map((a) => a.id))}`);
    run(`DELETE FROM corporate_employees WHERE corporate_account_id IN ${inList(accs.map((a) => a.id))}`);
    run(`DELETE FROM corporate_accounts WHERE id IN ${inList(accs.map((a) => a.id))}`);
    run(`DELETE FROM discount_codes WHERE id IN ${inList(accs.map((a) => a.employee_code_id).filter(Boolean))} OR assigned_user_id IN ${inList(users)}`);
    run(`DELETE FROM loyalty_awards WHERE user_id IN ${inList(users)}`);
    run(`DELETE FROM users WHERE id IN ${inList(users)}`);
  });
}

function seed() {
  seedBase();
  if (config.sampleData) seedSample();
}

if (require.main === module) {
  if (process.argv.includes('--clear-sample')) { clearSample(); console.log('Sample data removed.'); }
  else { seed(); console.log('Seed complete.'); }
}
module.exports = { seed, clearSample };
