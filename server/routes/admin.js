'use strict';
const express = require('express');
const { get, all, run, insert, tx, audit } = require('../db');
const config = require('../config');
const A = require('../lib/auth');
const B = require('../lib/booking');
const P = require('../lib/payments');
const D = require('../lib/discounts');
const C = require('../lib/corporate');
const AC = require('../lib/access');
const S = require('../lib/settings');
const W = require('../lib/wallet');
const { fail, localDate, localTime, localMinutes, addDays, weekStart, isDateStr, localToUtc, vatSplit, parts } = require('../lib/util');
const { notify, notifyLater, emailMode } = require('../lib/notify');
const { inviteEmployee, removeEmployee } = require('./customer');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clean = (s, max = 200) => String(s ?? '').trim().slice(0, max);
r.use(A.requirePerm('admin.access'));

// ---------------------------------------------------------------- overview
/**
 * Revenue model (what the owner sees):
 *  - A session's revenue is what its participants paid for it, net of the automatic price-drop
 *    settlements in open sessions. An open session of €40 is €40 of revenue, however many people join:
 *    the price drops are settled within the session and never shown as refunds.
 *  - Session revenue is dated on the day the session was booked.
 *  - Real refunds (cancellations, refunds by Privora) are shown separately, on the day they happen.
 *  - Wallet top-ups are prepaid balance, not revenue.
 */
const SETTLED = "('shared_rebalance')";
const REAL_REFUNDS = "('cancellation','admin','late_payment')";
function revenueBetween(from, to) {
  const pay = get(`SELECT COALESCE(SUM(p.amount_cents),0) gross, COALESCE(SUM(p.vat_cents),0) vat FROM payments p JOIN reservations r ON r.id=p.reservation_id
    WHERE p.kind='booking' AND p.status IN ('succeeded','refunded','partially_refunded') AND r.created_at >= ? AND r.created_at < ?`, from, to);
  const settled = get(`SELECT COALESCE(SUM(f.amount_cents),0) gross, COALESCE(SUM(f.vat_cents),0) vat FROM refunds f JOIN payments p ON p.id=f.payment_id JOIN reservations r ON r.id=p.reservation_id
    WHERE f.reason IN ${SETTLED} AND f.status IN ('succeeded','pending') AND r.created_at >= ? AND r.created_at < ?`, from, to);
  const corp = get(`SELECT COALESCE(SUM(amount_cents),0) gross, COALESCE(SUM(vat_cents),0) vat
    FROM corporate_invoices WHERE status='paid' AND paid_at >= ? AND paid_at < ?`, from, to);
  const ref = get(`SELECT COALESCE(SUM(f.amount_cents),0) gross, COALESCE(SUM(f.vat_cents),0) vat
    FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.kind='booking' AND f.reason IN ${REAL_REFUNDS} AND f.status IN ('succeeded','pending') AND f.created_at >= ? AND f.created_at < ?`, from, to);
  const sessions = pay.gross - settled.gross;
  const gross = sessions + corp.gross - ref.gross;
  const vat = pay.vat - settled.vat + corp.vat - ref.vat;
  return {
    gross_cents: gross, vat_cents: vat, net_cents: gross - vat,
    sessions_cents: sessions, individual_cents: sessions - ref.gross, corporate_cents: corp.gross, refunds_cents: ref.gross,
    individual_vat_cents: pay.vat - settled.vat - ref.vat, corporate_vat_cents: corp.vat,
  };
}
/**
 * Income overview for the dashboard: what came in, split into individual sessions and company packages, each as
 * received (incl. VAT) = VAT to pay to the tax office + income excl. VAT (the owner's money). Per week, month,
 * quarter (VAT return) and year, with previous periods to browse.
 */
/**
 * The plan for a day, week or month, always measured against the MONTH (reference month = the month of the day, of
 * today for the running week or else of the week's Thursday, or the month itself). Same basis as the earnings view
 * (excl. VAT): private bookings on the session day + each company's package at its full monthly price, spread over the
 * days of the month. Per step: the month amount ÷ the days of the month is a day's share. The days of the month before
 * the period should have brought their shares: what they brought less or more carries over (backlog or surplus), so
 * the period's target = its own shares + that carry. Plus what the rest of the month still needs per day and per week.
 */
