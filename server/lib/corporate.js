'use strict';
const { get, all, run, insert } = require('../db');
const { getSetting } = require('./settings');
const { fail, weekStart, localDate, vatSplit, reference, parts, localToUtc, addDays } = require('./util');
const { notifyLater } = require('./notify');
const { generateCode } = require('./discounts');

/** The active corporate membership of a user, with package (or null). */
function membershipFor(userId) {
  return get(`SELECT e.id employee_id, e.role employee_role, a.*, p.name package_name, p.code package_code,
      p.hours_per_week, p.days_per_week, p.session_hours, p.reference_hourly_cents, p.employee_discount_bp, p.monthly_price_cents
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

/**
 * Payment terms: a company pays in advance. The invoice for a period must be on the owner's account on the last day of
 * the month before the month in which the period starts (period from 7 January -> due 31 December). When that day has
 * already passed when the invoice is made (the very first invoice), it is due at the end of that day.
 */
const ADVANCE_DAYS = 14; // the next invoice is made and emailed this many days before it is due
function dueFor(periodStart, createdAt = Date.now()) {
  const p = parts(periodStart);
  const due = localToUtc(`${p.y}-${String(p.m).padStart(2, '0')}-01`, 0) - 1;
  const endOfCreation = localToUtc(addDays(localDate(createdAt), 1), 0) - 1;
  return Math.max(due, endOfCreation);
}
/** paid_on_time · paid_late · open (not due yet) · overdue · void, with days late. */
function payState(inv, now = Date.now()) {
  if (inv.status === 'void') return { state: 'void' };
  // whole calendar days between the due day and another moment
  const dd = (a, b) => Math.round((Date.parse(localDate(a)) - Date.parse(localDate(b))) / 864e5);
  if (inv.status === 'paid') return inv.paid_at <= inv.due_at ? { state: 'paid_on_time' } : { state: 'paid_late', days_late: Math.max(1, dd(inv.paid_at, inv.due_at)) };
  return now > inv.due_at ? { state: 'overdue', days_late: Math.max(1, dd(now, inv.due_at)) } : { state: 'open', days_left: Math.max(0, dd(inv.due_at, now)) };
}
const withState = (inv, now) => (inv ? { ...inv, ...payState(inv, now) } : inv);
const invoiceMail = (inv, pname) => ({ number: inv.number, package: pname, amount: inv.amount_cents, vat: inv.vat_cents, net: inv.net_cents,
  period: `${localDate(inv.period_start)} → ${localDate(inv.period_end)}`, due: localDate(inv.due_at) });

function createInvoice(accountId, periodStart, periodEnd, isSample = 0) {
  const a = get('SELECT a.*, p.monthly_price_cents, p.id pid FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id WHERE a.id=?', accountId);
  const vatBp = getSetting('pricing').vat_rate_bp;
  // Package prices are treated as VAT-inclusive, consistent with booking prices.
  const { net, vat } = vatSplit(a.monthly_price_cents, vatBp);
  const id = insert(`INSERT INTO corporate_invoices (number, corporate_account_id, package_id, period_start, period_end, amount_cents, vat_cents, net_cents, vat_rate_bp, status, is_sample, created_at, due_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, reference('INV'), accountId, a.pid, periodStart, periodEnd, a.monthly_price_cents, vat, net, vatBp, 'open', isSample, Date.now(), dueFor(periodStart));
  return get('SELECT * FROM corporate_invoices WHERE id=?', id);
}

/**
 * Billing job (every minute):
 * 1. the invoice for the next period is made and emailed ADVANCE_DAYS before it is due (so it can be paid in time);
 * 2. accounts whose period ended move to the next period (its invoice already exists, or is made now);
 * 3. an open invoice past its due date gets one reminder email.
 */
function renewDue(now = Date.now()) {
  for (const inv of all('SELECT id, period_start, created_at FROM corporate_invoices WHERE due_at IS NULL')) run('UPDATE corporate_invoices SET due_at=? WHERE id=?', dueFor(inv.period_start, inv.created_at), inv.id);
  const out = [];
  const pname = (id) => get('SELECT p.name FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id WHERE a.id=?', id).name;
  for (const a of all("SELECT * FROM corporate_accounts WHERE status='active' AND auto_renew=1")) {
    const start = a.current_period_end;
    if (!get("SELECT 1 FROM corporate_invoices WHERE corporate_account_id=? AND period_start=? AND status != 'void'", a.id, start) && (now >= dueFor(start, now) - ADVANCE_DAYS * 864e5 || start <= now)) {
      const inv = createInvoice(a.id, start, addMonths(start, 1));
      if (!a.is_sample) notifyLater(null, 'corporate_invoice', invoiceMail(inv, pname(a.id)), { to: a.billing_email });
      out.push(inv);
    }
    if (start <= now) run('UPDATE corporate_accounts SET current_period_start=?, current_period_end=? WHERE id=?', start, addMonths(start, 1), a.id);
  }
  for (const inv of all(`SELECT i.*, a.billing_email, a.is_sample sample FROM corporate_invoices i JOIN corporate_accounts a ON a.id=i.corporate_account_id
      WHERE i.status='open' AND i.reminder_sent_at IS NULL AND i.due_at < ? AND a.status != 'cancelled'`, now)) {
    run('UPDATE corporate_invoices SET reminder_sent_at=? WHERE id=?', now, inv.id);
    if (!inv.sample) notifyLater(null, 'corporate_invoice_overdue', invoiceMail(inv, pname(inv.corporate_account_id)), { to: inv.billing_email });
  }
  return out;
}
/** For the dashboard: overdue invoices, invoices due soon (next 31 days) and recently paid ones. */
function paymentControl(now = Date.now()) {
  const rows = all(`SELECT i.*, a.name company FROM corporate_invoices i JOIN corporate_accounts a ON a.id=i.corporate_account_id
    WHERE i.status != 'void' AND (i.status='open' OR i.paid_at > ?) ORDER BY i.due_at`, now - 45 * 864e5).map((i) => withState(i, now));
  return {
    overdue: rows.filter((i) => i.state === 'overdue'),
    upcoming: rows.filter((i) => i.state === 'open' && i.due_at < now + 31 * 864e5),
    paid: rows.filter((i) => i.state.startsWith('paid')).sort((x, y) => y.paid_at - x.paid_at).slice(0, 8),
  };
}
/** The payment status of one company: worst open invoice first. */
function accountPayment(accountId, now = Date.now()) {
  const inv = all("SELECT * FROM corporate_invoices WHERE corporate_account_id=? AND status != 'void' ORDER BY due_at", accountId).map((i) => withState(i, now));
  return inv.find((i) => i.state === 'overdue') || inv.find((i) => i.state === 'open') || inv.filter((i) => i.state.startsWith('paid')).pop() || null;
}

function accountSummary(accountId) {
  const a = get(`SELECT a.*, p.name package_name, p.code package_code, p.hours_per_week, p.days_per_week, p.session_hours, p.monthly_price_cents, p.reference_hourly_cents, p.employee_discount_bp,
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
  const invoices = all('SELECT * FROM corporate_invoices WHERE corporate_account_id=? ORDER BY period_start DESC', accountId).map((i) => withState(i));
  const reservations = all(`SELECT r.id, r.reference, r.type, r.status, r.start_at, r.end_at, rp.corporate_minutes, p.first_name, p.last_name
    FROM reservation_participants rp JOIN reservations r ON r.id=rp.reservation_id LEFT JOIN customer_profiles p ON p.user_id=rp.user_id
    WHERE rp.corporate_account_id=? AND rp.status IN ('confirmed','cancelled') ORDER BY r.start_at DESC LIMIT 100`, accountId);
  // fixed company sessions: slots the owner blocked for this company
  const sessions = all(`SELECT id, reference, start_at, end_at, notes, recurring_id FROM reservations
    WHERE corporate_account_id=? AND type='blocked' AND status='confirmed' AND end_at > ? ORDER BY start_at LIMIT 60`, accountId, Date.now());
  return { account: a, balance: b, employees, usage, invoices, reservations, sessions };
}

module.exports = { dueFor, payState, withState, paymentControl, accountPayment, invoiceMail, membershipFor, balance, debit, credit, syncEmployeeCode, createInvoice, renewDue, accountSummary, addMonths };
