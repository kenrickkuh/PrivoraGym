'use strict';
const { get, all, run, insert } = require('../db');
const { getSetting } = require('./settings');
const { fail, weekStart, localDate, vatSplit, reference } = require('./util');
const { generateCode } = require('./discounts');

/** The active corporate membership of a user, with package (or null). */
function membershipFor(userId) {
  return get(`SELECT e.id employee_id, e.role employee_role, a.*, p.name package_name, p.code package_code,
      p.hours_per_week, p.reference_hourly_cents, p.employee_discount_bp, p.monthly_price_cents
    FROM corporate_employees e
    JOIN corporate_accounts a ON a.id = e.corporate_account_id
    JOIN corporate_packages p ON p.id = a.package_id
    WHERE e.user_id = ? AND e.status = 'active' ORDER BY e.id LIMIT 1`, userId) || null;
}

function balance(accountId, dateStr) {
  const ws = weekStart(dateStr);
  let b = get('SELECT * FROM package_balances WHERE corporate_account_id=? AND week_start=?', accountId, ws);
  if (!b) {
    const pkg = get('SELECT p.hours_per_week FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id WHERE a.id=?', accountId);
    insert('INSERT INTO package_balances (corporate_account_id, week_start, minutes_allotted, minutes_used) VALUES (?,?,?,0)',
      accountId, ws, Math.round(pkg.hours_per_week * 60));
    b = get('SELECT * FROM package_balances WHERE corporate_account_id=? AND week_start=?', accountId, ws);
  }
  return { ...b, minutes_available: Math.max(0, b.minutes_allotted - b.minutes_used) };
}

/** Deduct minutes inside a transaction; throws when the weekly package balance would be exceeded. */
function debit(accountId, userId, reservationId, startAt, minutes) {
  const date = localDate(startAt);
  const b = balance(accountId, date);
  if (b.minutes_used + minutes > b.minutes_allotted) {
    fail(409, `Your company has ${(b.minutes_available / 60).toFixed(1).replace('.0', '')} h left for the week of ${b.week_start}. This session needs ${minutes / 60} h.`, 'corporate_balance');
  }
  run('UPDATE package_balances SET minutes_used = minutes_used + ? WHERE id=?', minutes, b.id);
  insert('INSERT INTO corporate_usage (corporate_account_id, user_id, reservation_id, week_start, minutes, note, created_at) VALUES (?,?,?,?,?,?,?)',
    accountId, userId, reservationId, b.week_start, minutes, 'Booking', Date.now());
}
function credit(accountId, userId, reservationId, startAt, minutes, note) {
  const b = balance(accountId, localDate(startAt));
  run('UPDATE package_balances SET minutes_used = MAX(0, minutes_used - ?) WHERE id=?', minutes, b.id);
  insert('INSERT INTO corporate_usage (corporate_account_id, user_id, reservation_id, week_start, minutes, note, created_at) VALUES (?,?,?,?,?,?,?)',
    accountId, userId, reservationId, b.week_start, -minutes, note || 'Restored after cancellation', Date.now());
}

/** Ensures the account has an employee discount code if its package grants one (e.g. ELITE 15%). */
function syncEmployeeCode(accountId) {
  const a = get('SELECT a.*, p.employee_discount_bp, p.name pname FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id WHERE a.id=?', accountId);
  if (a.employee_discount_bp > 0) {
    if (a.employee_code_id) {
      run('UPDATE discount_codes SET value=?, active=? WHERE id=?', a.employee_discount_bp, a.status === 'active' ? 1 : 0, a.employee_code_id);
    } else {
      const code = generateCode('CORP');
      const id = insert(`INSERT INTO discount_codes (code, description, kind, value, visibility, corporate_account_id, applies_to, max_uses_per_user, active, source, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`, code, `${a.name} employee discount (${a.pname})`, 'percent', a.employee_discount_bp, 'corporate', a.id, 'all', null, a.status === 'active' ? 1 : 0, 'corporate', Date.now());
      run('UPDATE corporate_accounts SET employee_code_id=? WHERE id=?', id, a.id);
    }
  } else if (a.employee_code_id) {
    run('UPDATE discount_codes SET active=0 WHERE id=?', a.employee_code_id);
  }
}