function goalPlan(fromD, toD, now = Date.now()) {
  const { g, steps, exVat } = goalSteps();
  const today = localDate(now);
  const days = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 864e5));
  const len = days(fromD, toD);
  const refD = len === 7 ? (fromD <= today && today < toD ? today : addDays(fromD, 3)) : fromD;
  const monthEnd = (d) => { const y = +d.slice(0, 4); const m = +d.slice(5, 7); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`; };
  const MS = `${refD.slice(0, 7)}-01`; const ME = monthEnd(MS); const dim = days(MS, ME);
  const net = (a, b) => (b > a ? earnings(localToUtc(a, 0), localToUtc(b, 0)).net_cents : 0);
  const daysBefore = fromD > MS ? days(MS, fromD) : 0;
  const before = net(MS, fromD > MS ? fromD : MS);
  const inP = net(fromD, toD); const month = len >= 28 ? inP : net(MS, ME);
  const daysLeft = today >= ME ? 0 : today < MS ? dim : days(today, ME);
  const periodLeft = today >= toD ? 0 : today < fromD ? len : days(today, toD);
  // a day's share in its own month (a week can start in the month before)
  const dimOf = (d) => days(`${d.slice(0, 7)}-01`, monthEnd(d));
  // an hour goal (6 h a day) asks its hours on every open day, so its month = hours × price × the days of THAT month;
  // a cost step (break-even, pay) is a fixed month amount, so a day's share = month ÷ the days of the month
  const openFrac = Math.min(1, (g.open_days_per_week || 7) / 7);
  const dayOf = (x, d) => (x.hpd ? x.hpd * exVat * openFrac : x.month_cents / dimOf(d));
  const monthOf = (x) => (x.hpd ? x.hpd * exVat * openFrac * dim : x.month_cents);
  const shareOf = (x) => { let t = 0; for (let d = fromD; d < toD; d = addDays(d, 1)) t += dayOf(x, d); return t; };
  return {
    month: MS.slice(0, 7), days_in_month: dim, days_before: daysBefore, days: len, days_left: daysLeft, period_days_left: periodLeft,
    before_cents: before, period_cents: inP, month_cents: month, price_ex_vat_cents: exVat, future: fromD > today,
    steps: steps.map((x) => {
      const M = monthOf(x); const D = M / dim;
      const own = len >= 28 ? M : shareOf(x);
      const carry = len >= 28 ? 0 : D * daysBefore - before;
      const target = own + carry; const left = target - inP;
      const monthLeft = M - month; const perDay = daysLeft ? Math.max(0, monthLeft) / daysLeft : 0;
      return { key: x.key, label: x.label, sub: x.sub, month_cents: Math.round(M), day_cents: Math.round(D), own_cents: Math.round(own),
        carry_cents: Math.round(carry), target_cents: Math.round(target), left_cents: Math.round(left), month_left_cents: Math.round(monthLeft),
        per_day_cents: Math.round(perDay), per_week_cents: Math.round(perDay * 7),
        period_per_day_cents: periodLeft ? Math.round(Math.max(0, left) / periodLeft) : 0 };
    }),
  };
}
function incomeOverview(now = Date.now()) {
  const p = parts(now); const pad = (n) => String(n).padStart(2, '0');
  // bookings on the day they are paid (as in Finance); a company's invoice in the month its billing period mostly
  // covers, so every company counts exactly once a month (Finance keeps the invoice date, as the VAT return needs)
  const split = (from, to) => ({ from, to, current: from <= now && now < to, ...salesSummary(from, Math.min(to, now + 1), to, { companyBy: 'period', companyTo: to }) });
  const ym = (y, m) => { while (m < 1) { m += 12; y -= 1; } while (m > 12) { m -= 12; y += 1; } return `${y}-${pad(m)}-01`; };
  const ws = weekStart(localDate(now));
  const weeks = Array.from({ length: 12 }, (_, i) => { const d = addDays(ws, -7 * (11 - i)); return { label: d, ...split(localToUtc(d, 0), localToUtc(addDays(d, 7), 0)) }; });
  const months = Array.from({ length: 12 }, (_, i) => { const m = p.m - (11 - i); const f = ym(p.y, m); return { label: f.slice(0, 7), ...split(localToUtc(f, 0), localToUtc(ym(p.y, m + 1), 0)) }; });
  const q0 = Math.floor((p.m - 1) / 3) * 3 + 1;
  const quarters = Array.from({ length: 6 }, (_, i) => { const m = q0 - 3 * (5 - i); const f = ym(p.y, m); return { label: `${f.slice(0, 4)} Q${Math.floor((Number(f.slice(5, 7)) - 1) / 3) + 1}`, ...split(localToUtc(f, 0), localToUtc(ym(p.y, m + 3), 0)) }; });
  const years = [p.y - 1, p.y].map((y) => ({ label: String(y), ...split(localToUtc(`${y}-01-01`, 0), localToUtc(`${y + 1}-01-01`, 0)) }));
  const today = localDate(now);
  const days = Array.from({ length: 31 }, (_, i) => { const d = addDays(today, i - 30); return { label: d, ...split(localToUtc(d, 0), localToUtc(addDays(d, 1), 0)) }; });
  return { days, weeks, months, quarters, years };
}
function walletStats() {
  const ms = monthStart(Date.now());
  const top = (from) => get("SELECT COUNT(*) n, COALESCE(SUM(amount_cents),0) total FROM payments WHERE kind='wallet_topup' AND status IN ('succeeded','refunded','partially_refunded') AND paid_at >= ?", from);
  return {
    outstanding_cents: W.totalOutstanding(),
    customers_with_balance: get('SELECT COUNT(*) n FROM (SELECT user_id FROM wallet_transactions GROUP BY user_id HAVING SUM(amount_cents) > 0)').n,
    topups_month: top(ms), topups_all: top(0),
    refunds_to_wallet_month_cents: get(`SELECT COALESCE(SUM(w.amount_cents),0) n FROM wallet_transactions w JOIN refunds f ON f.id=w.refund_id WHERE w.type='refund' AND f.reason IN ${REAL_REFUNDS} AND w.created_at >= ?`, ms).n,
    refunds_to_wallet_all_cents: get(`SELECT COALESCE(SUM(w.amount_cents),0) n FROM wallet_transactions w JOIN refunds f ON f.id=w.refund_id WHERE w.type='refund' AND f.reason IN ${REAL_REFUNDS}`).n,
    card_cashouts_cents: get("SELECT COALESCE(-SUM(amount_cents),0) n FROM wallet_transactions WHERE type='cashout'").n,
  };
}
function monthStart(ts) { const p = parts(ts); return localToUtc(`${p.y}-${String(p.m).padStart(2, '0')}-01`, 0); }

/**
 * Goals (owner's financial plan), all on revenue EXCLUDING VAT — VAT is not the owner's money, income tax
 * (on the yearly profit) is not taken into account. Revenue = the "Revenue" figure of Finance excl. VAT:
 * bookings (open sessions once, after discounts), minus real refunds, plus paid corporate invoices, dated on the
 * day the money comes in (booking date).
 *   Monthly steps: fixed costs (break-even) · costs + own pay · goal (6 h/day) · ultimate (10 h/day)
 *   Hour goals in money: hours/day × hourly price excl. VAT × rental days (per month or per week).
 *   Cost steps per week: monthly × 12 / 52.
 * Rating of a week / month: excellent ≥ ultimate · good ≥ goal · pay earned ≥ costs + pay ·
 * break-even ≥ costs · below break-even ≥ bad threshold · bad below that.
 */
function rentedHours(from, to) {
  return all("SELECT start_at, end_at FROM reservations WHERE status='confirmed' AND type != 'blocked' AND start_at >= ? AND start_at < ?", from, to)
    .reduce((h, x) => h + (x.end_at - x.start_at) / 3600000, 0);
}
const RATINGS = [
  ['ultimate', 'excellent', 'Uitstekend'], ['target', 'good', 'Goed'], ['salary', 'pay', 'Loon verdiend'],
  ['base', 'breakeven', 'Break-even'], ['bad', 'below', 'Onder break-even'],
];
const eurPlain = (c) => `€ ${Math.round(c / 100).toLocaleString('nl-BE')}`;
function goalSteps() {
  const g = S.getSetting('goals');
  const pr = S.getSetting('pricing');
  const exVat = Math.round(pr.hourly_price_cents * 10000 / (10000 + pr.vat_rate_bp));
  const wk = (m) => Math.round((m * 12) / 52);
  const steps = [
    // break-even = operating costs + the loan repayment covered; then the owner's pay on top
    { key: 'base', label: 'Break-even', sub: `werkingskosten ${eurPlain(g.costs_base_cents)} + lening ${eurPlain(g.loan_cents || 0)}`, month_cents: g.costs_base_cents + (g.loan_cents || 0), week_cents: wk(g.costs_base_cents + (g.loan_cents || 0)) },
    { key: 'salary', label: '+ Loon', sub: 'loon voor jezelf erbij', salary_cents: g.own_salary_cents, month_cents: g.costs_salary_cents, week_cents: wk(g.costs_salary_cents) },
    { key: 'target', label: `${g.target_hours_per_day} uur per dag`, sub: 'goede maand', hpd: g.target_hours_per_day, month_cents: g.target_hours_per_day * exVat * g.open_days_per_month, week_cents: g.target_hours_per_day * exVat * g.open_days_per_week },
    { key: 'ultimate', label: `${g.ultimate_hours_per_day} uur per dag`, sub: 'uitstekende maand', hpd: g.ultimate_hours_per_day, month_cents: g.ultimate_hours_per_day * exVat * g.open_days_per_month, week_cents: g.ultimate_hours_per_day * exVat * g.open_days_per_week },
  ];
  return { g, steps, exVat, bad: { month_cents: g.bad_month_cents, week_cents: wk(g.bad_month_cents) } };
}
function rate(value, steps, bad, unit) {
  const level = (k) => (k === 'bad' ? bad[unit] : steps.find((x) => x.key === k)[unit]);
  for (const [k, key, label] of RATINGS) if (value >= level(k)) return { key, label };
  return { key: 'bad', label: 'Slecht' };
}
/**
 * Earnings (opbrengst) for the dashboard, all EXCLUDING VAT:
 * - private: bookings by customers, dated on the day of the session (future sessions included), after refunds;
 * - companies: a company that took a package brings its package price, every month, as long as it is a customer
 *   (from its start day; a cancelled company until the end of its last paid period). Per day that is the monthly price
 *   ÷ the days of that month, so a whole month is exactly the package price. Its fixed hours give the hours.
 * Everything booked or planned counts at once, whether the day has passed or not. Payment status is shown separately.
 */
function companyPackages(from, to) {
  const vatBp = S.getSetting('pricing').vat_rate_bp;
  const planned = new Set(all('SELECT DISTINCT corporate_account_id id FROM recurring_blocks WHERE active=1 AND corporate_account_id IS NOT NULL').map((x) => x.id));
  const accs = all(`SELECT a.id, a.status, a.created_at, a.current_period_end, p.monthly_price_cents c, p.hours_per_week hw,
      (SELECT MIN(period_start) FROM corporate_invoices i WHERE i.corporate_account_id=a.id) first_start
    FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id`).map((a) => ({
    ...a, ...vatSplit(a.c, vatBp), start: localDate(Math.min(a.created_at, a.first_start || a.created_at)), end: a.status === 'cancelled' ? localDate(a.current_period_end) : null,
  }));
  let net = 0; let vat = 0; let unplanned = 0; const seen = new Set();
  for (let d = localDate(from); localToUtc(d, 0) < to; d = addDays(d, 1)) {
    const y = +d.slice(0, 4); const m = +d.slice(5, 7); const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (const a of accs) {
      if (d < a.start || (a.end && d >= a.end)) continue;
      net += a.net / dim; vat += a.vat / dim; seen.add(a.id);
      // a package without a weekly plan yet: its hours (hours per week × 4 a month) are sold all the same, so they count
      if (!planned.has(a.id)) unplanned += (a.hw * 4) / dim;
    }
  }
  return { net_cents: Math.round(net), vat_cents: Math.round(vat), companies: seen.size, ids: [...seen], unplanned_hours: Math.round(unplanned * 100) / 100 };
}
/** Fixed company hours in the period (from the planning). */
function companyHours(from, to) {
  return get(`SELECT COALESCE(SUM((end_at - start_at) / 60000), 0) n FROM reservations
    WHERE type='blocked' AND status='confirmed' AND corporate_account_id IS NOT NULL AND start_at >= ? AND start_at < ?`, from, to).n / 60;
}
/** Private bookings dated on the SESSION day (also future sessions): paid amount, minus open-session settlements and refunds. */
function privateBySession(from, to) {
  const pay = get(`SELECT COALESCE(SUM(p.amount_cents),0) g, COALESCE(SUM(p.vat_cents),0) v FROM payments p JOIN reservations r ON r.id=p.reservation_id
    WHERE p.kind='booking' AND p.status IN ('succeeded','refunded','partially_refunded') AND r.start_at >= ? AND r.start_at < ?`, from, to);
  const back = get(`SELECT COALESCE(SUM(f.amount_cents),0) g, COALESCE(SUM(f.vat_cents),0) v FROM refunds f JOIN payments p ON p.id=f.payment_id JOIN reservations r ON r.id=p.reservation_id
    WHERE p.kind='booking' AND (f.reason IN ${SETTLED} OR f.reason IN ${REAL_REFUNDS}) AND f.status IN ('succeeded','pending') AND r.start_at >= ? AND r.start_at < ?`, from, to);
  const gross = pay.g - back.g; const vat = pay.v - back.v;
  return { gross_cents: gross, vat_cents: vat, net_cents: gross - vat, hours: rentedHours(from, to) };
}
/** Everything booked or planned in the period counts, on the day of the session, whether that day has passed or not. */
function earnings(from, to) {
  const priv = privateBySession(from, to);
  const pk = companyPackages(from, to);
  const plannedH = companyHours(from, to);
  const company = { net_cents: pk.net_cents, vat_cents: pk.vat_cents, planned_hours: plannedH, unplanned_hours: pk.unplanned_hours,
    hours: Math.round((plannedH + pk.unplanned_hours) * 100) / 100, companies: pk.companies, ids: pk.ids };
  company.gross_cents = company.net_cents + company.vat_cents;
  return { private: priv, company, net_cents: priv.net_cents + company.net_cents, vat_cents: priv.vat_cents + company.vat_cents };
}
/** Day / week / month view: per-day earnings (private, companies earned, companies expected) and the goal for the period. */
function earningsView(kind, date, now = Date.now()) {
  const { g, steps, bad, exVat } = goalSteps();
  let fromD; let toD; let label;
  if (kind === 'day') { fromD = date; toD = addDays(date, 1); }
  else if (kind === 'week') { fromD = weekStart(date); toD = addDays(fromD, 7); }
  else { fromD = `${date.slice(0, 7)}-01`; const y = +date.slice(0, 4); const m = +date.slice(5, 7); toD = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`; }
  const days = [];
  for (let d = fromD; d < toD; d = addDays(d, 1)) {
    const e = earnings(localToUtc(d, 0), localToUtc(addDays(d, 1), 0));
    days.push({ date: d, private_net_cents: e.private.net_cents, company_net_cents: e.company.net_cents,
      private_hours: e.private.hours, company_hours: e.company.hours, future: localToUtc(d, 0) > now, net_cents: e.net_cents });
  }
  const totals = earnings(localToUtc(fromD, 0), localToUtc(toD, 0));
  // per-day package shares are rounded: put the rounding difference on the last day, so the days add up to the total
  if (days.length) days[days.length - 1].company_net_cents += totals.company.net_cents - days.reduce((t, d) => t + d.company_net_cents, 0);
  const per = kind === 'month' ? 'month_cents' : 'week_cents';
  const scale = kind === 'day' ? 1 / g.open_days_per_week : 1;
  label = kind;
  // Occupancy (bezetting): booked + planned hours ÷ every bookable hour in the period (opening hours, 24/7 = 24 h a day)
  let open_hours = 0;
  for (let d = fromD; d < toD; d = addDays(d, 1)) open_hours += B.daySlots(d).reduce((t, x) => t + (x.end_at - x.start_at) / 3600000, 0);
  const booked_hours = Math.round((totals.private.hours + totals.company.hours) * 100) / 100;
  const pct = (h) => (open_hours ? Math.round((h / open_hours) * 1000) / 10 : 0);
  // A step's mark on the bar = the hours at which the revenue reaches that step: what is booked now, plus the money
  // still missing ÷ the private hourly price (or minus the surplus). Revenue includes the company packages, so the bar,
  // its marks and the status always agree with the euro figures above.
  const plan = goalPlan(fromD, toD, now);
  const need = (cents) => Math.max(0, booked_hours + (exVat ? (cents - totals.net_cents) / exVat : 0));
  const occupancy = { open_hours, booked_hours, private_hours: totals.private.hours, company_hours: totals.company.hours, pct: pct(booked_hours),
    price_ex_vat_cents: exVat, net_cents: totals.net_cents,
    // the marks are the plan's targets for this period (backlog of the month included), as in "Waar sta je"
    steps: plan.steps.map((x) => { const c = Math.max(0, x.target_cents); const h = need(c); return { key: x.key, label: x.label, cents: c, hours: Math.round(h * 10) / 10, pct: pct(h) }; }) };
  // per-day status, on money as well: the day's revenue against a day's share of each step (week step ÷ 7)
  const dayStep = (k) => plan.steps.find((x) => x.key === k).day_cents;
  for (const d of days) {
    const n = d.private_net_cents + d.company_net_cents; const be = dayStep('base'); const goal = dayStep('target');
    d.state = n < be ? 'bad' : n < goal * 0.95 ? 'below' : n <= goal * 1.05 ? 'on' : 'over';
    d.net_cents = n;
  }
  // who: private bookings (count) and the companies whose package counts in this period (one package each)
  const A = localToUtc(fromD, 0); const Z = localToUtc(toD, 0);
  totals.private.bookings = get("SELECT COUNT(*) n FROM reservations WHERE status='confirmed' AND type != 'blocked' AND start_at >= ? AND start_at < ?", A, Z).n;
  totals.company.list = totals.company.ids.length ? all(`SELECT a.id, a.name, p.name package, p.hours_per_week FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id
    WHERE a.id IN (${totals.company.ids.map(() => '?').join(',')}) ORDER BY a.name`, ...totals.company.ids) : [];
  delete totals.company.ids;
  return { kind, from: fromD, to: addDays(toD, -1), label, plan, current: localToUtc(fromD, 0) <= now && now < localToUtc(toD, 0), days, totals, occupancy,
    steps: plan.steps.map((x) => ({ key: x.key, label: x.label, sub: x.sub, cents: Math.max(0, x.target_cents) })),
    bad_cents: Math.round(bad[per] * scale) };
}
/** For the running period: revenue on the days before today and on today itself, to see whether you are on schedule. */
function scheduleSoFar(start, now) {
  const today = localDate(now); const t0 = localToUtc(today, 0);
  return { today, days_before: Math.round((Date.parse(today) - Date.parse(start)) / 86400000),
    before_cents: today > start ? earnings(localToUtc(start, 0), t0).net_cents : 0,
    today_cents: earnings(t0, localToUtc(addDays(today, 1), 0)).net_cents };
}
function goalsData(now = Date.now(), weeksBack = 26, monthsBack = 12) {
  const { g, steps, exVat, bad } = goalSteps();
  const ws = weekStart(localDate(now));
  const weeks = Array.from({ length: weeksBack }, (_, i) => {
    const start = addDays(ws, (i - weeksBack + 1) * 7);
    const a = localToUtc(start, 0); const b = localToUtc(addDays(start, 7), 0);
    const rev = earnings(a, b);
    const today = localDate(now);
    return { start, end: addDays(start, 6), days_left: i === weeksBack - 1 ? 7 - Math.round((Date.parse(today) - Date.parse(start)) / 86400000) : 0, current: i === weeksBack - 1, schedule: i === weeksBack - 1 ? scheduleSoFar(start, now) : null, net_cents: rev.net_cents, gross_cents: rev.net_cents + rev.vat_cents, hours: rev.private.hours + rev.company.hours,
      reached: steps.map((x) => rev.net_cents >= x.week_cents), rating: rate(rev.net_cents, steps, bad, 'week_cents') };
  });
  const p = parts(now);
  const months = Array.from({ length: monthsBack }, (_, i) => {
    const k = p.y * 12 + (p.m - 1) - (monthsBack - 1 - i);
    const y = Math.floor(k / 12); const m = (k % 12) + 1;
    const start = `${y}-${String(m).padStart(2, '0')}-01`;
    const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
    const a = localToUtc(start, 0); const b = localToUtc(next, 0);
    const rev = earnings(a, b);
    const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { start, days_left: i === monthsBack - 1 ? dim - p.d + 1 : 0, current: i === monthsBack - 1, schedule: i === monthsBack - 1 ? scheduleSoFar(start, now) : null, net_cents: rev.net_cents, gross_cents: rev.net_cents + rev.vat_cents, hours: rev.private.hours + rev.company.hours,
      reached: steps.map((x) => rev.net_cents >= x.month_cents), rating: rate(rev.net_cents, steps, bad, 'month_cents') };
  });
  // only show periods since the business started (first booking or payment)
  const first = get("SELECT MIN(t) t FROM (SELECT MIN(created_at) t FROM reservations WHERE type != 'blocked' UNION ALL SELECT MIN(created_at) FROM payments)").t || now;
  const fw = weekStart(localDate(first)); const fp = parts(first); const fm = `${fp.y}-${String(fp.m).padStart(2, '0')}-01`;
  return { settings: g, price_ex_vat_cents: exVat, steps, bad,
    weeks: weeks.filter((w) => w.current || w.start >= fw), months: months.filter((m) => m.current || m.start >= fm) };
}

