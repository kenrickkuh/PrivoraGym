'use strict';
// Silence the experimental warning for node:sqlite only.
const origEmit = process.emitWarning;
process.emitWarning = function (w, ...a) {
  if (String(w).includes('SQLite')) return;
  return origEmit.call(this, w, ...a);
};
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS roles (
  name TEXT PRIMARY KEY,
  label TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT NOT NULL REFERENCES roles(name),
  permission TEXT NOT NULL,
  PRIMARY KEY (role, permission)
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' REFERENCES roles(name),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  email_verified_at INTEGER,
  lang TEXT NOT NULL DEFAULT 'en',
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customer_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  phone TEXT,
  avatar_path TEXT,
  discount_eligible INTEGER NOT NULL DEFAULT 1,
  marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('verify_email','reset_password','corporate_invite')),
  token_hash TEXT NOT NULL UNIQUE,
  payload TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by INTEGER
);

CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('private','shared','blocked')),
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','cancelled','expired')),
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 1,
  price_cents INTEGER NOT NULL,
  vat_rate_bp INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id),
  source TEXT NOT NULL DEFAULT 'customer' CHECK (source IN ('customer','admin','corporate')),
  notes TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  cancelled_at INTEGER,
  cancel_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Hard guarantee against double booking of the same start slot.
CREATE UNIQUE INDEX IF NOT EXISTS ux_reservation_active_start
  ON reservations(start_at) WHERE status IN ('pending','confirmed');
CREATE INDEX IF NOT EXISTS ix_reservations_time ON reservations(start_at, end_at);

CREATE TABLE IF NOT EXISTS reservation_participants (
  id INTEGER PRIMARY KEY,
  reservation_id INTEGER NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','cancelled','expired')),
  is_host INTEGER NOT NULL DEFAULT 0,
  share_cents INTEGER NOT NULL DEFAULT 0,
  discount_code_id INTEGER REFERENCES discount_codes(id),
  discount_cents INTEGER NOT NULL DEFAULT 0,
  amount_due_cents INTEGER NOT NULL DEFAULT 0,
  paid_cents INTEGER NOT NULL DEFAULT 0,
  corporate_account_id INTEGER REFERENCES corporate_accounts(id),
  corporate_minutes INTEGER NOT NULL DEFAULT 0,
  hold_expires_at INTEGER,
  reminder_sent_at INTEGER,
  joined_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  cancelled_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_participant_active
  ON reservation_participants(reservation_id, user_id) WHERE status IN ('pending','confirmed');
CREATE INDEX IF NOT EXISTS ix_participants_user ON reservation_participants(user_id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'booking' CHECK (kind IN ('booking','corporate_invoice','wallet_topup')),
  user_id INTEGER REFERENCES users(id),
  reservation_id INTEGER REFERENCES reservations(id),
  participant_id INTEGER REFERENCES reservation_participants(id),
  corporate_invoice_id INTEGER REFERENCES corporate_invoices(id),
  provider TEXT NOT NULL CHECK (provider IN ('stripe','test','manual','wallet')),
  mode TEXT NOT NULL CHECK (mode IN ('live','test')),
  status TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed','expired','refunded','partially_refunded')),
  currency TEXT NOT NULL DEFAULT 'eur',
  amount_cents INTEGER NOT NULL,
  vat_cents INTEGER NOT NULL,
  net_cents INTEGER NOT NULL,
  vat_rate_bp INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  refunded_cents INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  provider_session_id TEXT,
  provider_payment_intent TEXT,
  checkout_url TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_payments_paid ON payments(paid_at);

CREATE TABLE IF NOT EXISTS refunds (
  id INTEGER PRIMARY KEY,
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  amount_cents INTEGER NOT NULL,
  vat_cents INTEGER NOT NULL,
  net_cents INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('cancellation','shared_rebalance','admin','late_payment','wallet_cashout')),
  status TEXT NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  provider_refund_id TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  processed_at INTEGER
);

-- Prepaid wallet ledger. Balance = SUM(amount_cents) per user; every row also stores the balance after it.
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('topup','booking','refund','adjustment','cashout')),
  amount_cents INTEGER NOT NULL,
  balance_after_cents INTEGER NOT NULL,
  payment_id INTEGER REFERENCES payments(id),
  reservation_id INTEGER REFERENCES reservations(id),
  refund_id INTEGER REFERENCES refunds(id),
  description TEXT,
  created_by INTEGER REFERENCES users(id),
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_wallet_user ON wallet_transactions(user_id, id);

