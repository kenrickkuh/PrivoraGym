'use strict';
const { get, all, run, insert } = require('../db');
const { fail, reference } = require('./util');

function computeDiscount(code, amountCents) {
  if (!code || amountCents <= 0) return 0;
  if (code.kind === 'percent') return Math.min(amountCents, Math.round((amountCents * code.value) / 10000));
  return Math.min(amountCents, code.value);
}

function usageCount(codeId, userId) {
  const q = userId
    ? get("SELECT COUNT(*) n FROM discount_usages WHERE code_id=? AND user_id=? AND status IN ('reserved','used')", codeId, userId)
    : get("SELECT COUNT(*) n FROM discount_usages WHERE code_id=? AND status IN ('reserved','used')", codeId);
  return q.n;
}

/**
 * Validates a code for a user and booking type. Throws a friendly 400 when not usable.
 * Returns the code row.
 */
function validateCode(rawCode, { userId, type }) {
  const codeStr = String(rawCode || '').trim();
  if (!codeStr) return null;
  const code = get('SELECT * FROM discount_codes WHERE code = ?', codeStr);
  const now = Date.now();
  if (!code || !code.active) fail(400, 'This discount code is not valid', 'discount_invalid');
  const profile = get('SELECT discount_eligible FROM customer_profiles WHERE user_id = ?', userId);
  if (profile && !profile.discount_eligible) fail(400, 'Discount codes are not available on this account', 'discount_ineligible');
  if (code.valid_from && now < code.valid_from) fail(400, 'This discount code is not active yet', 'discount_not_started');
  if (code.valid_until && now > code.valid_until) fail(400, 'This discount code has expired', 'discount_expired');
  if (code.visibility === 'personal' && code.assigned_user_id !== userId) fail(400, 'This personal code belongs to another account', 'discount_not_yours');
  if (code.visibility === 'corporate') {
    const emp = get(`SELECT 1 FROM corporate_employees e JOIN corporate_accounts a ON a.id = e.corporate_account_id
      WHERE e.corporate_account_id = ? AND e.user_id = ? AND e.status = 'active' AND a.status = 'active'`, code.corporate_account_id, userId);
    if (!emp) fail(400, 'This company code is only valid for employees of that company', 'discount_not_yours');
  }
  if (code.applies_to !== 'all' && type && code.applies_to !== type) fail(400, `This code only applies to ${code.applies_to} sessions`, 'discount_type');
  if (code.max_uses != null && usageCount(code.id) >= code.max_uses) fail(400, 'This discount code has reached its usage limit', 'discount_used_up');
  if (code.max_uses_per_user != null && usageCount(code.id, userId) >= code.max_uses_per_user) fail(400, 'You have already used this discount code', 'discount_used_up');
  return code;
}

function reserveUsage(codeId, userId, participantId, amount) {
  return insert('INSERT INTO discount_usages (code_id, user_id, participant_id, amount_cents, status, created_at) VALUES (?,?,?,?,?,?)',
    codeId, userId, participantId, amount, 'reserved', Date.now());
}
function setUsageStatus(participantId, status) {
  run("UPDATE discount_usages SET status=? WHERE participant_id=? AND status != 'released'", status, participantId);
}
function setUsageAmount(participantId, amount) {
  run("UPDATE discount_usages SET amount_cents=? WHERE participant_id=? AND status != 'released'", amount, participantId);
}

function generateCode(prefix = 'PRV') {
  for (let i = 0; i < 10; i++) {
    const c = reference(prefix);
    if (!get('SELECT 1 FROM discount_codes WHERE code=?', c)) return c;
  }
  throw new Error('Could not generate code');
}

/** Codes a user can currently use (public + personal + their company's). */
function activeCodesFor(userId) {
  const now = Date.now();
  const rows = all(`SELECT d.* FROM discount_codes d
    WHERE d.active = 1 AND (d.valid_from IS NULL OR d.valid_from <= ?) AND (d.valid_until IS NULL OR d.valid_until >= ?)
      AND ( d.visibility = 'public'
         OR (d.visibility = 'personal' AND d.assigned_user_id = ?)
         OR (d.visibility = 'corporate' AND d.corporate_account_id IN (
              SELECT e.corporate_account_id FROM corporate_employees e JOIN corporate_accounts a ON a.id=e.corporate_account_id
              WHERE e.user_id = ? AND e.status='active' AND a.status='active')))
    ORDER BY d.visibility DESC, d.valid_until`, now, now, userId, userId);
  return rows.filter((c) =>
    (c.max_uses == null || usageCount(c.id) < c.max_uses) &&
    (c.max_uses_per_user == null || usageCount(c.id, userId) < c.max_uses_per_user)
  ).map(publicCode);
}

function publicCode(c) {
  return {
    id: c.id, code: c.code, description: c.description, kind: c.kind, value: c.value,
    label: c.kind === 'percent' ? `${c.value / 100}% off` : `€${(c.value / 100).toFixed(2)} off`,
    visibility: c.visibility, applies_to: c.applies_to, valid_until: c.valid_until, source: c.source,
  };
}

module.exports = { computeDiscount, validateCode, reserveUsage, setUsageStatus, setUsageAmount, generateCode, activeCodesFor, publicCode, usageCount };