r.get('/overview', (req, res) => {
  const now = Date.now();
  const today = localDate(now);
  const t0 = localToUtc(today, 0); const t1 = localToUtc(addDays(today, 1), 0);
  const ms = monthStart(now);
  // Occupancy: confirmed bookable slots over the last 30 days
  let slotsTotal = 0; let slotsBooked = 0;
  const hourCounts = {};
  for (let i = -30; i < 0; i++) {
    const d = addDays(today, i);
    const slots = B.daySlots(d);
    slotsTotal += slots.length;
  }
  const from30 = localToUtc(addDays(today, -30), 0);
  const booked = all("SELECT start_at FROM reservations WHERE status='confirmed' AND type != 'blocked' AND start_at >= ? AND start_at < ?", from30, t0);
  slotsBooked = booked.length;
  for (const b of all("SELECT start_at FROM reservations WHERE status='confirmed' AND type != 'blocked' AND start_at >= ?", now - 90 * 864e5)) {
    const h = localTime(b.start_at).slice(0, 2);
    hourCounts[h] = (hourCounts[h] || 0) + 1;
  }
  let next7Total = 0;
  for (let i = 0; i < 7; i++) next7Total += B.daySlots(addDays(today, i)).length;
  const next7Booked = get("SELECT COUNT(*) n FROM reservations WHERE status='confirmed' AND type != 'blocked' AND start_at >= ? AND start_at < ?", t0, localToUtc(addDays(today, 7), 0)).n;
  res.json({
    total_bookings: get("SELECT COUNT(*) n FROM reservations WHERE status='confirmed' AND type != 'blocked'").n,
    todays_bookings: all(`SELECT r.id, r.reference, r.type, r.start_at, r.end_at, r.capacity,
      (SELECT COUNT(*) FROM reservation_participants p WHERE p.reservation_id=r.id AND p.status='confirmed') participants,
      (SELECT pr.first_name || ' ' || pr.last_name FROM reservation_participants p JOIN customer_profiles pr ON pr.user_id=p.user_id WHERE p.reservation_id=r.id AND p.is_host=1 AND p.status='confirmed' LIMIT 1) host
      FROM reservations r WHERE r.status='confirmed' AND r.type != 'blocked' AND r.start_at >= ? AND r.start_at < ? ORDER BY r.start_at`, t0, t1),
    upcoming_count: get("SELECT COUNT(*) n FROM reservations WHERE status='confirmed' AND type != 'blocked' AND start_at > ?", now).n,
    month_revenue: revenueBetween(ms, now + 1),
    income: incomeOverview(now),
    company_payments: C.paymentControl(now),
    earnings: earningsView('month', localDate(now), now),
    customers: get("SELECT COUNT(*) n FROM users WHERE role != 'admin'").n,
    new_customers_30d: get("SELECT COUNT(*) n FROM users WHERE role != 'admin' AND created_at > ?", now - 30 * 864e5).n,
    corporate_clients: get("SELECT COUNT(*) n FROM corporate_accounts WHERE status='active'").n,
    occupancy_30d: slotsTotal ? slotsBooked / slotsTotal : 0,
    occupancy_next7: next7Total ? next7Booked / next7Total : 0,
    popular_hours: Object.entries(hourCounts).map(([h, n]) => ({ hour: h, count: n })).sort((a, b) => a.hour.localeCompare(b.hour)),
    revenue_14d: Array.from({ length: 14 }, (_, i) => {
      const d = addDays(today, i - 13);
      return { date: d, ...revenueBetween(localToUtc(d, 0), localToUtc(addDays(d, 1), 0)) };
    }),
    payments: { provider: P.provider(), mode: config.paymentMode },
    email: emailMode(),
    access: AC.providerStatus(),
    pending_refunds: get("SELECT COUNT(*) n FROM refunds WHERE status IN ('pending','failed')").n,
    wallet: walletStats(),
    unread_messages: get('SELECT COUNT(*) n FROM contact_messages WHERE handled=0').n,
    goals: goalsData(now),
  });
});

// ---------------------------------------------------------------- bookings
r.get('/bookings', (req, res) => {
  const q = req.query;
  const where = ['1=1']; const args = [];
  if (isDateStr(q.from)) { where.push('r.start_at >= ?'); args.push(localToUtc(q.from, 0)); }
  if (isDateStr(q.to)) { where.push('r.start_at < ?'); args.push(localToUtc(addDays(q.to, 1), 0)); }
  if (['private', 'shared', 'blocked'].includes(q.type)) { where.push('r.type = ?'); args.push(q.type); }
  if (['pending', 'confirmed', 'cancelled', 'expired'].includes(q.status)) { where.push('r.status = ?'); args.push(q.status); }
  else if (q.status !== 'all') where.push("r.status IN ('pending','confirmed','cancelled')");
  if (q.customer) { where.push('EXISTS (SELECT 1 FROM reservation_participants p WHERE p.reservation_id=r.id AND p.user_id=?)'); args.push(Number(q.customer)); }
  if (q.q) {
    where.push(`(r.reference LIKE ? OR EXISTS (SELECT 1 FROM reservation_participants p JOIN users u ON u.id=p.user_id JOIN customer_profiles pr ON pr.user_id=u.id
      WHERE p.reservation_id=r.id AND (u.email LIKE ? OR pr.first_name || ' ' || pr.last_name LIKE ?)))`);
    const like = `%${clean(q.q, 80)}%`; args.push(like, like, like);
  }
  const rows = all(`SELECT r.*,
      (SELECT COUNT(*) FROM reservation_participants p WHERE p.reservation_id=r.id AND p.status IN ('pending','confirmed')) participants,
      (SELECT pr.first_name || ' ' || pr.last_name FROM reservation_participants p JOIN customer_profiles pr ON pr.user_id=p.user_id WHERE p.reservation_id=r.id ORDER BY p.is_host DESC, p.joined_at LIMIT 1) host,
      (SELECT COALESCE(SUM(pay.amount_cents - pay.refunded_cents),0) FROM payments pay WHERE pay.reservation_id=r.id AND pay.status IN ('succeeded','partially_refunded','refunded')) collected_cents,
      (SELECT COUNT(*) FROM payments pay WHERE pay.reservation_id=r.id AND pay.status='pending') pending_payments,
      (SELECT COALESCE(SUM(p.corporate_minutes),0) FROM reservation_participants p WHERE p.reservation_id=r.id AND p.status='confirmed') corporate_minutes
    FROM reservations r WHERE ${where.join(' AND ')} ORDER BY r.start_at ${q.order === 'desc' ? 'DESC' : 'ASC'} LIMIT 500`, ...args);
  res.json({ bookings: rows.map((x) => ({ ...x, date: localDate(x.start_at), time: localTime(x.start_at) })) });
});
r.get('/bookings/:id', (req, res) => {
  const id = Number(req.params.id);
  const booking = B.reservationDetail(id, req.user.id, true);
  const pays = all('SELECT p.*, pr.first_name, pr.last_name FROM payments p LEFT JOIN customer_profiles pr ON pr.user_id=p.user_id WHERE p.reservation_id=? ORDER BY p.id', id);
  const refunds = all('SELECT f.* FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.reservation_id=? ORDER BY f.id', id);
  const creds = all('SELECT c.*, pr.first_name FROM access_credentials c LEFT JOIN customer_profiles pr ON pr.user_id=c.user_id WHERE c.reservation_id=?', id).map((c) => ({ ...c, token: undefined, state: AC.credentialState(c) }));
  res.json({ booking, payments: pays, refunds, credentials: creds });
});
r.post('/bookings', wrap(async (req, res) => {
  const b = req.body || {};
  const user = A.loadUser(Number(b.user_id));
  if (!user) fail(404, 'Customer not found');
  const mode = ['wallet', 'manual', 'complimentary'].includes(b.payment) ? b.payment : 'wallet';
  const out = await B.createBooking(user, { start_at: Number(b.start_at), type: b.type, code: b.code, duration_minutes: b.duration_minutes }, {
    admin: true, actorId: req.user.id, adminPayment: mode, complimentary: mode === 'complimentary', notes: clean(b.notes, 500) || null,
  });
  audit(req.user.id, 'admin.create_booking', 'reservation', out.reservation.id, { mode, user: user.id });
  res.status(201).json(out);
}));
r.post('/bookings/:id/move', wrap(async (req, res) => {
  B.moveReservation(req.user, Number(req.params.id), Number(req.body?.start_at));
  res.json({ booking: B.reservationDetail(Number(req.params.id), req.user.id, true) });
}));
r.patch('/bookings/:id', wrap(async (req, res) => {
  B.updateReservationMeta(req.user, Number(req.params.id), req.body || {});
  res.json({ booking: B.reservationDetail(Number(req.params.id), req.user.id, true) });
}));
r.post('/bookings/:id/cancel', wrap(async (req, res) => {
  B.cancelReservation(req.user, Number(req.params.id), clean(req.body?.reason, 300) || 'Cancelled by Privora');
  res.json({ booking: B.reservationDetail(Number(req.params.id), req.user.id, true) });
}));
r.post('/participants/:pid/cancel', wrap(async (req, res) => {
  const pct = req.body?.refund_percent == null ? 100 : Math.max(0, Math.min(100, Number(req.body.refund_percent)));
  B.cancelParticipant(req.user, Number(req.params.pid), { isAdmin: true, reason: clean(req.body?.reason, 300) || 'Cancelled by Privora', refundPercentOverride: pct });
  res.json({ ok: true });
}));
r.post('/block', wrap(async (req, res) => {
  res.status(201).json({ id: B.blockSlot(req.user, Number(req.body?.start_at), clean(req.body?.notes, 300), req.body?.corporate_account_id) });
}));
r.post('/block-range', (req, res) => {
  const b = req.body || {};
  res.status(201).json(B.blockRange(req.user, { date: b.date, from: b.from, to: b.to, notes: clean(b.notes, 300), corporate_account_id: b.corporate_account_id }));
});
r.delete('/block/:id', (req, res) => { B.unblock(req.user, Number(req.params.id)); res.json({ ok: true }); });
r.post('/block-many', (req, res) => {
  const b = req.body || {};
  res.status(201).json(B.blockMany(req.user, { start_ats: b.start_ats, notes: clean(b.notes, 300), corporate_account_id: b.corporate_account_id }));
});
r.post('/unblock-many', (req, res) => { res.json(B.unblockMany(req.user, req.body?.ids)); });
const companiesWithHours = () => all(`SELECT a.id, a.name, p.hours_per_week, p.name package_name,
    (SELECT COALESCE(SUM((CAST(substr(end_time,1,2) AS INTEGER)*60 + CAST(substr(end_time,4,2) AS INTEGER)) - (CAST(substr(start_time,1,2) AS INTEGER)*60 + CAST(substr(start_time,4,2) AS INTEGER))),0)
       FROM recurring_blocks b WHERE b.corporate_account_id=a.id AND b.active=1) planned_minutes_per_week
  FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id WHERE a.status != 'cancelled' ORDER BY a.name`);
