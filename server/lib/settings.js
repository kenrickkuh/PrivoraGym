'use strict';
const { get, all, run } = require('../db');
const { fail, hm } = require('./util');

/** All business settings live in the database; these are only first-boot defaults. */
const DEFAULTS = {
  pricing: {
    hourly_price_cents: 4000,     // incl. VAT
    vat_rate_bp: 2100,            // 21.00 %
    currency: 'eur',
  },
  booking: {
    duration_minutes: 60,         // minimum booking length (and the admin calendar's grid)
    slot_interval_minutes: 60,
    step_minutes: 30,             // customers book 1 h minimum, then per extra half hour (start times every half hour)
    max_duration_minutes: 240,    // longest booking a customer can make at once
    max_participants: 4,
    horizon_days: 60,
    min_notice_minutes: 0,
    payment_hold_minutes: 30,     // Stripe Checkout needs >= 30 min
    shared_join_cutoff_minutes: 0,// shared sessions can be joined until start
  },
  wallet: {
    min_topup_cents: 2000,        // a higher minimum keeps fixed card fees low
    max_topup_cents: 50000,
    max_balance_cents: 100000,
    presets_cents: [2000, 4000, 8000, 16000],
  },
  opening_hours: {
    // open 24/7: 00:00 until 24:00 (midnight) every day
    mon: { open: '00:00', close: '24:00', closed: false },
    tue: { open: '00:00', close: '24:00', closed: false },
    wed: { open: '00:00', close: '24:00', closed: false },
    thu: { open: '00:00', close: '24:00', closed: false },
    fri: { open: '00:00', close: '24:00', closed: false },
    sat: { open: '00:00', close: '24:00', closed: false },
    sun: { open: '00:00', close: '24:00', closed: false },
  },
  cancellation: {
    full_refund_hours: 4,         // cancel >= 4 h before: automatic full refund to the wallet
    partial_refund_hours: 4,      // no partial tier by default
    partial_refund_percent: 0,
    corporate_restore_hours: 4,
  },
  loyalty: {
    enabled: true,
    bookings_required: 3,
    window_days: 7,
    discount_percent: 15,
    validity_days: 30,
    max_uses: 1,
    min_account_age_days: 0,
  },
  access: {
    early_entry_minutes: 5,       // access window opens (and PIN/QR are shown) 5 min before the start
    grace_minutes: 10,
    provider: 'none',            // none | nuki | salto_ks | igloohome | custom_webhook
    door_id: 'privora-main',
    pin_length: 6,
  },
  notifications: {
    reminder_hours_before: 24,
    email_enabled: true,
    push_enabled: false,
  },
  goals: {
    // Owner's targets (financial plan), measured on revenue EXCLUDING VAT. Income tax is not part of it.
    // monthly costs, in the order they must be earned: operating costs first, then the loan, then the owner's pay
    costs_base_cents: 250000,     // operating costs PRIVORA
    loan_cents: 79500,            // loan repayment (€75,000 over 10 years at 5%: €795.49 a month); break-even = operating costs + loan
    own_salary_cents: 211500,     // owner's pay (cost for the company)
    costs_salary_cents: 541000,   // computed: operating costs + loan + pay
    bad_month_cents: 150000,      // below this a month counts as a bad month
    target_hours_per_day: 6,      // goal: 6 rented hours a day
    ultimate_hours_per_day: 10,   // ultimate goal: 10 rented hours a day
    open_days_per_month: 30,      // rental days per month (open 24/7)
    open_days_per_week: 7,        // rental days per week (open 24/7)
  },
  business: {
    name: 'PRIVORA',
    legal_name: 'Privora BV',
    address: 'Hasselt, Belgium',
    email: 'info@privora.com',
    phone: '+32 11 00 00 00',
    vat_number: 'BE0000.000.000',
  },
};

const cache = new Map();

function getSetting(key) {
  if (cache.has(key)) return cache.get(key);
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  const val = row ? { ...DEFAULTS[key], ...JSON.parse(row.value) } : DEFAULTS[key];
  cache.set(key, val);
  return val;
}
function allSettings() {
  const out = {};
  for (const k of Object.keys(DEFAULTS)) out[k] = getSetting(k);
  return out;
}

const int = (v, min, max, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) fail(400, `${name} must be a whole number between ${min} and ${max}`);
  return n;
};