function addMonths(ts, n) { const d = new Date(ts); d.setUTCMonth(d.getUTCMonth() + n); return d.getTime(); }

function createInvoice(accountId, periodStart, periodEnd, isSample = 0) {
  const a = get('SELECT a.*, p.monthly_price_cents, p.id pid FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id WHERE a.id=?', accountId);
  const vatBp = getSetting('pricing').vat_rate_bp;
  // Package prices are treated as VAT-inclusive, consistent with booking prices.
  const { net, vat } = vatSplit(a.monthly_price_cents, vatBp);
  const id = insert(`INSERT INTO corporate_invoices (number, corporate_account_id, package_id, period_start, period_end, amount_cents, vat_cents, net_cents, vat_rate_bp, status, is_sample, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, reference('INV'), accountId, a.pid, periodStart, periodEnd, a.monthly_price_cents, vat, net, vatBp, 'open', isSample, Date.now());
  return get('SELECT * FROM corporate_invoices WHERE id=?', id);
}

/** Renew accounts whose period ended (auto_renew) and issue the next invoice. */
function renewDue(now = Date.now()) {
  const due = all("SELECT * FROM corporate_accounts WHERE status='active' AND auto_renew=1 AND current_period_end <= ?", now);
  const out = [];
  for (const a of due) {
    const start = a.current_period_end; const end = addMonths(start, 1);
    run('UPDATE corporate_accounts SET current_period_start=?, current_period_end=? WHERE id=?', start, end, a.id);
    out.push(createInvoice(a.id, start, end));
  }
  return out;
}

function accountSummary(accountId) {
  const a = get(`SELECT a.*, p.name package_name, p.code package_code, p.hours_per_week, p.monthly_price_cents, p.reference_hourly_cents, p.employee_discount_bp,
      d.code employee_code FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id
      LEFT JOIN discount_codes d ON d.id = a.employee_code_id WHERE a.id=?`, accountId);
  if (!a) return null;
  const today = localDate(Date.now());
  const b = balance(accountId, today);
  const employees = all(`SELECT e.id, e.email, e.role, e.status, e.invited_at, e.joined_at, e.user_id, p.first_name, p.last_name
    FROM corporate_employees e LEFT JOIN customer_profiles p ON p.user_id = e.user_id
    WHERE e.corporate_account_id=? AND e.status != 'removed' ORDER BY e.role DESC, e.invited_at`, accountId);
  const usage = all(`SELECT u.*, p.first_name, p.last_name, r.reference, r.start_at FROM corporate_usage u
    LEFT JOIN customer_profiles p ON p.user_id=u.user_id LEFT JOIN reservations r ON r.id=u.reservation_id
    WHERE u.corporate_account_id=? ORDER BY u.created_at DESC LIMIT 100`, accountId);
  const invoices = all('SELECT * FROM corporate_invoices WHERE corporate_account_id=? ORDER BY period_start DESC', accountId);
  const reservations = all(`SELECT r.id, r.reference, r.type, r.status, r.start_at, r.end_at, rp.corporate_minutes, p.first_name, p.last_name
    FROM reservation_participants rp JOIN reservations r ON r.id=rp.reservation_id LEFT JOIN customer_profiles p ON p.user_id=rp.user_id
    WHERE rp.corporate_account_id=? AND rp.status IN ('confirmed','cancelled') ORDER BY r.start_at DESC LIMIT 100`, accountId);
  // fixed company sessions: slots the owner blocked for this company
  const sessions = all(`SELECT id, reference, start_at, end_at, notes, recurring_id FROM reservations
    WHERE corporate_account_id=? AND type='blocked' AND status='confirmed' AND end_at > ? ORDER BY start_at LIMIT 60`, accountId, Date.now());
  return { account: a, balance: b, employees, usage, invoices, reservations, sessions };
}

module.exports = { membershipFor, balance, debit, credit, syncEmployeeCode, createInvoice, renewDue, accountSummary, addMonths };