/** Week calendar: 7 days × slots with what occupies each slot. */
r.get('/earnings', (req, res) => {
  const kind = ['day', 'week', 'month'].includes(req.query.kind) ? req.query.kind : 'month';
  res.json(earningsView(kind, isDateStr(req.query.date) ? req.query.date : localDate(Date.now())));
});
r.get('/week', (req, res) => {
  const start = weekStart(isDateStr(req.query.date) ? req.query.date : localDate(Date.now()));
  const now = Date.now();
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(start, i);
    const slots = B.daySlots(date);
    if (!slots.length) return { date, closed: true, slots: [] };
    const res2 = all(`SELECT r.id, r.reference, r.type, r.status, r.capacity, r.notes, r.recurring_id, r.corporate_account_id, r.start_at, r.end_at,
        (SELECT name FROM corporate_accounts a WHERE a.id=r.corporate_account_id) company,
        (SELECT COUNT(*) FROM reservation_participants p WHERE p.reservation_id=r.id AND p.status IN ('pending','confirmed')) participants,
        (SELECT pr.first_name || ' ' || pr.last_name FROM reservation_participants p JOIN customer_profiles pr ON pr.user_id=p.user_id WHERE p.reservation_id=r.id AND p.status IN ('pending','confirmed') ORDER BY p.is_host DESC LIMIT 1) host
      FROM reservations r WHERE r.status IN ('pending','confirmed') AND r.start_at < ? AND r.end_at > ?`, slots[slots.length - 1].end_at, slots[0].start_at);
    return { date, closed: false, slots: slots.map((s) => { const xs = res2.filter((x) => x.start_at < s.end_at && x.end_at > s.start_at).sort((a, b) => a.start_at - b.start_at); return { ...s, past: s.start_at <= now, reservation: xs[0] || null, reservations: xs }; }) };
  });
  res.json({ start, days, companies: companiesWithHours() });
});
r.get('/recurring-blocks', (req, res) => {
  res.json({
    rules: all(`SELECT b.*, a.name company,
        (SELECT COUNT(*) FROM reservations r WHERE r.recurring_id=b.id AND r.status='confirmed' AND r.start_at > ?) upcoming
      FROM recurring_blocks b LEFT JOIN corporate_accounts a ON a.id=b.corporate_account_id WHERE b.active=1
      ORDER BY CASE b.weekday WHEN 'mon' THEN 1 WHEN 'tue' THEN 2 WHEN 'wed' THEN 3 WHEN 'thu' THEN 4 WHEN 'fri' THEN 5 WHEN 'sat' THEN 6 ELSE 7 END, b.start_time`, Date.now()),
    companies: companiesWithHours(),
  });
});
r.post('/recurring-blocks', (req, res) => { res.status(201).json(B.createRecurring(req.user, req.body || {})); });
r.delete('/recurring-blocks/:id', (req, res) => { res.json(B.deleteRecurring(req.user, Number(req.params.id))); });

r.get('/day', (req, res) => {
  const date = isDateStr(req.query.date) ? req.query.date : localDate(Date.now());
  const av = B.getAvailability(date, null);
  const slots = B.daySlots(date).map((s) => {
    const rr = get(`SELECT r.id, r.reference, r.type, r.status, r.capacity, r.notes, r.recurring_id, r.corporate_account_id,
      (SELECT name FROM corporate_accounts a WHERE a.id=r.corporate_account_id) company,
      (SELECT COUNT(*) FROM reservation_participants p WHERE p.reservation_id=r.id AND p.status IN ('pending','confirmed')) participants,
      (SELECT pr.first_name || ' ' || pr.last_name FROM reservation_participants p JOIN customer_profiles pr ON pr.user_id=p.user_id WHERE p.reservation_id=r.id AND p.status IN ('pending','confirmed') ORDER BY p.is_host DESC LIMIT 1) host
      FROM reservations r WHERE r.status IN ('pending','confirmed') AND r.start_at < ? AND r.end_at > ?`, s.end_at, s.start_at);
    return { ...s, reservation: rr || null, past: s.start_at <= Date.now() };
  });
  res.json({ date, closed: av.closed, slots, companies: all("SELECT id, name FROM corporate_accounts WHERE status != 'cancelled' ORDER BY name") });
});