function validate(key, v) {
  const d = DEFAULTS[key];
  if (!d) fail(400, 'Unknown settings group');
  const o = { ...getSetting(key), ...v };
  switch (key) {
    case 'pricing':
      o.hourly_price_cents = int(o.hourly_price_cents, 0, 1000000, 'Hourly price');
      o.vat_rate_bp = int(o.vat_rate_bp, 0, 10000, 'VAT rate');
      o.currency = 'eur';
      break;
    case 'booking':
      o.duration_minutes = int(o.duration_minutes, 15, 480, 'Duration');
      o.slot_interval_minutes = int(o.slot_interval_minutes, 15, 480, 'Slot interval');
      if (o.slot_interval_minutes < o.duration_minutes) fail(400, 'Slot interval must be at least the booking duration (prevents overlaps)');
      o.step_minutes = int(o.step_minutes ?? 30, 15, 60, 'Booking step');
      if (o.duration_minutes % o.step_minutes) fail(400, 'The minimum duration must be a multiple of the booking step');
      o.max_duration_minutes = int(o.max_duration_minutes ?? 240, o.duration_minutes, 1440, 'Longest booking');
      if (o.max_duration_minutes % o.step_minutes) fail(400, 'The longest booking must be a multiple of the booking step');
      o.max_participants = int(o.max_participants, 1, 50, 'Maximum participants');
      o.horizon_days = int(o.horizon_days, 1, 365, 'Booking horizon');
      o.min_notice_minutes = int(o.min_notice_minutes, 0, 10080, 'Minimum notice');
      o.payment_hold_minutes = int(o.payment_hold_minutes, 30, 120, 'Payment hold');
      o.shared_join_cutoff_minutes = int(o.shared_join_cutoff_minutes, 0, 1440, 'Join cut-off');
      break;
    case 'wallet': {
      o.min_topup_cents = int(o.min_topup_cents, 100, 100000, 'Minimum top-up');
      o.max_topup_cents = int(o.max_topup_cents, o.min_topup_cents, 500000, 'Maximum top-up');
      o.max_balance_cents = int(o.max_balance_cents, o.max_topup_cents, 1000000, 'Maximum balance');
      const pre = (Array.isArray(o.presets_cents) ? o.presets_cents : String(o.presets_cents).split(','))
        .map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0);
      if (!pre.length || pre.length > 6) fail(400, 'Enter between 1 and 6 top-up presets');
      for (const x of pre) if (x < o.min_topup_cents || x > o.max_topup_cents) fail(400, 'Each preset must be between the minimum and maximum top-up');
      o.presets_cents = [...new Set(pre)].sort((a, b) => a - b);
      break;
    }
    case 'opening_hours':
      for (const day of Object.keys(d)) {
        const x = { ...d[day], ...(o[day] || {}) };
        x.closed = !!x.closed;
        if (!/^\d{2}:\d{2}$/.test(x.open) || !/^\d{2}:\d{2}$/.test(x.close)) fail(400, `Invalid hours for ${day}`);
        if (x.close === '00:00') x.close = '24:00'; // closing at 00:00 = midnight, the end of the day
        if (!x.closed && hm(x.close) <= hm(x.open)) fail(400, `Closing time must be after opening time (${day})`);
        o[day] = { open: x.open, close: x.close, closed: x.closed };
      }
      for (const k of Object.keys(o)) if (!d[k]) delete o[k];
      break;
    case 'cancellation':
      o.full_refund_hours = int(o.full_refund_hours, 0, 720, 'Full refund window');
      o.partial_refund_hours = int(o.partial_refund_hours, 0, 720, 'Partial refund window');
      o.partial_refund_percent = int(o.partial_refund_percent, 0, 100, 'Partial refund percent');
      o.corporate_restore_hours = int(o.corporate_restore_hours, 0, 720, 'Corporate restore window');
      if (o.partial_refund_hours > o.full_refund_hours) fail(400, 'Partial refund window must be shorter than the full refund window');
      break;
    case 'loyalty':
      o.enabled = !!o.enabled;
      o.bookings_required = int(o.bookings_required, 1, 100, 'Bookings required');
      o.window_days = int(o.window_days, 1, 365, 'Window');
      o.discount_percent = int(o.discount_percent, 1, 100, 'Discount percent');
      o.validity_days = int(o.validity_days, 1, 365, 'Validity');
      o.max_uses = int(o.max_uses, 1, 100, 'Maximum uses');
      o.min_account_age_days = int(o.min_account_age_days, 0, 3650, 'Minimum account age');
      break;
    case 'access':
      o.early_entry_minutes = int(o.early_entry_minutes, 0, 120, 'Early entry');
      o.grace_minutes = int(o.grace_minutes, 0, 120, 'Grace period');
      o.pin_length = int(o.pin_length, 4, 10, 'PIN length');
      if (!['none', 'nuki', 'salto_ks', 'igloohome', 'custom_webhook'].includes(o.provider)) fail(400, 'Unknown access provider');
      o.door_id = String(o.door_id || 'privora-main').slice(0, 64);
      break;
    case 'notifications':
      o.reminder_hours_before = int(o.reminder_hours_before, 1, 168, 'Reminder');
      o.email_enabled = !!o.email_enabled;
      o.push_enabled = !!o.push_enabled;
      break;
    case 'goals':
      o.costs_base_cents = int(o.costs_base_cents, 0, 100000000, 'Monthly costs');
      o.loan_cents = int(o.loan_cents ?? 0, 0, 100000000, 'Loan repayment');
      o.own_salary_cents = int(o.own_salary_cents, 0, 100000000, 'Own salary');
      o.costs_salary_cents = o.costs_base_cents + o.loan_cents + o.own_salary_cents;
      o.bad_month_cents = int(o.bad_month_cents, 0, o.costs_base_cents + o.loan_cents, 'Bad month threshold');
      o.target_hours_per_day = int(o.target_hours_per_day, 1, 24, 'Goal (hours per day)');
      o.ultimate_hours_per_day = int(o.ultimate_hours_per_day, o.target_hours_per_day, 24, 'Ultimate goal (hours per day)');
      o.open_days_per_month = int(o.open_days_per_month, 1, 31, 'Rental days per month');
      o.open_days_per_week = int(o.open_days_per_week, 1, 7, 'Rental days per week');
      break;
    case 'business':
      for (const k of Object.keys(d)) o[k] = String(o[k] ?? '').slice(0, 200);
      break;
  }
  for (const k of Object.keys(o)) if (!(k in d)) delete o[k];
  return o;
}

