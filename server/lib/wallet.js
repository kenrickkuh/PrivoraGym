'use strict';
/**
 * PRIVORA prepaid wallet.
 *  - Customers top up through Stripe Checkout (one card fee per top-up).
 *  - Bookings are paid from the balance instantly; no card transaction per booking.
 *  - Refunds (cancellations, shared-session price drops) go back to the wallet immediately,
 *    so no Stripe refund (and no refund fee) is needed.
 * The ledger is append-only. The balance is the sum of the user's ledger rows and is always
 * read and written inside a serialized transaction, so it can never go below zero.
 */
const { get, all, insert } = require('../db');
const { fail, eur } = require('./util');

function balance(userId) {
  return get('SELECT COALESCE(SUM(amount_cents),0) b FROM wallet_transactions WHERE user_id=?', userId).b;
}

/** Inside tx. Posts a signed amount to the ledger. Refuses to go negative. */
function post(userId, type, amountCents, { paymentId, reservationId, refundId, description, createdBy, isSample } = {}) {
  if (!Number.isInteger(amountCents) || amountCents === 0) fail(400, 'Invalid wallet amount');
  const before = balance(userId);
  const after = before + amountCents;
  if (after < 0) {
    fail(402, `Your wallet balance (${eur(before)}) is not enough. Please top up ${eur(-after)} or more.`, 'insufficient_balance',
      { balance_cents: before, required_cents: -amountCents, shortfall_cents: -after });
  }
  return insert(`INSERT INTO wallet_transactions (user_id, type, amount_cents, balance_after_cents, payment_id, reservation_id, refund_id, description, created_by, is_sample, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`, userId, type, amountCents, after, paymentId || null, reservationId || null, refundId || null,
  description || null, createdBy || null, isSample ? 1 : 0, Date.now());
}

function history(userId, limit = 100) {
  return all(`SELECT w.id, w.type, w.amount_cents, w.balance_after_cents, w.description, w.created_at, w.reservation_id,
      p.reference payment_reference, p.mode payment_mode, r.reference reservation_reference
    FROM wallet_transactions w LEFT JOIN payments p ON p.id=w.payment_id LEFT JOIN reservations r ON r.id=w.reservation_id
    WHERE w.user_id=? ORDER BY w.id DESC LIMIT ?`, userId, limit);
}

/** Total of all customer balances (prepaid money still owed to customers). */
function totalOutstanding() {
  return get('SELECT COALESCE(SUM(amount_cents),0) b FROM wallet_transactions').b;
}

module.exports = { balance, post, history, totalOutstanding };
