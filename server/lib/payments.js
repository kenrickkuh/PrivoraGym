'use strict';
const crypto = require('crypto');
const config = require('../config');
const { get, all, run, insert } = require('../db');
const { vatSplit, reference } = require('./util');
const wallet = require('./wallet');

/**
 * Payment providers
 *  - stripe : real Stripe Checkout (test or live keys). Confirmation via webhook + server-side session retrieval.
 *  - test   : sandbox used ONLY when Stripe keys are absent and test payments are allowed (never in production
 *             by default). Every screen, email and record shows "TEST MODE — no money charged".
 *  - manual : admin-recorded offline payment (cash / bank transfer) — a real business action, not a simulation.
 *  - wallet : a booking paid from the customer's prepaid PRIVORA wallet. Refunds of wallet payments are
 *             credited straight back to the wallet (no card refund, no provider fee).
 * Card payments (Stripe / test) are used only for wallet top-ups.
 */
const provider = () => config.paymentProvider;

async function stripeApi(method, path, params) {
  const body = params ? new URLSearchParams(flatten(params)).toString() : undefined;
  const res = await fetch(`https://api.stripe.com/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.stripe.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Stripe-Version': '2024-06-20',
    },
    body,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error?.message || `Stripe error ${res.status}`);
  return json;
}
function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') flatten(v, key, out); else out[key] = String(v);
  }
  return out;
}

function createPaymentRecord({ kind = 'booking', userId, reservationId, participantId, amountCents, vatBp, discountCents, description, holdMinutes, providerOverride }) {
  const { net, vat } = vatSplit(amountCents, vatBp);
  const prov = providerOverride || provider();
  if (prov === 'none') {
    const { AppError } = require('./util');
    throw new AppError(503, 'Online payments are not configured yet. Please contact Privora.', 'payments_unavailable');
  }
  const id = insert(`INSERT INTO payments (reference, kind, user_id, reservation_id, participant_id, provider, mode, status, currency, amount_cents, vat_cents, net_cents, vat_rate_bp, discount_cents, description, created_at, expires_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    reference(kind === 'wallet_topup' ? 'TOP' : 'PAY'), kind, userId, reservationId || null, participantId || null, prov,
    prov === 'manual' ? 'live' : config.paymentMode, 'pending', 'eur', amountCents, vat, net, vatBp, discountCents || 0, description,
    Date.now(), holdMinutes ? Date.now() + holdMinutes * 60000 : null);
  return get('SELECT * FROM payments WHERE id=?', id);
}

/** Creates a hosted checkout for a pending payment. Returns the URL the customer must open. */
async function startCheckout(payment, user) {
  if (payment.provider === 'test') {
    const url = `/app/#/pay/${payment.reference}`;
    run('UPDATE payments SET checkout_url=? WHERE id=?', url, payment.id);
    return url;
  }
  if (payment.provider !== 'stripe') throw new Error('Unsupported provider');
  const session = await stripeApi('POST', '/checkout/sessions', {
    mode: 'payment',
    customer_email: user.email,
    client_reference_id: payment.reference,
    success_url: `${config.appUrl}/app/#/payment-return/${payment.reference}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.appUrl}/app/#/payment-return/${payment.reference}?cancelled=1`,
    expires_at: Math.floor((payment.expires_at || Date.now() + 30 * 60000) / 1000),
    metadata: { payment_reference: payment.reference, kind: payment.kind },
    payment_intent_data: { metadata: { payment_reference: payment.reference } },
    line_items: [{
      quantity: 1,
      price_data: {
        currency: 'eur',
        unit_amount: payment.amount_cents,
        product_data: { name: payment.description || 'PRIVORA wallet top-up' },
      },
    }],
  });
  run('UPDATE payments SET provider_session_id=?, checkout_url=? WHERE id=?', session.id, session.url, payment.id);
  return session.url;
}

/** Server-side check of a Stripe Checkout Session (used on redirect return, in addition to webhooks). */
async function fetchStripeSession(sessionId) {
  return stripeApi('GET', `/checkout/sessions/${encodeURIComponent(sessionId)}`);
}
async function expireStripeSession(sessionId) {
  try { await stripeApi('POST', `/checkout/sessions/${encodeURIComponent(sessionId)}/expire`); } catch (_) { /* already completed/expired */ }
}

/** Verifies the Stripe-Signature header (v1 HMAC-SHA256, 5 min tolerance). */
function verifyStripeSignature(rawBody, header) {
  if (!config.stripe.webhookSecret) return false;
  const parts = Object.fromEntries(String(header || '').split(',').map((kv) => kv.split('=')));
  const t = parts.t; const v1 = String(header || '').split(',').filter((x) => x.startsWith('v1=')).map((x) => x.slice(3));
  if (!t || !v1.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac('sha256', config.stripe.webhookSecret).update(`${t}.${rawBody}`).digest('hex');
  return v1.some((sig) => sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
}

/** Records a refund (pending). Must be processed with processRefund() after the transaction commits. */
function queueRefund(paymentId, amountCents, reason) {
  if (amountCents <= 0) return null;
  const p = get('SELECT * FROM payments WHERE id=?', paymentId);
  const refundable = p.amount_cents - p.refunded_cents;
  const amt = Math.min(amountCents, refundable);
  if (amt <= 0) return null;
  const { net, vat } = vatSplit(amt, p.vat_rate_bp);
  run('UPDATE payments SET refunded_cents = refunded_cents + ?, status = ? WHERE id=?',
    amt, p.refunded_cents + amt >= p.amount_cents ? 'refunded' : 'partially_refunded', p.id);
  if (p.provider === 'wallet') {
    // Wallet payment: credit the wallet immediately, inside the same transaction. No card refund needed.
    const id = insert('INSERT INTO refunds (payment_id, amount_cents, vat_cents, net_cents, reason, status, provider_refund_id, created_at, processed_at) VALUES (?,?,?,?,?,?,?,?,?)',
      p.id, amt, vat, net, reason, 'succeeded', 'wallet', Date.now(), Date.now());
    const label = { cancellation: 'Refund: cancellation', shared_rebalance: 'Refund: someone joined your open session', admin: 'Refund by Privora', late_payment: 'Refund' }[reason] || 'Refund';
    wallet.post(p.user_id, 'refund', amt, { paymentId: p.id, reservationId: p.reservation_id, refundId: id, description: label });
    return null; // nothing left to process with a provider
  }
  return insert('INSERT INTO refunds (payment_id, amount_cents, vat_cents, net_cents, reason, status, created_at) VALUES (?,?,?,?,?,?,?)',
    p.id, amt, vat, net, reason, 'pending', Date.now());
}

async function processRefund(refundId) {
  const r = get('SELECT r.*, p.provider, p.provider_payment_intent FROM refunds r JOIN payments p ON p.id=r.payment_id WHERE r.id=?', refundId);
  if (!r || r.status !== 'pending') return;
  try {
    if (r.provider === 'stripe') {
      if (!r.provider_payment_intent) throw new Error('No payment intent on record');
      const out = await stripeApi('POST', '/refunds', {
        payment_intent: r.provider_payment_intent, amount: r.amount_cents,
        metadata: { privora_refund_id: r.id, reason: r.reason },
      });
      run("UPDATE refunds SET status='succeeded', provider_refund_id=?, processed_at=? WHERE id=?", out.id, Date.now(), r.id);
    } else {
      // test sandbox / manual payment: recorded refund (manual refunds are paid out by the business).
      run("UPDATE refunds SET status='succeeded', provider_refund_id=?, processed_at=? WHERE id=?", r.provider === 'test' ? 'test_refund' : 'manual_refund', Date.now(), r.id);
    }
  } catch (e) {
    run("UPDATE refunds SET status='failed', error=? WHERE id=?", String(e.message).slice(0, 500), r.id);
  }
}
function processRefundsLater(ids) {
  const list = (ids || []).filter(Boolean);
  if (list.length) setImmediate(() => list.reduce((p, id) => p.then(() => processRefund(id)), Promise.resolve()));
}
async function retryFailedRefunds() {
  for (const r of all("SELECT id FROM refunds WHERE status='pending' AND created_at < ?", Date.now() - 60000)) await processRefund(r.id);
}

function publicPayment(p) {
  if (!p) return null;
  return {
    id: p.id, reference: p.reference, kind: p.kind, status: p.status, provider: p.provider, mode: p.mode,
    amount_cents: p.amount_cents, vat_cents: p.vat_cents, net_cents: p.net_cents, vat_rate_bp: p.vat_rate_bp,
    discount_cents: p.discount_cents, refunded_cents: p.refunded_cents, description: p.description,
    created_at: p.created_at, paid_at: p.paid_at, expires_at: p.expires_at, reservation_id: p.reservation_id,
    checkout_url: p.status === 'pending' ? p.checkout_url : null,
  };
}

module.exports = {
  provider, stripeApi, createPaymentRecord, startCheckout, fetchStripeSession, expireStripeSession,
  verifyStripeSignature, queueRefund, processRefund, processRefundsLater, retryFailedRefunds, publicPayment,
};