function setSetting(key, value, userId) {
  const v = validate(key, value);
  run(`INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by`,
    key, JSON.stringify(v), Date.now(), userId || null);
  cache.delete(key);
  return v;
}

function ensureDefaults() {
  for (const [k, v] of Object.entries(DEFAULTS)) {
    if (!get('SELECT 1 FROM settings WHERE key = ?', k)) {
      run('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)', k, JSON.stringify(v), Date.now());
    }
  }
  // one-time switch to 24/7 opening (the owner's decision); later changes in Settings are kept
  if (!get("SELECT 1 FROM settings WHERE key = '_migration_open_24_7'")) {
    run('UPDATE settings SET value=?, updated_at=? WHERE key=?', JSON.stringify(DEFAULTS.opening_hours), Date.now(), 'opening_hours');
    run('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)', '_migration_open_24_7', '1', Date.now());
  }
  // one-time: open 24/7 means 7 rental days a week and 30 a month (only when the old 6 / 25 were still set)
  if (!get("SELECT 1 FROM settings WHERE key = '_migration_goal_days_247'")) {
    const row = get("SELECT value FROM settings WHERE key = 'goals'");
    if (row) {
      const g = JSON.parse(row.value);
      if (g.open_days_per_week === 6 || g.open_days_per_week == null) g.open_days_per_week = 7;
      if (g.open_days_per_month === 25 || g.open_days_per_month == null) g.open_days_per_month = 30;
      run('UPDATE settings SET value=?, updated_at=? WHERE key=?', JSON.stringify(g), Date.now(), 'goals');
    }
    run('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)', '_migration_goal_days_247', '1', Date.now());
  }
  // one-time: the owner's cost plan — operating costs €2,500, loan €742, own pay €2,115 a month
  if (!get("SELECT 1 FROM settings WHERE key = '_migration_costs_loan'")) {
    const row = get("SELECT value FROM settings WHERE key = 'goals'");
    if (row) {
      const g = JSON.parse(row.value);
      Object.assign(g, { costs_base_cents: 250000, loan_cents: 74200, own_salary_cents: 211500, costs_salary_cents: 535700 });
      run('UPDATE settings SET value=?, updated_at=? WHERE key=?', JSON.stringify(g), Date.now(), 'goals');
    }
    run('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)', '_migration_costs_loan', '1', Date.now());
  }
  // one-time: the loan is €75,000 over 10 years at 5% → €795 a month (keeps the other cost fields)
  if (!get("SELECT 1 FROM settings WHERE key = '_migration_loan_75k'")) {
    const row = get("SELECT value FROM settings WHERE key = 'goals'");
    if (row) {
      const g = JSON.parse(row.value);
      g.loan_cents = 79500; g.costs_salary_cents = g.costs_base_cents + g.loan_cents + g.own_salary_cents;
      run('UPDATE settings SET value=?, updated_at=? WHERE key=?', JSON.stringify(g), Date.now(), 'goals');
    }
    run('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)', '_migration_loan_75k', '1', Date.now());
  }
  // one-time: the club is in Hasselt and the contact address is info@privora.com (only replaces the old defaults)
  if (!get("SELECT 1 FROM settings WHERE key = '_migration_hasselt'")) {
    const row = get("SELECT value FROM settings WHERE key = 'business'");
    if (row) {
      const b = JSON.parse(row.value);
      if (!b.address || /antwerp/i.test(b.address)) b.address = DEFAULTS.business.address;
      if (!b.email || b.email === 'hello@privora.be') b.email = DEFAULTS.business.email;
      if (!b.phone || b.phone === '+32 3 000 00 00') b.phone = DEFAULTS.business.phone;
      run('UPDATE settings SET value=?, updated_at=? WHERE key=?', JSON.stringify(b), Date.now(), 'business');
    }
    run('INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)', '_migration_hasselt', '1', Date.now());
  }
  cache.clear();
}

/** Price of a booking of `minutes` (default: the minimum duration): the hourly price pro rata, so 1.5 h = 1.5 × the hour. */
function slotPriceCents(minutes) {
  const p = getSetting('pricing');
  const b = getSetting('booking');
  return Math.round((p.hourly_price_cents * (minutes || b.duration_minutes)) / 60);
}

module.exports = { DEFAULTS, getSetting, setSetting, allSettings, ensureDefaults, slotPriceCents, _all: all };