// ---------------------------------------------------------------- customers
r.get('/customers', (req, res) => {
  const like = `%${clean(req.query.q, 80)}%`;
  const rows = all(`SELECT u.id, u.email, u.role, u.status, u.email_verified_at, u.created_at, u.is_sample, p.first_name, p.last_name, p.phone, p.discount_eligible,
      (SELECT COUNT(*) FROM reservation_participants rp WHERE rp.user_id=u.id AND rp.status='confirmed') bookings,
      (SELECT COALESCE(SUM(amount_cents - refunded_cents),0) FROM payments pay WHERE pay.user_id=u.id AND pay.status IN ('succeeded','partially_refunded','refunded')) spent_cents,
      (SELECT a.name FROM corporate_employees e JOIN corporate_accounts a ON a.id=e.corporate_account_id WHERE e.user_id=u.id AND e.status='active' LIMIT 1) company
    FROM users u LEFT JOIN customer_profiles p ON p.user_id=u.id
    WHERE (u.email LIKE ? OR p.first_name || ' ' || p.last_name LIKE ? OR p.phone LIKE ?) ${req.query.role ? 'AND u.role = ?' : ''}
    ORDER BY u.created_at DESC LIMIT 500`, like, like, like, ...(req.query.role ? [req.query.role] : []));
  res.json({ customers: rows });
});
r.get('/customers/:id', (req, res) => {
  const id = Number(req.params.id);
  const u = A.loadUser(id);
  if (!u) fail(404, 'Customer not found');
  res.json({
    customer: { ...A.publicUser(u), discount_eligible: !!u.discount_eligible },
    bookings: B.myBookings(id).sort((a, b) => b.start_at - a.start_at),
    payments: all('SELECT * FROM payments WHERE user_id=? ORDER BY created_at DESC', id),
    refunds: all('SELECT f.* FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.user_id=? ORDER BY f.id DESC', id),
    discounts: all(`SELECT d.*, (SELECT COUNT(*) FROM discount_usages x WHERE x.code_id=d.id AND x.user_id=? AND x.status='used') used
      FROM discount_codes d WHERE d.assigned_user_id=? ORDER BY d.created_at DESC`, id, id),
    corporate: C.membershipFor(id),
    wallet: { balance_cents: W.balance(id), transactions: W.history(id, 200),
      card_refundable_cents: get("SELECT COALESCE(SUM(amount_cents - refunded_cents),0) n FROM payments WHERE user_id=? AND kind='wallet_topup' AND status IN ('succeeded','partially_refunded')", id).n },
    notifications: all('SELECT id, template, subject, status, created_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 30', id),
  });
});
r.patch('/customers/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  if (id === req.user.id && b.status === 'suspended') fail(400, 'You cannot suspend your own account');
  tx(() => {
    if (['active', 'suspended'].includes(b.status)) {
      run('UPDATE users SET status=?, updated_at=? WHERE id=?', b.status, Date.now(), id);
      if (b.status === 'suspended') run('DELETE FROM sessions WHERE user_id=?', id);
    }
    if (b.discount_eligible != null) run('UPDATE customer_profiles SET discount_eligible=? WHERE user_id=?', b.discount_eligible ? 1 : 0, id);
    if (b.notes != null) run('UPDATE customer_profiles SET notes=? WHERE user_id=?', clean(b.notes, 1000), id);
    if (b.role && A.ROLES[b.role]) run('UPDATE users SET role=? WHERE id=?', b.role, id);
    if (b.verify_email) run('UPDATE users SET email_verified_at=COALESCE(email_verified_at, ?) WHERE id=?', Date.now(), id);
    audit(req.user.id, 'admin.update_customer', 'user', id, b);
  });
  res.json({ ok: true });
}));
/** Wallet: manual credit/debit with a mandatory note (audited). */
r.post('/customers/:id/wallet/adjust', wrap(async (req, res) => {
  const id = Number(req.params.id);
  B.adjustWallet(req.user, id, Math.round(Number(req.body?.amount) * 100), req.body?.note);
  res.json({ balance_cents: W.balance(id) });
}));
/** Wallet: pay balance back to the customer's card by refunding top-ups (may cost a provider fee). */
r.post('/customers/:id/wallet/cashout', wrap(async (req, res) => {
  const id = Number(req.params.id);
  await B.cashOutWallet(req.user, id, Math.round(Number(req.body?.amount) * 100));
  res.json({ balance_cents: W.balance(id) });
}));
/** Create a personal discount code for a customer */
r.post('/customers/:id/discount', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const pct = Number(req.body?.percent); const days = Number(req.body?.days || 30);
  if (!(pct > 0 && pct <= 100)) fail(400, 'Percentage must be between 1 and 100');
  const code = D.generateCode('VIP');
  const until = Date.now() + days * 864e5;
  insert(`INSERT INTO discount_codes (code, description, kind, value, visibility, assigned_user_id, applies_to, valid_until, max_uses, max_uses_per_user, active, source, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, code, clean(req.body?.description) || 'Personal discount', 'percent', Math.round(pct * 100), 'personal', id, 'all', until, Number(req.body?.max_uses) || 1, Number(req.body?.max_uses) || 1, 1, 'manual', Date.now());
  notifyLater(id, 'discount_issued', { code, percent: pct, until: new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), reason: clean(req.body?.description) || 'A personal code from the Privora team.' });
  res.status(201).json({ code });
}));

// ---------------------------------------------------------------- finance
r.get('/finance', (req, res) => {
  const period = ['day', 'week', 'month'].includes(req.query.period) ? req.query.period : 'day';
  const today = localDate(Date.now());
  const buckets = [];
  if (period === 'day') for (let i = 29; i >= 0; i--) { const d = addDays(today, -i); buckets.push({ label: d, from: localToUtc(d, 0), to: localToUtc(addDays(d, 1), 0) }); }
  if (period === 'week') { const ws = weekStart(today); for (let i = 11; i >= 0; i--) { const d = addDays(ws, -7 * i); buckets.push({ label: d, from: localToUtc(d, 0), to: localToUtc(addDays(d, 7), 0) }); } }
  if (period === 'month') {
    const p = parts(Date.now());
    for (let i = 11; i >= 0; i--) {
      const dt = new Date(Date.UTC(p.y, p.m - 1 - i, 1)); const nx = new Date(Date.UTC(p.y, p.m - i, 1));
      const f = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-01`;
      const t = `${nx.getUTCFullYear()}-${String(nx.getUTCMonth() + 1).padStart(2, '0')}-01`;
      buckets.push({ label: f.slice(0, 7), from: localToUtc(f, 0), to: localToUtc(t, 0) });
    }
  }
  const series = buckets.map((b) => ({ label: b.label, ...revenueBetween(b.from, b.to) }));
  const t0 = localToUtc(today, 0); const ws = localToUtc(weekStart(today), 0);
  res.json({
    period, series,
    totals: {
      today: revenueBetween(t0, Date.now() + 1), week: revenueBetween(ws, Date.now() + 1),
      month: revenueBetween(monthStart(Date.now()), Date.now() + 1), all_time: revenueBetween(0, Date.now() + 1),
    },
    test_mode_share: get("SELECT COALESCE(SUM(amount_cents),0) n FROM payments WHERE mode='test' AND status IN ('succeeded','refunded','partially_refunded')").n,
    open_invoices: get("SELECT COUNT(*) n, COALESCE(SUM(amount_cents),0) total FROM corporate_invoices WHERE status='open'"),
    wallet: walletStats(),
    vat_quarters: vatQuarters(),
    sessions: sessionRevenue(),
  });
});
/**
 * Accounting (boekhouding) for a month, quarter or year:
 * - sales journal: booking payments (date paid), company invoices (invoice date), credit lines for refunds and
 *   open-session corrections (date of the refund) — the basis for the VAT return;
 * - VAT return grids (Belgium, indicative): 01/02/03 = base at 6/12/21%, 54 = VAT due, 49/64 = credit notes;
 * - money in and out (Stripe and bank), the customer wallet balance (prepaid, owed to customers) and open invoices.
 */
const REASON_NL = { cancellation: 'Annulering', shared_rebalance: 'Correctie open sessie', admin: 'Terugbetaling door beheer', late_payment: 'Te late betaling' };
function accountingPeriod(kind, date) {
  const y = +date.slice(0, 4); const m = +date.slice(5, 7); const pad = (n) => String(n).padStart(2, '0');
  const ym = (yy, mm) => { while (mm > 12) { mm -= 12; yy++; } while (mm < 1) { mm += 12; yy--; } return `${yy}-${pad(mm)}-01`; };
  if (kind === 'year') return { kind, from: `${y}-01-01`, to: `${y + 1}-01-01`, label: String(y), prev: `${y - 1}-01-01`, next: `${y + 1}-01-01` };
  if (kind === 'quarter') { const q = Math.floor((m - 1) / 3); const f = ym(y, q * 3 + 1); return { kind, from: f, to: ym(y, q * 3 + 4), label: `${q + 1}e kwartaal ${y}`, prev: ym(y, q * 3 - 2), next: ym(y, q * 3 + 4) }; }
  const f = ym(y, m); return { kind: 'month', from: f, to: ym(y, m + 1), label: f.slice(0, 7), prev: ym(y, m - 1), next: ym(y, m + 1) };
}
/**
 * Sales lines. opts.companyBy:
 * - 'invoice' (default, accounting / VAT): a company invoice on its invoice date;
 * - 'period' (dashboard overview): a company invoice in the period that holds the MIDDLE of its billing period, i.e.
 *   the month it mostly covers. Billing periods follow each other month by month, so a company has exactly one invoice
 *   per month, also when the next one was already made in advance. opts.companyTo: end for these (not capped at now).
 */