CREATE TABLE IF NOT EXISTS discount_codes (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('percent','fixed')),
  value INTEGER NOT NULL, -- percent: basis points (1500 = 15%); fixed: cents
  visibility TEXT NOT NULL CHECK (visibility IN ('public','personal','corporate')),
  assigned_user_id INTEGER REFERENCES users(id),
  corporate_account_id INTEGER REFERENCES corporate_accounts(id),
  applies_to TEXT NOT NULL DEFAULT 'all' CHECK (applies_to IN ('all','private','shared')),
  valid_from INTEGER,
  valid_until INTEGER,
  max_uses INTEGER,
  max_uses_per_user INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','loyalty','corporate')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS discount_usages (
  id INTEGER PRIMARY KEY,
  code_id INTEGER NOT NULL REFERENCES discount_codes(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  participant_id INTEGER REFERENCES reservation_participants(id),
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','used','released')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS loyalty_awards (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  code_id INTEGER NOT NULL REFERENCES discount_codes(id),
  window_start INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS corporate_packages (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  monthly_price_cents INTEGER NOT NULL,
  hours_per_week REAL NOT NULL,
  reference_hourly_cents INTEGER NOT NULL,
  employee_discount_bp INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS corporate_accounts (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  vat_number TEXT,
  billing_email TEXT NOT NULL,
  contact_name TEXT,
  package_id INTEGER NOT NULL REFERENCES corporate_packages(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','cancelled')),
  current_period_start INTEGER NOT NULL,
  current_period_end INTEGER NOT NULL,
  auto_renew INTEGER NOT NULL DEFAULT 1,
  employee_code_id INTEGER REFERENCES discount_codes(id),
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS corporate_employees (
  id INTEGER PRIMARY KEY,
  corporate_account_id INTEGER NOT NULL REFERENCES corporate_accounts(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'employee' CHECK (role IN ('employee','admin')),
  status TEXT NOT NULL CHECK (status IN ('invited','active','removed')),
  invited_at INTEGER NOT NULL,
  joined_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_corp_employee_email
  ON corporate_employees(corporate_account_id, email) WHERE status != 'removed';

CREATE TABLE IF NOT EXISTS package_balances (
  id INTEGER PRIMARY KEY,
  corporate_account_id INTEGER NOT NULL REFERENCES corporate_accounts(id) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  minutes_allotted INTEGER NOT NULL,
  minutes_used INTEGER NOT NULL DEFAULT 0,
  UNIQUE (corporate_account_id, week_start)
);

CREATE TABLE IF NOT EXISTS corporate_usage (
  id INTEGER PRIMARY KEY,
  corporate_account_id INTEGER NOT NULL REFERENCES corporate_accounts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  reservation_id INTEGER REFERENCES reservations(id),
  week_start TEXT NOT NULL,
  minutes INTEGER NOT NULL, -- positive debit, negative credit (restored)
  note TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS corporate_invoices (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  corporate_account_id INTEGER NOT NULL REFERENCES corporate_accounts(id),
  package_id INTEGER NOT NULL REFERENCES corporate_packages(id),
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  vat_cents INTEGER NOT NULL,
  net_cents INTEGER NOT NULL,
  vat_rate_bp INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','paid','void')),
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);

CREATE TABLE IF NOT EXISTS access_credentials (
  id INTEGER PRIMARY KEY,
  reservation_id INTEGER NOT NULL REFERENCES reservations(id),
  participant_id INTEGER NOT NULL REFERENCES reservation_participants(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  pin TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  valid_from INTEGER NOT NULL,
  valid_until INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','revoked')),
  revoked_reason TEXT,
  provider TEXT NOT NULL DEFAULT 'none',
  provider_ref TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS access_events (
  id INTEGER PRIMARY KEY,
  credential_id INTEGER REFERENCES access_credentials(id),
  door_id TEXT,
  method TEXT,
  result TEXT NOT NULL CHECK (result IN ('granted','denied')),
  reason TEXT,
  source TEXT NOT NULL DEFAULT 'device',
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  channel TEXT NOT NULL CHECK (channel IN ('email','push','in_app')),
  template TEXT NOT NULL,
  to_address TEXT,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  body_html TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','sent','logged','failed')),
  error TEXT,
  reservation_id INTEGER REFERENCES reservations(id),
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  read_at INTEGER
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  keys TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS contact_messages (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  subject TEXT,
  message TEXT NOT NULL,
  handled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  actor_user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT,
  entity_id INTEGER,
  data TEXT,
  at INTEGER NOT NULL
);
`;
// Older databases: widen the CHECK constraints of payments/refunds for the wallet (table rebuild, data kept).
function widenChecks() {
  const sqlOf = (t) => db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(t)?.sql || '';
  const fix = [];
  if (sqlOf('payments') && !sqlOf('payments').includes('wallet_topup')) fix.push('payments');
  if (sqlOf('refunds') && !sqlOf('refunds').includes('wallet_cashout')) fix.push('refunds');
  if (!fix.length) return;
  const fresh = (t) => SCHEMA.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${t} \\([\\s\\S]*?\\n\\);`))[0];
  db.exec('PRAGMA foreign_keys = OFF; BEGIN');
  for (const t of fix) {
    db.exec(fresh(t).replace(`IF NOT EXISTS ${t} (`, `${t}__new (`));
    db.exec(`INSERT INTO ${t}__new SELECT * FROM ${t}; DROP TABLE ${t}; ALTER TABLE ${t}__new RENAME TO ${t};`);
  }
  db.exec('COMMIT; PRAGMA foreign_keys = ON;');
}
widenChecks();
db.exec(SCHEMA);
// Older databases: add columns introduced later.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'lang')) db.exec("ALTER TABLE users ADD COLUMN lang TEXT NOT NULL DEFAULT 'en'");
const resCols = db.prepare('PRAGMA table_info(reservations)').all().map((c) => c.name);
// A blocked slot can be held for one company (only its employees can book it) and can come from a recurring rule.
if (!resCols.includes('corporate_account_id')) db.exec('ALTER TABLE reservations ADD COLUMN corporate_account_id INTEGER REFERENCES corporate_accounts(id)');
if (!resCols.includes('recurring_id')) db.exec('ALTER TABLE reservations ADD COLUMN recurring_id INTEGER');
// One shared door code per company, valid only during that company's fixed hours.
if (!db.prepare('PRAGMA table_info(corporate_accounts)').all().some((c) => c.name === 'access_pin')) db.exec('ALTER TABLE corporate_accounts ADD COLUMN access_pin TEXT');
const invCols = db.prepare('PRAGMA table_info(corporate_invoices)').all().map((c) => c.name);
// Company invoices are due on the last day of the month before their period; reminders are sent once when late.
if (!invCols.includes('due_at')) db.exec('ALTER TABLE corporate_invoices ADD COLUMN due_at INTEGER');
if (!invCols.includes('reminder_sent_at')) db.exec('ALTER TABLE corporate_invoices ADD COLUMN reminder_sent_at INTEGER');
const pkgCols = db.prepare('PRAGMA table_info(corporate_packages)').all().map((c) => c.name);
if (!pkgCols.includes('days_per_week')) db.exec('ALTER TABLE corporate_packages ADD COLUMN days_per_week INTEGER');
if (!pkgCols.includes('session_hours')) db.exec('ALTER TABLE corporate_packages ADD COLUMN session_hours REAL');
if (!pkgCols.includes('package_discount_bp')) db.exec('ALTER TABLE corporate_packages ADD COLUMN package_discount_bp INTEGER NOT NULL DEFAULT 0');
if (!db.prepare('PRAGMA table_info(access_events)').all().some((c) => c.name === 'corporate_account_id')) db.exec('ALTER TABLE access_events ADD COLUMN corporate_account_id INTEGER');
db.exec(`CREATE TABLE IF NOT EXISTS recurring_blocks (
  id INTEGER PRIMARY KEY,
  corporate_account_id INTEGER REFERENCES corporate_accounts(id), -- NULL = blocked for everyone
  weekday TEXT NOT NULL CHECK (weekday IN ('mon','tue','wed','thu','fri','sat','sun')),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_until TEXT,
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_res_recurring ON reservations(recurring_id, start_at);`);

// ---- helpers --------------------------------------------------------------
const stmtCache = new Map();
function prep(sql) {
  let s = stmtCache.get(sql);
  if (!s) { s = db.prepare(sql); stmtCache.set(sql, s); }
  return s;
}
const norm = (row) => (row ? { ...row } : row);
const get = (sql, ...p) => norm(prep(sql).get(...p));
const all = (sql, ...p) => prep(sql).all(...p).map(norm);
const run = (sql, ...p) => prep(sql).run(...p);
const insert = (sql, ...p) => Number(prep(sql).run(...p).lastInsertRowid);

let depth = 0;
/**
 * Serialized write transaction (BEGIN IMMEDIATE). node:sqlite is synchronous, so the
 * whole check-then-write sequence runs atomically: two customers cannot take the
 * last space or the same slot at the same time.
 */
function tx(fn) {
  if (depth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    depth--;
    db.exec('COMMIT');
    return r;
  } catch (e) {
    depth--;
    try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  }
}

function audit(actorId, action, entity, entityId, data) {
  run('INSERT INTO audit_log (actor_user_id, action, entity, entity_id, data, at) VALUES (?,?,?,?,?,?)',
    actorId || null, action, entity || null, entityId || null, data ? JSON.stringify(data) : null, Date.now());
}

module.exports = { db, get, all, run, insert, tx, audit };