function salesLines(from, to, opts = {}) {
  const byPeriod = opts.companyBy === 'period'; const cTo = opts.companyTo || to;
  const name = (f, l, e) => `${f || ''} ${l || ''}`.trim() || e || '—';
  const lines = [];
  for (const x of all(`SELECT p.reference, COALESCE(p.paid_at, p.created_at) at, p.amount_cents g, p.vat_cents v, p.net_cents n, p.vat_rate_bp bp, p.provider, p.mode, p.is_sample,
      r.id rid, r.status rstatus, r.reference res, r.start_at, r.end_at, r.type rtype, pr.first_name, pr.last_name, u.email FROM payments p LEFT JOIN reservations r ON r.id=p.reservation_id
      LEFT JOIN users u ON u.id=p.user_id LEFT JOIN customer_profiles pr ON pr.user_id=p.user_id
      WHERE p.kind='booking' AND p.status IN ('succeeded','refunded','partially_refunded') AND COALESCE(p.paid_at, p.created_at) >= ? AND COALESCE(p.paid_at, p.created_at) < ?`, from, to)) {
    lines.push({ date: x.at, doc: x.reference, kind: 'private', customer: name(x.first_name, x.last_name, x.email), text: `${x.rtype === 'shared' ? 'Open sessie' : 'Privésessie'} ${x.start_at ? `${localDate(x.start_at)} ${localTime(x.start_at)}` : ''} · ${x.res || ''}`.trim(),
      reservation_id: x.rid, reservation_status: x.rstatus, hours: x.start_at ? (x.end_at - x.start_at) / 3600000 : 0, net_cents: x.n, vat_cents: x.v, gross_cents: x.g, vat_rate_bp: x.bp, paid_via: x.provider === 'wallet' ? 'tegoed' : x.provider === 'manual' ? 'manueel' : 'kaart', test: x.mode === 'test' || !!x.is_sample });
  }
  for (const x of all(`SELECT i.number, i.created_at, i.amount_cents g, i.vat_cents v, i.net_cents n, i.vat_rate_bp bp, i.status, i.paid_at, i.period_start, i.period_end, i.is_sample, a.id aid, a.name, a.vat_number, p.name pkg
      FROM corporate_invoices i JOIN corporate_accounts a ON a.id=i.corporate_account_id LEFT JOIN corporate_packages p ON p.id=i.package_id
      WHERE i.status != 'void' AND ${byPeriod ? '(i.period_start + i.period_end) / 2' : 'i.created_at'} >= ? AND ${byPeriod ? '(i.period_start + i.period_end) / 2' : 'i.created_at'} < ?`, from, byPeriod ? cTo : to)) {
    lines.push({ date: byPeriod ? Math.floor((x.period_start + x.period_end) / 2) : x.created_at, doc: x.number, kind: 'company', customer: x.name, account_id: x.aid, vat_number: x.vat_number, package: x.pkg || 'Pakket', period_start: x.period_start, period_end: x.period_end, text: `Pakket ${x.pkg || ''} · ${localDate(x.period_start)} – ${localDate(x.period_end)}`,
      net_cents: x.n, vat_cents: x.v, gross_cents: x.g, vat_rate_bp: x.bp, paid: x.status === 'paid', paid_at: x.paid_at, test: !!x.is_sample });
  }
  for (const x of all(`SELECT f.created_at, f.amount_cents g, f.vat_cents v, f.net_cents n, f.reason, f.provider_refund_id, p.reference, p.vat_rate_bp bp, p.mode, p.is_sample, pr.first_name, pr.last_name, u.email
      FROM refunds f JOIN payments p ON p.id=f.payment_id LEFT JOIN users u ON u.id=p.user_id LEFT JOIN customer_profiles pr ON pr.user_id=p.user_id
      WHERE p.kind='booking' AND (f.reason IN ${SETTLED} OR f.reason IN ${REAL_REFUNDS}) AND f.status IN ('succeeded','pending') AND f.created_at >= ? AND f.created_at < ?`, from, to)) {
    lines.push({ date: x.created_at, doc: `CN-${x.reference}`, kind: 'credit', customer: name(x.first_name, x.last_name, x.email), text: `${REASON_NL[x.reason] || x.reason} · bij ${x.reference}${x.provider_refund_id === 'wallet' ? ' · naar tegoed' : ''}`,
      net_cents: -x.n, vat_cents: -x.v, gross_cents: -x.g, vat_rate_bp: x.bp, test: x.mode === 'test' || !!x.is_sample });
  }
  lines.sort((a, b) => a.date - b.date);
  return lines;
}
const sumLines = (arr) => arr.reduce((t, x) => ({ net_cents: t.net_cents + x.net_cents, vat_cents: t.vat_cents + x.vat_cents, gross_cents: t.gross_cents + x.gross_cents, n: t.n + 1 }), { net_cents: 0, vat_cents: 0, gross_cents: 0, n: 0 });
/** Sales of a period split into private (bookings minus their credit notes) and companies (invoices). */
function salesSummary(from, to, hoursTo = to, opts = {}) {
  const L = salesLines(from, to, opts);
  const priv = sumLines(L.filter((x) => x.kind !== 'company'));
  const comp = sumLines(L.filter((x) => x.kind === 'company'));
  const paid = L.filter((x) => x.kind === 'company' && x.paid).reduce((t, x) => t + x.gross_cents, 0);
  // bookings: each session once (an open session has a payment per person), cancelled ones left out
  const sessions = new Map();
  for (const x of L) if (x.kind === 'private' && x.reservation_id && x.reservation_status !== 'cancelled') sessions.set(x.reservation_id, x.hours);
  // per company (not per invoice): a company can get two invoices in one month (its first period and the next one in advance)
  const byCo = new Map();
  for (const x of L) if (x.kind === 'company') {
    const c = byCo.get(x.account_id) || { name: x.customer, package: x.package, invoices: 0, periods: [] };
    c.invoices++; c.periods.push(`${localDate(x.period_start)} – ${localDate(x.period_end)}`); byCo.set(x.account_id, c);
  }
  const companies = [...byCo.values()];
  const packages = {};
  for (const c of companies) packages[c.package] = (packages[c.package] || 0) + 1;
  return { individual: { ...priv, bookings: sessions.size, hours: [...sessions.values()].reduce((t, h) => t + h, 0) },
    corporate: { ...comp, paid_gross_cents: paid, companies, packages: Object.entries(packages).map(([name, n]) => ({ name, n })), hours: earnings(from, hoursTo).company.hours }, total: sumLines(L) };
}
function accounting(kind, date) {
  const P = accountingPeriod(kind, date);
  const from = localToUtc(P.from, 0); const to = localToUtc(P.to, 0);
  const lines = salesLines(from, to);
  const sum = (arr) => arr.reduce((t, x) => ({ net_cents: t.net_cents + x.net_cents, vat_cents: t.vat_cents + x.vat_cents, gross_cents: t.gross_cents + x.gross_cents, n: t.n + 1 }), { net_cents: 0, vat_cents: 0, gross_cents: 0, n: 0 });
  const by = { private: sum(lines.filter((x) => x.kind === 'private')), company: sum(lines.filter((x) => x.kind === 'company')), credit: sum(lines.filter((x) => x.kind === 'credit')) };
  const total = sum(lines);
  // VAT return grids (indicative)
  const grid = { '01': 0, '02': 0, '03': 0, 49: 0, 54: 0, 64: 0 };
  for (const x of lines) {
    if (x.kind === 'credit') { grid[49] -= x.net_cents; grid[64] -= x.vat_cents; continue; }
    const g = x.vat_rate_bp === 600 ? '01' : x.vat_rate_bp === 1200 ? '02' : '03';
    grid[g] += x.net_cents; grid[54] += x.vat_cents;
  }
  // money in and out
  const cardIn = get(`SELECT COALESCE(SUM(amount_cents),0) g, COUNT(*) n FROM payments WHERE provider IN ('stripe','test') AND kind IN ('booking','wallet_topup') AND status IN ('succeeded','refunded','partially_refunded') AND COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) < ?`, from, to);
  const bankIn = get(`SELECT COALESCE(SUM(amount_cents),0) g, COUNT(*) n FROM corporate_invoices WHERE status='paid' AND paid_at >= ? AND paid_at < ?`, from, to);
  const cardOut = get(`SELECT COALESCE(SUM(f.amount_cents),0) g, COUNT(*) n FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.provider IN ('stripe','test') AND COALESCE(f.provider_refund_id,'') != 'wallet' AND f.status='succeeded' AND f.created_at >= ? AND f.created_at < ?`, from, to);
  const otherIn = get(`SELECT COALESCE(SUM(amount_cents),0) g, COUNT(*) n FROM payments WHERE provider='manual' AND kind IN ('booking','wallet_topup') AND status IN ('succeeded','refunded','partially_refunded') AND COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) < ?`, from, to);
  const money = { card_in_cents: cardIn.g, card_in_n: cardIn.n, bank_in_cents: bankIn.g, bank_in_n: bankIn.n, other_in_cents: otherIn.g, other_in_n: otherIn.n, card_out_cents: cardOut.g, card_out_n: cardOut.n, net_cents: cardIn.g + bankIn.g + otherIn.g - cardOut.g };
  // customer wallet (prepaid balance = a debt to customers until it is spent)
  const wt = (type) => get('SELECT COALESCE(SUM(amount_cents),0) n FROM wallet_transactions WHERE type=? AND created_at >= ? AND created_at < ?', type, from, to).n;
  const wallet = { opening_cents: get('SELECT COALESCE(SUM(amount_cents),0) n FROM wallet_transactions WHERE created_at < ?', from).n,
    topup_cents: wt('topup'), booking_cents: wt('booking'), refund_cents: wt('refund'), adjustment_cents: wt('adjustment'), cashout_cents: wt('cashout') };
  wallet.closing_cents = wallet.opening_cents + wallet.topup_cents + wallet.booking_cents + wallet.refund_cents + wallet.adjustment_cents + wallet.cashout_cents;
  const open = all(`SELECT i.*, a.name company FROM corporate_invoices i JOIN corporate_accounts a ON a.id=i.corporate_account_id WHERE i.status='open' ORDER BY i.due_at`).map((i) => C.withState(i));
  return { period: P, lines, by, total, vat_grid: grid, vat_payable_cents: grid[54] - grid[64], money, wallet, open_invoices: open,
    has_test: lines.some((x) => x.test) };
}
r.get('/accounting', (req, res) => {
  const kind = ['month', 'quarter', 'year'].includes(req.query.kind) ? req.query.kind : 'month';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : localDate(Date.now());
  const A = accounting(kind, date);
  if (req.query.format === 'csv') {
    const c = (v) => { const t = String(v ?? ''); return /[";\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const e = (n) => (n / 100).toFixed(2).replace('.', ',');
    const KIND = { private: 'Privéboeking', company: 'Bedrijfsfactuur', credit: 'Creditnota' };
    const rows = [['Datum', 'Document', 'Soort', 'Klant', 'Btw-nummer', 'Omschrijving', 'Excl. btw', 'Btw', 'Incl. btw', 'Btw %', 'Betaald via / status', 'Test'].join(';')];
    for (const x of A.lines) rows.push([localDate(x.date), x.doc, KIND[x.kind], x.customer, x.vat_number || '', x.text, e(x.net_cents), e(x.vat_cents), e(x.gross_cents), (x.vat_rate_bp / 100).toString().replace('.', ','),
      x.kind === 'company' ? (x.paid ? `betaald ${localDate(x.paid_at)}` : 'open') : (x.paid_via || ''), x.test ? 'ja' : ''].map(c).join(';'));
    rows.push(['', '', '', '', '', 'Totaal', e(A.total.net_cents), e(A.total.vat_cents), e(A.total.gross_cents), '', '', ''].join(';'));
    res.set('Content-Disposition', `attachment; filename="privora-verkoopdagboek-${A.period.from.slice(0, 7)}-${A.period.kind}.csv"`);
    return res.type('text/csv; charset=utf-8').send('﻿' + rows.join('\r\n'));
  }
  res.json(A);
});
function vatQuarters() {
  const p = parts(Date.now());
  const out = [];
  for (let i = 0; i < 4; i++) {
    let q = Math.floor((p.m - 1) / 3) - i; let y = p.y;
    while (q < 0) { q += 4; y -= 1; }
    const f = `${y}-${String(q * 3 + 1).padStart(2, '0')}-01`;
    const nx = q === 3 ? `${y + 1}-01-01` : `${y}-${String(q * 3 + 4).padStart(2, '0')}-01`;
    out.push({ label: `${y} Q${q + 1}`, ...revenueBetween(localToUtc(f, 0), localToUtc(nx, 0)) });
  }
  return out;
}
/** One line per session: revenue net of open-session settlements, real refunds shown separately. */
function sessionRevenue() {
  return all(`SELECT r.id, r.reference, r.type, r.status, r.start_at, r.created_at, r.price_cents, r.is_sample,
      (SELECT COUNT(*) FROM reservation_participants x WHERE x.reservation_id=r.id AND x.status='confirmed') participants,
      (SELECT COALESCE(SUM(x.corporate_minutes),0) FROM reservation_participants x WHERE x.reservation_id=r.id AND x.status IN ('confirmed','cancelled')) corporate_minutes,
      (SELECT COALESCE(SUM(p.amount_cents),0) FROM payments p WHERE p.reservation_id=r.id AND p.kind='booking' AND p.status IN ('succeeded','refunded','partially_refunded')) paid,
      (SELECT COALESCE(SUM(p.vat_cents),0) FROM payments p WHERE p.reservation_id=r.id AND p.kind='booking' AND p.status IN ('succeeded','refunded','partially_refunded')) paid_vat,
      (SELECT COALESCE(SUM(f.amount_cents),0) FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.reservation_id=r.id AND f.reason IN ${SETTLED}) settled,
      (SELECT COALESCE(SUM(f.vat_cents),0) FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.reservation_id=r.id AND f.reason IN ${SETTLED}) settled_vat,
      (SELECT COALESCE(SUM(f.amount_cents),0) FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.reservation_id=r.id AND f.reason IN ${REAL_REFUNDS}) refunded,
      (SELECT COALESCE(SUM(f.vat_cents),0) FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.reservation_id=r.id AND f.reason IN ${REAL_REFUNDS}) refunded_vat
    FROM reservations r WHERE r.type != 'blocked' AND r.status IN ('confirmed','cancelled') ORDER BY r.created_at DESC LIMIT 200`)
    .map((x) => ({
      id: x.id, reference: x.reference, type: x.type, status: x.status, start_at: x.start_at, booked_at: x.created_at, is_sample: x.is_sample,
      participants: x.participants, corporate_minutes: x.corporate_minutes, price_cents: x.price_cents,
      revenue_cents: x.paid - x.settled - x.refunded, vat_cents: x.paid_vat - x.settled_vat - x.refunded_vat, refunded_cents: x.refunded,
    }));
}
r.get('/transactions', (req, res) => {
  const rows = all(`SELECT p.*, pr.first_name, pr.last_name, u.email, r.reference reservation_reference FROM payments p
    LEFT JOIN users u ON u.id=p.user_id LEFT JOIN customer_profiles pr ON pr.user_id=p.user_id LEFT JOIN reservations r ON r.id=p.reservation_id
    WHERE p.status != 'expired' ORDER BY p.created_at DESC LIMIT 1000`);
  // Open-session price-drop settlements are part of the session, not refunds: they are not listed here.
  const refunds = all(`SELECT f.*, p.reference payment_reference, pr.first_name, pr.last_name FROM refunds f JOIN payments p ON p.id=f.payment_id
    LEFT JOIN customer_profiles pr ON pr.user_id=p.user_id WHERE f.reason NOT IN ${SETTLED} ORDER BY f.created_at DESC LIMIT 500`);
  if (req.query.format === 'csv') {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['reference', 'date', 'customer', 'email', 'description', 'status', 'provider', 'mode', 'gross_eur', 'vat_eur', 'net_eur', 'vat_rate', 'discount_eur', 'refunded_eur'].join(',')];
    for (const p of rows) lines.push([p.reference, new Date(p.paid_at || p.created_at).toISOString(), `${p.first_name || ''} ${p.last_name || ''}`, p.email, p.description, p.status, p.provider, p.mode, (p.amount_cents / 100).toFixed(2), (p.vat_cents / 100).toFixed(2), (p.net_cents / 100).toFixed(2), (p.vat_rate_bp / 100).toFixed(2), (p.discount_cents / 100).toFixed(2), (p.refunded_cents / 100).toFixed(2)].map(esc).join(','));
    res.set('Content-Disposition', `attachment; filename="privora-transactions-${localDate(Date.now())}.csv"`);
    return res.type('text/csv').send(lines.join('\n'));
  }
  res.json({ payments: rows, refunds });
});
r.post('/refunds/:id/retry', wrap(async (req, res) => {
  run("UPDATE refunds SET status='pending', error=NULL WHERE id=? AND status='failed'", Number(req.params.id));
  await P.processRefund(Number(req.params.id));
  res.json({ refund: get('SELECT * FROM refunds WHERE id=?', Number(req.params.id)) });
}));

// ---------------------------------------------------------------- discounts
r.get('/discounts', (req, res) => {
  res.json({
    discounts: all(`SELECT d.*, pr.first_name, pr.last_name, u.email assigned_email, a.name company,
      (SELECT COUNT(*) FROM discount_usages x WHERE x.code_id=d.id AND x.status='used') used,
      (SELECT COALESCE(SUM(amount_cents),0) FROM discount_usages x WHERE x.code_id=d.id AND x.status='used') discounted_cents
      FROM discount_codes d LEFT JOIN users u ON u.id=d.assigned_user_id LEFT JOIN customer_profiles pr ON pr.user_id=d.assigned_user_id
      LEFT JOIN corporate_accounts a ON a.id=d.corporate_account_id ORDER BY d.created_at DESC`),
    loyalty: S.getSetting('loyalty'),
  });
});
function discountInput(b, existing) {
  const o = {};
  if (!existing || b.code != null) {
    o.code = clean(b.code, 40).toUpperCase();
    if (!/^[A-Z0-9-]{3,40}$/.test(o.code)) fail(400, 'Code must be 3–40 characters: letters, numbers or dashes');
  }
  const kind = b.kind ?? existing?.kind;
  if (!['percent', 'fixed'].includes(kind)) fail(400, 'Choose percentage or fixed amount');
  o.kind = kind;
  if (b.value != null) {
    const v = Number(b.value);
    if (kind === 'percent' && !(v > 0 && v <= 100)) fail(400, 'Percentage must be between 0 and 100');
    if (kind === 'fixed' && !(v > 0 && v <= 10000)) fail(400, 'Amount must be positive');
    o.value = Math.round(v * 100); // percent -> bp, euro -> cents
  } else if (!existing) fail(400, 'Value is required');
  const vis = b.visibility ?? existing?.visibility ?? 'public';
  if (!['public', 'personal'].includes(vis) && !(existing && existing.visibility === 'corporate')) fail(400, 'Invalid visibility');
  o.visibility = vis;
  if (vis === 'personal') {
    const uid = Number(b.assigned_user_id ?? existing?.assigned_user_id);
    if (!get('SELECT 1 FROM users WHERE id=?', uid)) fail(400, 'Choose the customer this personal code belongs to');
    o.assigned_user_id = uid;
  } else if (vis === 'public') o.assigned_user_id = null;
  if (b.applies_to != null) { if (!['all', 'private', 'shared'].includes(b.applies_to)) fail(400, 'Invalid scope'); o.applies_to = b.applies_to; }
  const ts = (v) => (v ? (isDateStr(v) ? localToUtc(v, 0) : Number(v)) : null);
  if ('valid_from' in b) o.valid_from = ts(b.valid_from);
  if ('valid_until' in b) o.valid_until = b.valid_until ? (isDateStr(b.valid_until) ? localToUtc(addDays(b.valid_until, 1), 0) - 1 : Number(b.valid_until)) : null;
  if ('max_uses' in b) o.max_uses = b.max_uses === '' || b.max_uses == null ? null : Math.max(1, Number(b.max_uses));
  if ('max_uses_per_user' in b) o.max_uses_per_user = b.max_uses_per_user === '' || b.max_uses_per_user == null ? null : Math.max(1, Number(b.max_uses_per_user));
  if ('description' in b) o.description = clean(b.description, 200);
  if ('active' in b) o.active = b.active ? 1 : 0;
  return o;
}
r.post('/discounts', wrap(async (req, res) => {
  const o = discountInput(req.body || {}, null);
  if (get('SELECT 1 FROM discount_codes WHERE code=?', o.code)) fail(409, 'This code already exists');
  const id = insert(`INSERT INTO discount_codes (code, description, kind, value, visibility, assigned_user_id, applies_to, valid_from, valid_until, max_uses, max_uses_per_user, active, source, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, o.code, o.description || null, o.kind, o.value, o.visibility, o.assigned_user_id || null, o.applies_to || 'all',
  o.valid_from ?? null, o.valid_until ?? null, o.max_uses ?? null, o.max_uses_per_user ?? null, o.active ?? 1, 'manual', Date.now());
  if (o.visibility === 'personal') {
    const code = get('SELECT * FROM discount_codes WHERE id=?', id);
    notifyLater(o.assigned_user_id, 'discount_issued', { code: code.code, percent: code.kind === 'percent' ? code.value / 100 : 0, until: code.valid_until ? new Date(code.valid_until).toLocaleDateString('en-GB') : 'further notice', reason: code.description || 'A personal code from the Privora team.' });
  }
  audit(req.user.id, 'admin.create_discount', 'discount', id, o);
  res.status(201).json({ id });
}));
r.patch('/discounts/:id', wrap(async (req, res) => {
  const ex = get('SELECT * FROM discount_codes WHERE id=?', Number(req.params.id));
  if (!ex) fail(404, 'Not found');
  const o = discountInput(req.body || {}, ex);
  delete o.code;
  const keys = Object.keys(o);
  if (keys.length) run(`UPDATE discount_codes SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`, ...keys.map((k) => o[k]), ex.id);
  audit(req.user.id, 'admin.update_discount', 'discount', ex.id, o);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- corporate
r.get('/corporate/packages', (req, res) => res.json({ packages: all('SELECT * FROM corporate_packages ORDER BY sort, id') }));
function packageInput(b) {
  const o = {};
  if (b.name != null) { o.name = clean(b.name, 60); if (!o.name) fail(400, 'Name required'); }
  if (b.code != null) { o.code = clean(b.code, 30).toUpperCase(); if (!/^[A-Z0-9_-]{2,30}$/.test(o.code)) fail(400, 'Invalid code'); }
  if (b.monthly_price != null) { o.monthly_price_cents = Math.round(Number(b.monthly_price) * 100); if (!(o.monthly_price_cents >= 0)) fail(400, 'Invalid price'); }
  if (b.hours_per_week != null) { o.hours_per_week = Number(b.hours_per_week); if (!(o.hours_per_week > 0 && o.hours_per_week <= 168)) fail(400, 'Invalid hours'); }
  if (b.reference_hourly != null) o.reference_hourly_cents = Math.round(Number(b.reference_hourly) * 100);
  if (b.days_per_week != null) { o.days_per_week = Math.round(Number(b.days_per_week)); if (!(o.days_per_week >= 1 && o.days_per_week <= 7)) fail(400, 'Kies 1 tot 7 dagen per week'); }
  if (b.session_hours != null) { o.session_hours = Number(b.session_hours); if (!(o.session_hours > 0 && o.session_hours <= 24)) fail(400, 'Ongeldige sessieduur'); }
  if (b.package_discount_percent != null) { o.package_discount_bp = Math.round(Number(b.package_discount_percent) * 100); if (!(o.package_discount_bp >= 0 && o.package_discount_bp < 10000)) fail(400, 'Ongeldige pakketkorting'); }
  if (b.employee_discount_percent != null) { o.employee_discount_bp = Math.round(Number(b.employee_discount_percent) * 100); if (!(o.employee_discount_bp >= 0 && o.employee_discount_bp <= 10000)) fail(400, 'Invalid discount'); }
  if (b.description != null) o.description = clean(b.description, 500);
  if (b.active != null) o.active = b.active ? 1 : 0;
  if (b.sort != null) o.sort = Number(b.sort) || 0;
  return o;
}
/**
 * A package with days per week and a session length is priced from them: hours per week = days × hours,
 * monthly price = hours per week × 4 weeks × hourly price excl. VAT − package discount, stored incl. VAT like every price.
 */
function pricePackage(id) {
  const p = get('SELECT * FROM corporate_packages WHERE id=?', id);
  if (!p || !p.days_per_week || !p.session_hours) return;
  const bp = S.getSetting('pricing').vat_rate_bp;
  const h = p.days_per_week * p.session_hours;
  const net = h * 4 * p.reference_hourly_cents * (1 - (p.package_discount_bp || 0) / 10000);
  run('UPDATE corporate_packages SET hours_per_week=?, monthly_price_cents=? WHERE id=?', h, Math.round((net * (10000 + bp)) / 10000), id);
}
r.post('/corporate/packages', wrap(async (req, res) => {
  const o = packageInput(req.body || {});
  if (o.days_per_week && o.session_hours) { o.hours_per_week = o.days_per_week * o.session_hours; o.monthly_price_cents ??= 0; }
  for (const k of ['name', 'code', 'monthly_price_cents', 'hours_per_week']) if (o[k] == null) fail(400, `${k} is required`);
  const id = insert(`INSERT INTO corporate_packages (code, name, monthly_price_cents, hours_per_week, reference_hourly_cents, employee_discount_bp, description, active, sort)
    VALUES (?,?,?,?,?,?,?,?,?)`, o.code, o.name, o.monthly_price_cents, o.hours_per_week, o.reference_hourly_cents || 0, o.employee_discount_bp || 0, o.description || null, o.active ?? 1, o.sort || 0);
  if (o.days_per_week && o.session_hours) { run('UPDATE corporate_packages SET days_per_week=?, session_hours=?, package_discount_bp=? WHERE id=?', o.days_per_week, o.session_hours, o.package_discount_bp || 0, id); pricePackage(id); }
  res.status(201).json({ id });
}));
r.patch('/corporate/packages/:id', wrap(async (req, res) => {
  const o = packageInput(req.body || {});
  const keys = Object.keys(o);
  if (keys.length) run(`UPDATE corporate_packages SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`, ...keys.map((k) => o[k]), Number(req.params.id));
  pricePackage(Number(req.params.id));
  for (const a of all('SELECT id FROM corporate_accounts WHERE package_id=?', Number(req.params.id))) C.syncEmployeeCode(a.id);
  audit(req.user.id, 'admin.update_package', 'corporate_package', Number(req.params.id), o);
  res.json({ ok: true });
}));
r.get('/corporate/accounts', (req, res) => {
  const today = localDate(Date.now());
  res.json({
    accounts: all(`SELECT a.*, p.name package_name, p.monthly_price_cents, p.hours_per_week, p.days_per_week, p.session_hours,
      (SELECT COUNT(*) FROM corporate_employees e WHERE e.corporate_account_id=a.id AND e.status='active') employees,
      (SELECT COUNT(*) FROM corporate_employees e WHERE e.corporate_account_id=a.id AND e.status='invited') invited,
      (SELECT COALESCE(SUM((CAST(substr(end_time,1,2) AS INTEGER)*60 + CAST(substr(end_time,4,2) AS INTEGER)) - (CAST(substr(start_time,1,2) AS INTEGER)*60 + CAST(substr(start_time,4,2) AS INTEGER))),0)
         FROM recurring_blocks b WHERE b.corporate_account_id=a.id AND b.active=1) planned_minutes_per_week
      FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id ORDER BY a.created_at DESC`).map((a) => ({ ...a, balance: C.balance(a.id, today), payment: C.accountPayment(a.id) })),
  });
});
/** Weekly fixed hours of a company (planner) and saving that pattern as recurring blocks. */
r.get('/corporate/accounts/:id/plan', (req, res) => { res.json(B.companyPattern(Number(req.params.id))); });
r.put('/corporate/accounts/:id/plan', (req, res) => {
  const b = req.body || {};
  res.json(B.saveCompanyPattern(req.user, Number(req.params.id), { hours: b.hours, valid_from: b.valid_from, valid_until: b.valid_until || null, note: clean(b.note, 200) }));
});
r.post('/corporate/accounts', wrap(async (req, res) => {
  const b = req.body || {};
  const name = clean(b.name, 120); const email = clean(b.billing_email, 200).toLowerCase();
  if (!name) fail(400, 'Company name required');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) fail(400, 'Valid billing email required');
  const pkg = get('SELECT * FROM corporate_packages WHERE id=? AND active=1', Number(b.package_id));
  if (!pkg) fail(400, 'Choose an active package');
  const start = Date.now(); const end = C.addMonths(start, 1);
  const id = tx(() => {
    const aid = insert(`INSERT INTO corporate_accounts (name, vat_number, billing_email, contact_name, package_id, status, current_period_start, current_period_end, auto_renew, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, name, clean(b.vat_number, 40) || null, email, clean(b.contact_name, 120) || null, pkg.id, 'active', start, end, b.auto_renew === false ? 0 : 1, Date.now());
    C.syncEmployeeCode(aid);
    C.createInvoice(aid, start, end);
    if (b.access_pin != null && String(b.access_pin).trim() !== '') AC.setCompanyPin(aid, b.access_pin); else AC.companyPin(aid);
    return aid;
  });
  if (b.admin_email) inviteEmployee(id, b.admin_email, 'admin');
  audit(req.user.id, 'admin.create_corporate', 'corporate_account', id, { name, package: pkg.code });
  res.status(201).json({ id });
}));
r.get('/corporate/accounts/:id', (req, res) => {
  const s = C.accountSummary(Number(req.params.id));
  if (!s) fail(404, 'Account not found');
  res.json({ ...s, access: { pin: AC.companyPin(s.account.id), ...AC.companyWindow(s.account.id) } });
});
/** New company door code (e.g. when the old one was shared outside the company). The old code stops working at once. */
r.post('/corporate/accounts/:id/access-pin', (req, res) => {
  const id = Number(req.params.id);
  if (!get('SELECT 1 FROM corporate_accounts WHERE id=?', id)) fail(404, 'Not found');
  const own = req.body?.pin != null && String(req.body.pin).trim() !== '';
  const pin = own ? AC.setCompanyPin(id, req.body.pin) : AC.companyPin(id, { renew: true });
  audit(req.user.id, own ? 'admin.company_pin_set' : 'admin.company_pin_renew', 'corporate_account', id);
  res.json({ pin });
});
r.patch('/corporate/accounts/:id', wrap(async (req, res) => {
  const id = Number(req.params.id); const b = req.body || {};
  const o = {};
  if (b.name != null) o.name = clean(b.name, 120);
  if (b.billing_email != null) o.billing_email = clean(b.billing_email, 200);
  if (b.vat_number != null) o.vat_number = clean(b.vat_number, 40);
  if (b.contact_name != null) o.contact_name = clean(b.contact_name, 120);
  if (b.package_id != null) { if (!get('SELECT 1 FROM corporate_packages WHERE id=?', Number(b.package_id))) fail(400, 'Unknown package'); o.package_id = Number(b.package_id); }
  if (['active', 'paused', 'cancelled'].includes(b.status)) o.status = b.status;
  if (b.auto_renew != null) o.auto_renew = b.auto_renew ? 1 : 0;
  const keys = Object.keys(o);
  const was = get('SELECT status FROM corporate_accounts WHERE id=?', id);
  if (!was) fail(404, 'Not found');
  tx(() => {
    if (keys.length) run(`UPDATE corporate_accounts SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`, ...keys.map((k) => o[k]), id);
    if (o.package_id) {
      // New package applies to the current week's allowance going forward.
      const pkg = get('SELECT hours_per_week FROM corporate_packages WHERE id=?', o.package_id);
      run('UPDATE package_balances SET minutes_allotted=? WHERE corporate_account_id=? AND week_start >= ?', Math.round(pkg.hours_per_week * 60), id, weekStart(localDate(Date.now())));
    }
    C.syncEmployeeCode(id);
  });
  audit(req.user.id, 'admin.update_corporate', 'corporate_account', id, o);
  // cancelled (opgezegd): the fixed company hours leave the calendar; reactivating means planning them again
  const released = o.status === 'cancelled' && was.status !== 'cancelled' ? B.releaseCompany(req.user, id) : null;
  if (o.status && o.status !== 'cancelled' && was.status === 'cancelled') B.materializeRecurring();
  res.json({ ok: true, freed: released ? released.freed : 0 });
}));
r.post('/corporate/accounts/:id/invite', wrap(async (req, res) => res.json(inviteEmployee(Number(req.params.id), req.body?.email, req.body?.role === 'admin' ? 'admin' : 'employee'))));
r.post('/corporate/accounts/:id/employees/:eid/remove', wrap(async (req, res) => { removeEmployee(Number(req.params.id), Number(req.params.eid), req.user.id); res.json({ ok: true }); }));
r.post('/corporate/accounts/:id/renew', wrap(async (req, res) => {
  const a = get('SELECT * FROM corporate_accounts WHERE id=?', Number(req.params.id));
  if (!a) fail(404, 'Not found');
  const start = Math.max(a.current_period_end, Date.now() - 864e5 * 0); const end = C.addMonths(a.current_period_end, 1);
  const inv = tx(() => {
    run("UPDATE corporate_accounts SET current_period_start=?, current_period_end=?, status='active' WHERE id=?", a.current_period_end, end, a.id);
    return C.createInvoice(a.id, a.current_period_end, end);
  });
  void start;
  audit(req.user.id, 'admin.renew_corporate', 'corporate_account', a.id, { invoice: inv.number });
  res.json({ invoice: inv });
}));
r.post('/corporate/invoices/:id/:action', wrap(async (req, res) => {
  const inv = get('SELECT i.*, a.billing_email, p.name pname FROM corporate_invoices i JOIN corporate_accounts a ON a.id=i.corporate_account_id JOIN corporate_packages p ON p.id=i.package_id WHERE i.id=?', Number(req.params.id));
  if (!inv) fail(404, 'Invoice not found');
  // paid: the owner checked the bank account; paid_on = the day the money arrived (default today)
  if (req.params.action === 'paid') {
    const on = isDateStr(req.body?.paid_on) ? req.body.paid_on : localDate(Date.now());
    if (on > localDate(Date.now())) fail(400, 'The payment date cannot be in the future');
    run("UPDATE corporate_invoices SET status='paid', paid_at=? WHERE id=? AND status='open'", localToUtc(on, 12 * 60), inv.id);
  } else if (req.params.action === 'unpaid') run("UPDATE corporate_invoices SET status='open', paid_at=NULL WHERE id=? AND status='paid'", inv.id);
  else if (req.params.action === 'void') run("UPDATE corporate_invoices SET status='void' WHERE id=? AND status='open'", inv.id);
  else if (req.params.action === 'send') {
    await notify(null, inv.status === 'open' && inv.due_at < Date.now() ? 'corporate_invoice_overdue' : 'corporate_invoice', C.invoiceMail(inv, inv.pname), { to: inv.billing_email });
  } else fail(400, 'Unknown action');
  audit(req.user.id, `admin.invoice_${req.params.action}`, 'corporate_invoice', inv.id);
  res.json({ invoice: C.withState(get('SELECT * FROM corporate_invoices WHERE id=?', inv.id)) });
}));

// ---------------------------------------------------------------- notifications & messages
r.get('/notifications', (req, res) => {
  res.json({ email_mode: emailMode(), notifications: all(`SELECT n.id, n.user_id, n.template, n.to_address, n.subject, n.status, n.error, n.created_at, n.sent_at
    FROM notifications n ORDER BY n.id DESC LIMIT 300`) });
});
r.get('/notifications/:id', (req, res) => res.json({ notification: get('SELECT * FROM notifications WHERE id=?', Number(req.params.id)) }));
r.post('/notifications/run-reminders', (req, res) => res.json({ sent: B.sendReminders() }));
r.get('/messages', (req, res) => res.json({ messages: all('SELECT * FROM contact_messages ORDER BY created_at DESC LIMIT 200') }));
r.post('/messages/:id/handled', (req, res) => { run('UPDATE contact_messages SET handled=1 WHERE id=?', Number(req.params.id)); res.json({ ok: true }); });

// ---------------------------------------------------------------- access control
r.get('/access', (req, res) => {
  const now = Date.now();
  res.json({
    provider: AC.providerStatus(), providers: AC.PROVIDERS, settings: S.getSetting('access'),
    credentials: all(`SELECT c.id, c.reservation_id, c.user_id, c.pin, c.valid_from, c.valid_until, c.status, c.revoked_reason, c.provider, r.reference, pr.first_name, pr.last_name
      FROM access_credentials c JOIN reservations r ON r.id=c.reservation_id LEFT JOIN customer_profiles pr ON pr.user_id=c.user_id
      WHERE c.valid_until > ? ORDER BY c.valid_from LIMIT 200`, now - 864e5).map((c) => ({ ...c, state: AC.credentialState(c, now) })),
    events: all(`SELECT e.*, c.pin, pr.first_name, pr.last_name, ca.name company FROM access_events e LEFT JOIN access_credentials c ON c.id=e.credential_id
      LEFT JOIN customer_profiles pr ON pr.user_id=c.user_id LEFT JOIN corporate_accounts ca ON ca.id=e.corporate_account_id ORDER BY e.at DESC LIMIT 100`),
  });
});
r.post('/access/validate', (req, res) => res.json(AC.verify({ pin: req.body?.pin, token: req.body?.token }, 'admin_test')));
r.post('/access/:id/revoke', (req, res) => {
  run("UPDATE access_credentials SET status='revoked', revoked_reason='Revoked by admin' WHERE id=?", Number(req.params.id));
  audit(req.user.id, 'admin.revoke_access', 'access_credential', Number(req.params.id));
  res.json({ ok: true });
});

// ---------------------------------------------------------------- settings
r.get('/settings', (req, res) => res.json({
  settings: S.allSettings(),
  system: {
    payment_provider: P.provider(), payment_mode: config.paymentMode, stripe_configured: !!config.stripe.secretKey, stripe_webhook_configured: !!config.stripe.webhookSecret,
    email_mode: emailMode(), access: AC.providerStatus(), app_url: config.appUrl, timezone: config.timezone,
  },
}));
r.put('/settings/:key', wrap(async (req, res) => {
  const v = S.setSetting(req.params.key, req.body || {}, req.user.id);
  audit(req.user.id, 'admin.update_settings', 'settings', null, { key: req.params.key, value: v });
  res.json({ key: req.params.key, value: v });
}));
r.get('/audit', (req, res) => res.json({ entries: all('SELECT a.*, p.first_name FROM audit_log a LEFT JOIN customer_profiles p ON p.user_id=a.actor_user_id ORDER BY a.id DESC LIMIT 200') }));

void vatSplit; void localMinutes;
module.exports = r;
