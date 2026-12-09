'use strict';
/**
 * PRIVORA booking engine. Every price and availability decision is made here, server-side.
 *
 * Shared ("open") sessions — cost-sharing model
 *  - The slot price (e.g. €40) is always fully covered, so a session is never confirmed underpaid.
 *  - The host pays the full price when opening the session.
 *  - A joiner pays price / (participants incl. them), e.g. 2nd person €20, 3rd €13.33, 4th €10.
 *  - When a joiner's payment succeeds, earlier participants are automatically refunded the difference,
 *    so everyone ends up paying an equal share. Refunds never let the total collected drop below the
 *    slot price (minus granted discounts).
 *  - If a participant cancels, the remaining participants are never charged more.
 *
 * Payment: customers pay every booking from their prepaid wallet, inside the booking transaction
 * (instant confirmation, no payment hold). Refunds go back to the wallet. See lib/wallet.js.
 */
const { get, all, run, insert, tx, audit } = require('../db');
const { getSetting, slotPriceCents } = require('./settings');
const {
  fail, localToUtc, localDate, localTime, weekdayOf, hm, isDateStr, splitCents, vatSplit, reference, fmtDateTime, addDays, weekStart,
} = require('./util');
const discounts = require('./discounts');
const payments = require('./payments');
const access = require('./access');
const corporate = require('./corporate');
const wallet = require('./wallet');
const { notifyLater } = require('./notify');

const ACTIVE = "('pending','confirmed')";

// ------------------------------------------------------------------ slots
function daySlots(dateStr) {
  const hours = getSetting('opening_hours')[weekdayOf(dateStr)];
  const b = getSetting('booking');
  if (!hours || hours.closed) return [];
  const out = [];
  for (let m = hm(hours.open); m + b.duration_minutes <= hm(hours.close); m += b.slot_interval_minutes) {
    const start = localToUtc(dateStr, m);
    out.push({ start_at: start, end_at: start + b.duration_minutes * 60000, time: localTime(start) });
  }
  return out;
}

/** Start times for customers: every step (half hour) within the opening hours; each cell is one step long. */
function halfCells(dateStr) {
  const hours = getSetting('opening_hours')[weekdayOf(dateStr)];
  const b = getSetting('booking'); const step = b.step_minutes || 30;
  if (!hours || hours.closed) return [];
  const out = [];
  for (let m = hm(hours.open); m + step <= hm(hours.close); m += step) {
    const start = localToUtc(dateStr, m);
    out.push({ start_at: start, end_at: start + step * 60000, time: localTime(start) });
  }
  return out;
}
/** A valid booking length in minutes: at least the minimum, at most the maximum, in steps (1 h, 1.5 h, 2 h, ...). */
function bookingMinutes(v) {
  const b = getSetting('booking'); const step = b.step_minutes || 30;
  const n = v == null || v === '' ? b.duration_minutes : Number(v);
  const max = b.max_duration_minutes || b.duration_minutes;
  if (!Number.isInteger(n) || n < b.duration_minutes || n > max || n % step) {
    fail(400, `Choose a duration from ${b.duration_minutes / 60} h up to ${max / 60} h, in steps of ${step} minutes`, 'invalid_duration');
  }
  return n;
}

function overlapping(start, end) {
  return all(`SELECT * FROM reservations WHERE status IN ${ACTIVE} AND start_at < ? AND end_at > ?`, end, start);
}
function activeCount(reservationId) {
  return get(`SELECT COUNT(*) n FROM reservation_participants WHERE reservation_id=? AND status IN ${ACTIVE}`, reservationId).n;
}
function confirmedCount(reservationId) {
  return get("SELECT COUNT(*) n FROM reservation_participants WHERE reservation_id=? AND status='confirmed'", reservationId).n;
}

/** Availability for a business date, personalised for the user (if any). */
function getAvailability(dateStr, userId) {
  if (!isDateStr(dateStr)) fail(400, 'Invalid date');
  const b = getSetting('booking');
  const price = slotPriceCents();
  const vatBp = getSetting('pricing').vat_rate_bp;
  const now = Date.now();
  const horizonEnd = now + b.horizon_days * 864e5;
  const slots = daySlots(dateStr);
  if (!slots.length) return { date: dateStr, closed: true, slots: [], price_cents: price, vat_rate_bp: vatBp };
  const dayStart = slots[0].start_at; const dayEnd = slots[slots.length - 1].end_at;
  const res = all(`SELECT r.*, (SELECT COUNT(*) FROM reservation_participants p WHERE p.reservation_id=r.id AND p.status IN ${ACTIVE}) n
    FROM reservations r WHERE r.status IN ${ACTIVE} AND r.start_at < ? AND r.end_at > ?`, dayEnd, dayStart);
  const mine = userId ? new Set(all(`SELECT reservation_id FROM reservation_participants WHERE user_id=? AND status IN ${ACTIVE}`, userId).map((r) => r.reservation_id)) : new Set();

  const statusOf = (s) => {
    const r = res.find((x) => x.start_at < s.end_at && x.end_at > s.start_at);
    const base = { ...s, price_cents: price };
    const rs = r ? { res_start_at: r.start_at, res_end_at: r.end_at, first: r.start_at >= s.start_at } : {};
    if (s.start_at <= now + b.min_notice_minutes * 60000) {
      if (r && mine.has(r.id)) return { ...base, ...rs, status: 'mine', reservation_id: r.id, type: r.type };
      return { ...base, status: 'past' };
    }
    if (s.start_at > horizonEnd) return { ...base, status: 'unavailable' };
    if (!r) return { ...base, status: 'available' };
    if (mine.has(r.id)) return { ...base, ...rs, status: 'mine', reservation_id: r.id, type: r.type, participants: r.n, capacity: r.capacity };
    if (r.type !== 'shared') return { ...base, ...rs, status: 'booked', type: r.type };
    if (r.status !== 'confirmed') return { ...base, ...rs, status: 'booked', type: 'shared' };
    if (r.n >= r.capacity) return { ...base, ...rs, status: 'full', type: 'shared', participants: r.n, capacity: r.capacity };
    if (r.start_at - b.shared_join_cutoff_minutes * 60000 <= now) return { ...base, ...rs, status: 'booked', type: 'shared' };
    const shares = splitCents(r.price_cents, r.n + 1);
    return { ...base, ...rs, status: 'joinable', type: 'shared', reservation_id: r.id, participants: r.n, capacity: r.capacity,
      spaces_left: r.capacity - r.n, join_price_cents: shares[r.n], price_cents: r.price_cents };
  };
  // half-hour cells: what a customer can start where, and for how long at most (free cells in a row, up to the maximum)
  const step = b.step_minutes || 30; const maxMin = b.max_duration_minutes || b.duration_minutes;
  const halves = halfCells(dateStr).map(statusOf);
  for (let i = halves.length - 1; i >= 0; i--) {
    const h = halves[i];
    if (h.status !== 'available') continue;
    const nx = halves[i + 1];
    h.run_minutes = step + (nx && nx.status === 'available' && nx.start_at === h.end_at ? nx.run_minutes : 0);
  }
  for (const h of halves) {
    if (h.status !== 'available') continue;
    h.max_minutes = Math.min(maxMin, h.run_minutes); delete h.run_minutes;
    if (h.max_minutes < b.duration_minutes) h.status = 'short'; // free, but too short a gap for the minimum booking
  }
  return {
    date: dateStr, closed: false, price_cents: price, vat_rate_bp: vatBp, duration_minutes: b.duration_minutes,
    step_minutes: step, max_duration_minutes: maxMin, hour_price_cents: getSetting('pricing').hourly_price_cents,
    max_participants: b.max_participants, halves,
    slots: slots.map(statusOf),
  };
}

/** Upcoming open sessions anyone can join. */
function openSessions(userId, days = 14) {
  const now = Date.now();
  const b = getSetting('booking');
  return all(`SELECT r.*, (SELECT COUNT(*) FROM reservation_participants p WHERE p.reservation_id=r.id AND p.status IN ${ACTIVE}) n
      FROM reservations r WHERE r.type='shared' AND r.status='confirmed' AND r.start_at > ? AND r.start_at < ? ORDER BY r.start_at`,
  now + b.shared_join_cutoff_minutes * 60000, now + days * 864e5)
    .filter((r) => r.n < r.capacity)
    .map((r) => {
      const isMine = userId ? !!get(`SELECT 1 FROM reservation_participants WHERE reservation_id=? AND user_id=? AND status IN ${ACTIVE}`, r.id, userId) : false;
      return {
        reservation_id: r.id, start_at: r.start_at, end_at: r.end_at, date: localDate(r.start_at), time: localTime(r.start_at), end_time: localTime(r.end_at),
        duration_minutes: Math.round((r.end_at - r.start_at) / 60000),
        participants: r.n, capacity: r.capacity, spaces_left: r.capacity - r.n, price_cents: r.price_cents,
        join_price_cents: splitCents(r.price_cents, r.n + 1)[r.n], mine: isMine,
      };
    });
}

// ------------------------------------------------------------------ validation helpers
/** A customer booking: starts on the half-hour grid, lasts `minutes`, and every half hour of it is within opening hours. */
function assertBookableSlot(startAt, minutesIn) {
  const b = getSetting('booking');
  const now = Date.now();
  if (!Number.isFinite(startAt)) fail(400, 'Invalid start time');
  const minutes = bookingMinutes(minutesIn); const step = (b.step_minutes || 30) * 60000;
  const cache = {};
  const cellAt = (t) => { const d = localDate(t); cache[d] ||= halfCells(d); return cache[d].find((s) => s.start_at === t); };
  for (let t = startAt; t < startAt + minutes * 60000; t += step) {
    if (!cellAt(t)) fail(400, 'This time is outside opening hours or not on the booking grid', 'invalid_slot');
  }
  const slot = { start_at: startAt, end_at: startAt + minutes * 60000, minutes };
  if (startAt <= now + b.min_notice_minutes * 60000) fail(400, 'This time slot has already started or is too soon', 'slot_past');
  if (startAt > now + b.horizon_days * 864e5) fail(400, `Bookings can be made up to ${b.horizon_days} days ahead`, 'slot_horizon');
  return slot;
}
function assertUserCanBook(user) {
  if (!user) fail(401, 'Please log in');
  if (user.status !== 'active') fail(403, 'Your account is suspended. Please contact Privora.', 'suspended');
  if (!user.email_verified_at) fail(403, 'Please verify your email address before booking', 'email_unverified');
}
function assertNoPersonalClash(userId, start, end, exceptReservation) {
  const clash = get(`SELECT r.reference FROM reservation_participants p JOIN reservations r ON r.id=p.reservation_id
    WHERE p.user_id=? AND p.status IN ${ACTIVE} AND r.status IN ${ACTIVE} AND r.start_at < ? AND r.end_at > ? AND r.id != ?`, userId, end, start, exceptReservation || 0);
  if (clash) fail(409, `You already have a booking at this time (${clash.reference})`, 'personal_clash');
}

// ------------------------------------------------------------------ quote
/**
 * Price breakdown for creating or joining a session. Pure read: used for display AND recomputed
 * inside the booking transaction, so the customer always pays exactly what the server calculates.
 */
function quote(user, { start_at, type, reservation_id, code, use_corporate, duration_minutes }) {
  const vatBp = getSetting('pricing').vat_rate_bp;
  const minutes = reservation_id ? null : bookingMinutes(duration_minutes);
  let gross; let participantsAfter = 1; let res = null; let mode;
  if (reservation_id) {
    mode = 'join';
    res = get('SELECT * FROM reservations WHERE id=?', reservation_id);
    if (!res || res.type !== 'shared') fail(404, 'Open session not found');
    const n = activeCount(res.id);
    participantsAfter = n + 1;
    gross = splitCents(res.price_cents, participantsAfter)[n];
    type = 'shared';
  } else {
    mode = 'create';
    if (!['private', 'shared'].includes(type)) fail(400, 'Choose private or shared training');
    gross = slotPriceCents(minutes);
  }
  const result = {
    mode, type, slot_price_cents: res ? res.price_cents : gross, participants_after: participantsAfter,
    duration_minutes: res ? Math.round((res.end_at - res.start_at) / 60000) : minutes,
    capacity: res ? res.capacity : (type === 'shared' ? getSetting('booking').max_participants : 1),
    share_cents: gross, discount_cents: 0, discount: null, corporate: null, vat_rate_bp: vatBp,
  };
  if (type === 'shared') {
    const cap = result.capacity;
    result.share_examples = Array.from({ length: cap }, (_, i) => ({ participants: i + 1, per_person_cents: Math.floor(result.slot_price_cents / (i + 1)) }));
  }
  if (use_corporate) {
    // Company hours are fixed sessions agreed with Privora and blocked in the planner; employees don't book them.
    fail(400, 'Company hours are fixed sessions planned with Privora and cannot be booked in the app.', 'corporate_fixed');
  }
  {
    if (code) {
      const c = discounts.validateCode(code, { userId: user.id, type });
      result.discount_cents = discounts.computeDiscount(c, gross);
      result.discount = discounts.publicCode(c);
    }
    result.total_cents = gross - result.discount_cents;
  }
  const v = vatSplit(result.total_cents, vatBp);
  result.vat_cents = v.vat; result.net_cents = v.net;
  if (type === 'shared' && mode === 'create') {
    result.note = 'You pay the full session price now. Each time someone joins, the price is split equally and the difference is credited back to your wallet instantly.';
  } else if (mode === 'join') {
    result.note = `The session price is split between ${participantsAfter} people. Earlier participants get the difference back in their wallet automatically.`;
  }
  return result;
}

// ------------------------------------------------------------------ create / join
function sessionLabel(r) {
  return `${r.type === 'private' ? 'Private training' : 'Open training'} · ${fmtDateTime(r.start_at)}`;
}

/**
 * Creates a reservation (private or shared) and the host's participation.
 * opts.adminPayment: 'wallet' | 'manual' | 'complimentary' (admin-created bookings only; customers always pay from their wallet)
 */
async function createBooking(user, input, opts = {}) {
  const startAt = Number(input.start_at);
  const type = input.type;
  if (!opts.admin) assertUserCanBook(user);
  const pending = tx(() => {
    const slot = assertBookableSlot(startAt, input.duration_minutes);
    const clash = overlapping(slot.start_at, slot.end_at);
    if (clash.length) fail(409, 'Sorry — this time slot was just taken. Please choose another time.', 'slot_taken');
    assertNoPersonalClash(user.id, slot.start_at, slot.end_at);
    const q = quote(user, { start_at: startAt, type, code: opts.complimentary ? null : input.code, use_corporate: input.use_corporate, duration_minutes: slot.minutes });
    if (q.corporate && !q.corporate.sufficient) fail(409, `Not enough company hours left this week (${(q.corporate.minutes_available / 60).toFixed(1)} h available).`, 'corporate_balance');
    const b = getSetting('booking');
    const now = Date.now();
    const vatBp = getSetting('pricing').vat_rate_bp;
    const resId = insert(`INSERT INTO reservations (reference, type, status, start_at, end_at, capacity, price_cents, vat_rate_bp, created_by, source, notes, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, reference('PRV'), type, 'pending', slot.start_at, slot.end_at,
    type === 'shared' ? b.max_participants : 1, q.slot_price_cents, vatBp, opts.actorId || user.id,
    opts.admin ? 'admin' : (q.corporate ? 'corporate' : 'customer'), opts.notes || null, now, now);
    let discount = q.discount_cents; let due = q.total_cents;
    if (opts.complimentary) { discount = q.share_cents; due = 0; }
    const partId = insert(`INSERT INTO reservation_participants (reservation_id, user_id, status, is_host, share_cents, discount_code_id, discount_cents, amount_due_cents, paid_cents, corporate_account_id, corporate_minutes, hold_expires_at, joined_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, resId, user.id, 'pending', 1, q.share_cents, q.discount?.id || null, discount, due, 0,
    q.corporate?.account_id || null, q.corporate ? q.corporate.minutes_required : 0, now + b.payment_hold_minutes * 60000, now);
    if (q.discount) discounts.reserveUsage(q.discount.id, user.id, partId, q.discount_cents);
    if (q.corporate) corporate.debit(q.corporate.account_id, user.id, resId, slot.start_at, q.corporate.minutes_required);
    return finishParticipantSetup(user, resId, partId, due, discount, opts);
  });
  return afterSetup(user, pending);
}

async function joinShared(user, reservationId, input = {}) {
  assertUserCanBook(user);
  const pending = tx(() => {
    const r = get('SELECT * FROM reservations WHERE id=?', Number(reservationId));
    if (!r || r.type !== 'shared') fail(404, 'Open session not found');
    if (r.status !== 'confirmed') fail(409, 'This session is not open for joining', 'not_joinable');
    const b = getSetting('booking');
    if (r.start_at - b.shared_join_cutoff_minutes * 60000 <= Date.now()) fail(409, 'This session has already started and can no longer be joined', 'join_closed');
    // Capacity check + insert happen in one serialized transaction: the last space cannot be taken twice.
    const n = activeCount(r.id);
    if (n >= r.capacity) fail(409, 'This session is full', 'session_full');
    if (get(`SELECT 1 FROM reservation_participants WHERE reservation_id=? AND user_id=? AND status IN ${ACTIVE}`, r.id, user.id)) fail(409, 'You are already part of this session', 'already_joined');
    assertNoPersonalClash(user.id, r.start_at, r.end_at, r.id);
    const q = quote(user, { reservation_id: r.id, code: input.code });
    const now = Date.now();
    const partId = insert(`INSERT INTO reservation_participants (reservation_id, user_id, status, is_host, share_cents, discount_code_id, discount_cents, amount_due_cents, paid_cents, hold_expires_at, joined_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, r.id, user.id, 'pending', 0, q.share_cents, q.discount?.id || null, q.discount_cents, q.total_cents, 0, now + b.payment_hold_minutes * 60000, now);
    if (q.discount) discounts.reserveUsage(q.discount.id, user.id, partId, q.discount_cents);
    return finishParticipantSetup(user, r.id, partId, q.total_cents, q.discount_cents, {});
  });
  return afterSetup(user, pending);
}

/** Inside tx: confirm immediately when nothing is due, otherwise pay from the wallet (or record a manual payment). */
function finishParticipantSetup(user, resId, partId, due, discount, opts) {
  const r = get('SELECT * FROM reservations WHERE id=?', resId);
  if (due === 0) {
    const effects = confirmParticipant(partId, null);
    return { reservation_id: resId, participant_id: partId, confirmed: true, effects };
  }
  const manual = opts.adminPayment === 'manual';
  const p = payments.createPaymentRecord({ userId: user.id, reservationId: resId, participantId: partId, amountCents: due, vatBp: r.vat_rate_bp, discountCents: discount, description: sessionLabel(r), providerOverride: manual ? 'manual' : 'wallet' });
  // Throws 402 insufficient_balance when the wallet is short; the whole transaction (reservation included) rolls back.
  if (!manual) wallet.post(user.id, 'booking', -due, { paymentId: p.id, reservationId: resId, description: sessionLabel(r), createdBy: opts.actorId || user.id });
  const effects = markPaymentSucceeded(p.id, {});
  return { reservation_id: resId, participant_id: partId, confirmed: true, payment_id: p.id, effects };
}

async function afterSetup(user, pending) {
  if (pending.effects) runEffects(pending.effects);
  let checkoutUrl = null; let payment = null;
  if (pending.payment_id) {
    payment = get('SELECT * FROM payments WHERE id=?', pending.payment_id);
    if (payment.status === 'pending') {
      try {
        checkoutUrl = await payments.startCheckout(payment, user);
      } catch (e) {
        // Could not reach the provider: release the hold immediately so the slot is not blocked.
        tx(() => expireParticipant(pending.participant_id, 'checkout_failed'));
        fail(502, `Payment provider unavailable: ${e.message}`, 'checkout_failed');
      }
      payment = get('SELECT * FROM payments WHERE id=?', pending.payment_id);
    }
  }
  return {
    reservation: reservationDetail(pending.reservation_id, user.id),
    confirmed: pending.confirmed, payment: payments.publicPayment(payment), checkout_url: checkoutUrl,
  };
}

// ------------------------------------------------------------------ confirmation
/**
 * Inside tx. Marks a payment as succeeded and confirms the participant.
 * Handles late payments after a hold expired: re-activates if still possible, otherwise refunds in full.
 */
function markPaymentSucceeded(paymentId, { paymentIntent }) {
  const p = get('SELECT * FROM payments WHERE id=?', paymentId);
  if (!p) fail(404, 'Payment not found');
  if (p.status === 'succeeded' || p.status === 'refunded' || p.status === 'partially_refunded') return { already: true };
  if (p.kind === 'wallet_topup') {
    // Money received (even after the checkout expired): always credit the wallet.
    run("UPDATE payments SET status='succeeded', paid_at=?, provider_payment_intent=COALESCE(?, provider_payment_intent) WHERE id=?", Date.now(), paymentIntent || null, p.id);
    wallet.post(p.user_id, 'topup', p.amount_cents, { paymentId: p.id, description: 'Wallet top-up' });
    return { refunds: [], notifications: [[p.user_id, 'wallet_topup', { reference: p.reference, amount: p.amount_cents, balance: wallet.balance(p.user_id), mode: p.mode }, {}]] };
  }
  run("UPDATE payments SET status='succeeded', paid_at=?, provider_payment_intent=COALESCE(?, provider_payment_intent) WHERE id=?", Date.now(), paymentIntent || null, p.id);
  const part = get('SELECT * FROM reservation_participants WHERE id=?', p.participant_id);
  if (part.status === 'pending' || (part.status === 'expired' && canRevive(part))) {
    if (part.status === 'expired') reviveParticipant(part);
    run('UPDATE reservation_participants SET paid_cents = paid_cents + ? WHERE id=?', p.amount_cents, part.id);
    return confirmParticipant(part.id, p.id);
  }
  // Paid too late and the place is gone: refund everything.
  const refundId = payments.queueRefund(p.id, p.amount_cents, 'late_payment');
  return { refunds: [refundId], notifications: [] };
}

function canRevive(part) {
  const r = get('SELECT * FROM reservations WHERE id=?', part.reservation_id);
  if (r.start_at <= Date.now()) return false;
  if (r.status === 'cancelled') return false;
  if (r.status === 'expired') {
    return overlapping(r.start_at, r.end_at).length === 0;
  }
  if (r.type === 'shared') return activeCount(r.id) < r.capacity;
  return false;
}
function reviveParticipant(part) {
  const r = get('SELECT * FROM reservations WHERE id=?', part.reservation_id);
  if (r.status === 'expired') run("UPDATE reservations SET status='pending', updated_at=? WHERE id=?", Date.now(), r.id);
  run("UPDATE reservation_participants SET status='pending' WHERE id=?", part.id);
  if (part.discount_code_id) run("UPDATE discount_usages SET status='reserved' WHERE participant_id=?", part.id);
}

/** Inside tx. Confirms participant + reservation, rebalances shared costs, issues access credential. */
function confirmParticipant(partId, paymentId) {
  const now = Date.now();
  run("UPDATE reservation_participants SET status='confirmed', confirmed_at=?, hold_expires_at=NULL WHERE id=?", now, partId);
  const part = get('SELECT * FROM reservation_participants WHERE id=?', partId);
  const r = get('SELECT * FROM reservations WHERE id=?', part.reservation_id);
  if (r.status !== 'confirmed') run("UPDATE reservations SET status='confirmed', updated_at=? WHERE id=?", now, r.id);
  if (part.discount_code_id) discounts.setUsageStatus(part.id, 'used');
  const effects = { refunds: [], notifications: [], loyaltyUsers: [part.user_id] };
  if (r.type === 'shared') rebalance(r.id, effects);
  const cred = access.issueCredential(part.id);
  const s = getSetting('access');
  effects.notifications.push([part.user_id, 'booking_confirmed', {
    reservation_id: r.id, reference: r.reference, type: r.type, when: fmtDateTime(r.start_at),
    window: `${localTime(cred.valid_from)} – ${localTime(cred.valid_until)}`, reveal_minutes: s.early_entry_minutes,
  }, { reservationId: r.id }]);
  if (paymentId) {
    const p = get('SELECT * FROM payments WHERE id=?', paymentId);
    effects.notifications.push([part.user_id, 'payment_receipt', {
      reference: p.reference, description: p.description, amount: p.amount_cents, vat: p.vat_cents, net: p.net_cents, vat_rate_bp: p.vat_rate_bp, discount: p.discount_cents, mode: p.provider === 'manual' ? 'live' : p.mode, method: p.provider,
    }, { reservationId: r.id }]);
  }
  return effects;
}

/** Inside tx. Equalises shares among confirmed participants of a shared session (see header). */
function rebalance(reservationId, effects) {
  const r = get('SELECT * FROM reservations WHERE id=?', reservationId);
  const parts = all("SELECT * FROM reservation_participants WHERE reservation_id=? AND status='confirmed' ORDER BY joined_at, id", reservationId);
  const shares = splitCents(r.price_cents, parts.length);
  const targets = parts.map((p, i) => {
    const code = p.discount_code_id ? get('SELECT * FROM discount_codes WHERE id=?', p.discount_code_id) : null;
    const d = code ? discounts.computeDiscount(code, shares[i]) : (p.discount_cents >= p.share_cents ? shares[i] : 0); // complimentary stays free
    return { p, share: shares[i], discount: d, target: shares[i] - d };
  });
  let excess = targets.reduce((s, t) => s + t.p.paid_cents, 0) - targets.reduce((s, t) => s + t.target, 0);
  for (const t of targets) {
    let refund = 0;
    const over = t.p.paid_cents - t.target;
    if (over > 0 && excess > 0) {
      refund = Math.min(over, excess);
      excess -= refund;
      const pay = get("SELECT id FROM payments WHERE participant_id=? AND status IN ('succeeded','partially_refunded') ORDER BY id LIMIT 1", t.p.id);
      if (pay) {
        const rid = payments.queueRefund(pay.id, refund, 'shared_rebalance');
        effects.refunds.push(rid);
        effects.notifications.push([t.p.user_id, 'shared_refund', { when: fmtDateTime(r.start_at), participants: parts.length, refund }, { reservationId: r.id }]);
      } else refund = 0;
    }
    run('UPDATE reservation_participants SET share_cents=?, discount_cents=?, amount_due_cents=?, paid_cents=paid_cents-? WHERE id=?',
      t.share, t.discount, t.target, refund, t.p.id);
    if (t.p.discount_code_id) discounts.setUsageAmount(t.p.id, t.discount);
  }
}

function runEffects(effects) {
  if (!effects || effects.already) return;
  payments.processRefundsLater(effects.refunds);
  for (const n of effects.notifications || []) notifyLater(...n);
  for (const uid of effects.loyaltyUsers || []) setImmediate(() => { try { checkLoyalty(uid); } catch (e) { console.error('[loyalty]', e.message); } });
}

/** Called by webhook / redirect verification / test sandbox. */
function confirmPayment(paymentId, info = {}) {
  const effects = tx(() => markPaymentSucceeded(paymentId, info));
  runEffects(effects);
  return effects;
}

// ------------------------------------------------------------------ wallet top-up
async function startTopup(user, amountCents) {
  if (!user) fail(401, 'Please log in');
  if (user.status !== 'active') fail(403, 'Your account is suspended. Please contact Privora.', 'suspended');
  const w = getSetting('wallet');
  const amt = Number(amountCents);
  if (!Number.isInteger(amt) || amt < w.min_topup_cents || amt > w.max_topup_cents) {
    fail(400, `Top up between €${(w.min_topup_cents / 100).toFixed(2)} and €${(w.max_topup_cents / 100).toFixed(2)}`, 'invalid_amount');
  }
  const bal = wallet.balance(user.id);
  if (bal + amt > w.max_balance_cents) fail(400, `Your wallet can hold at most €${(w.max_balance_cents / 100).toFixed(2)}`, 'max_balance');
  const payment = tx(() => payments.createPaymentRecord({
    kind: 'wallet_topup', userId: user.id, amountCents: amt, vatBp: 0, description: 'PRIVORA wallet top-up',
    holdMinutes: Math.max(30, getSetting('booking').payment_hold_minutes),
  }));
  let url;
  try { url = await payments.startCheckout(payment, user); } catch (e) {
    run("UPDATE payments SET status='failed' WHERE id=?", payment.id);
    fail(502, `Payment provider unavailable: ${e.message}`, 'checkout_failed');
  }
  return { payment: payments.publicPayment(get('SELECT * FROM payments WHERE id=?', payment.id)), checkout_url: url };
}

/** Admin: manual credit (e.g. cash received, goodwill) or debit (correction). */
function adjustWallet(actor, userId, amountCents, note) {
  const amt = Number(amountCents);
  if (!Number.isInteger(amt) || amt === 0 || Math.abs(amt) > 1000000) fail(400, 'Enter a non-zero amount');
  if (!String(note || '').trim()) fail(400, 'Please add a note explaining the adjustment');
  if (!get('SELECT 1 FROM users WHERE id=?', userId)) fail(404, 'Customer not found');
  return tx(() => {
    const id = wallet.post(userId, 'adjustment', amt, { description: String(note).trim().slice(0, 200), createdBy: actor.id });
    audit(actor.id, 'admin.wallet_adjust', 'user', userId, { amount_cents: amt, note });
    return id;
  });
}

/**
 * Admin: pay part of a wallet balance back to the customer's card by refunding their top-ups
 * (newest first). Only for exceptional cases — card refunds can cost a provider fee.
 */
async function cashOutWallet(actor, userId, amountCents) {
  const amt = Number(amountCents);
  if (!Number.isInteger(amt) || amt <= 0) fail(400, 'Enter a positive amount');
  const refunds = tx(() => {
    const bal = wallet.balance(userId);
    if (amt > bal) fail(400, `The wallet balance is only €${(bal / 100).toFixed(2)}`);
    const tops = all("SELECT * FROM payments WHERE user_id=? AND kind='wallet_topup' AND status IN ('succeeded','partially_refunded') ORDER BY id DESC", userId);
    const refundable = tops.reduce((s, p) => s + p.amount_cents - p.refunded_cents, 0);
    if (amt > refundable) fail(400, `Only €${(refundable / 100).toFixed(2)} of top-ups can be refunded to a card. Use a wallet adjustment for the rest (e.g. paid out in cash).`);
    let left = amt; const ids = [];
    for (const p of tops) {
      const x = Math.min(left, p.amount_cents - p.refunded_cents);
      if (x <= 0) continue;
      const rid = payments.queueRefund(p.id, x, 'wallet_cashout');
      wallet.post(userId, 'cashout', -x, { paymentId: p.id, refundId: rid, description: 'Paid back to your card', createdBy: actor.id });
      ids.push(rid); left -= x;
      if (!left) break;
    }
    audit(actor.id, 'admin.wallet_cashout', 'user', userId, { amount_cents: amt });
    return ids;
  });
  for (const id of refunds) await payments.processRefund(id);
  return refunds.length;
}

// ------------------------------------------------------------------ expiry
function expireParticipant(partId, why) {
  const part = get('SELECT * FROM reservation_participants WHERE id=?', partId);
  if (!part || part.status !== 'pending') return null;
  run("UPDATE reservation_participants SET status='expired', hold_expires_at=NULL WHERE id=?", partId);
  if (part.discount_code_id) discounts.setUsageStatus(partId, 'released');
  if (part.corporate_account_id && part.corporate_minutes) {
    const r = get('SELECT start_at FROM reservations WHERE id=?', part.reservation_id);
    corporate.credit(part.corporate_account_id, part.user_id, part.reservation_id, r.start_at, part.corporate_minutes, 'Released (not completed)');
  }
  const pay = get("SELECT * FROM payments WHERE participant_id=? AND status='pending'", partId);
  if (pay) run("UPDATE payments SET status='expired' WHERE id=?", pay.id);
  if (activeCount(part.reservation_id) === 0) {
    run("UPDATE reservations SET status='expired', updated_at=? WHERE id=? AND status='pending'", Date.now(), part.reservation_id);
  }
  return pay;
}

function expireHolds() {
  const due = all("SELECT id FROM reservation_participants WHERE status='pending' AND hold_expires_at < ?", Date.now());
  const sessions = [];
  for (const d of due) {
    const pay = tx(() => expireParticipant(d.id, 'hold_expired'));
    if (pay && pay.provider === 'stripe' && pay.provider_session_id) sessions.push(pay.provider_session_id);
  }
  const topups = tx(() => {
    const rows = all("SELECT * FROM payments WHERE kind='wallet_topup' AND status='pending' AND expires_at < ?", Date.now());
    for (const p of rows) run("UPDATE payments SET status='expired' WHERE id=?", p.id);
    return rows;
  });
  for (const p of topups) if (p.provider === 'stripe' && p.provider_session_id) sessions.push(p.provider_session_id);
  for (const s of sessions) payments.expireStripeSession(s);
  return due.length + topups.length;
}

/** Customer abandons checkout: release the hold now. */
function abandonPayment(user, paymentRef) {
  const pay = tx(() => {
    const p = get('SELECT * FROM payments WHERE reference=? AND user_id=?', paymentRef, user.id);
    if (!p) fail(404, 'Payment not found');
    if (p.status !== 'pending') return null;
    if (p.kind === 'wallet_topup') { run("UPDATE payments SET status='expired' WHERE id=?", p.id); return p; }
    return expireParticipant(p.participant_id, 'abandoned');
  });
  if (pay && pay.provider === 'stripe' && pay.provider_session_id) payments.expireStripeSession(pay.provider_session_id);
}

// ------------------------------------------------------------------ cancellation
function refundPercent(startAt, now = Date.now()) {
  const c = getSetting('cancellation');
  const hours = (startAt - now) / 3600000;
  if (hours >= c.full_refund_hours) return 100;
  if (hours >= c.partial_refund_hours) return c.partial_refund_percent;
  return 0;
}

function cancellationPreview(user, partId, isAdmin) {
  const part = get('SELECT * FROM reservation_participants WHERE id=?', partId);
  if (!part || (!isAdmin && part.user_id !== user.id)) fail(404, 'Booking not found');
  const r = get('SELECT * FROM reservations WHERE id=?', part.reservation_id);
  const pct = isAdmin ? 100 : refundPercent(r.start_at);
  const c = getSetting('cancellation');
  const hours = (r.start_at - Date.now()) / 3600000;
  return {
    refund_percent: pct, refund_cents: Math.round((part.paid_cents * pct) / 100), paid_cents: part.paid_cents,
    corporate_minutes_restored: part.corporate_minutes && (isAdmin || hours >= c.corporate_restore_hours) ? part.corporate_minutes : 0,
    policy: c,
  };
}

function cancelParticipant(actor, partId, { isAdmin = false, reason = null, refundPercentOverride = null } = {}) {
  const effects = tx(() => {
    const part = get('SELECT * FROM reservation_participants WHERE id=?', partId);
    if (!part || (!isAdmin && part.user_id !== actor.id)) fail(404, 'Booking not found');
    const r = get('SELECT * FROM reservations WHERE id=?', part.reservation_id);
    if (part.status === 'pending') { expireParticipant(part.id, 'cancelled'); run("UPDATE reservation_participants SET status='cancelled', cancelled_at=? WHERE id=?", Date.now(), part.id); return { refunds: [], notifications: [] }; }
    if (part.status !== 'confirmed') fail(409, 'This booking is already cancelled');
    if (!isAdmin && r.end_at <= Date.now()) fail(409, 'This session has already taken place');
    if (!isAdmin && r.start_at <= Date.now()) fail(409, 'This session has already started and can no longer be cancelled');
    const pv = cancellationPreview(actor, part.id, isAdmin);
    const pct = refundPercentOverride != null ? refundPercentOverride : pv.refund_percent;
    const refundCents = Math.round((part.paid_cents * pct) / 100);
    const effects = { refunds: [], notifications: [] };
    if (refundCents > 0) {
      let remaining = refundCents;
      for (const pay of all("SELECT * FROM payments WHERE participant_id=? AND status IN ('succeeded','partially_refunded') ORDER BY id", part.id)) {
        const amt = Math.min(remaining, pay.amount_cents - pay.refunded_cents);
        if (amt > 0) { effects.refunds.push(payments.queueRefund(pay.id, amt, isAdmin ? 'admin' : 'cancellation')); remaining -= amt; }
      }
    }
    if (pv.corporate_minutes_restored) corporate.credit(part.corporate_account_id, part.user_id, r.id, r.start_at, part.corporate_minutes, 'Restored after cancellation');
    run("UPDATE reservation_participants SET status='cancelled', cancelled_at=?, paid_cents=paid_cents-? WHERE id=?", Date.now(), refundCents, part.id);
    if (part.discount_code_id && pct === 100) discounts.setUsageStatus(part.id, 'released');
    access.revokeForParticipant(part.id, 'cancelled');
    const left = all(`SELECT * FROM reservation_participants WHERE reservation_id=? AND status IN ${ACTIVE} ORDER BY joined_at`, r.id);
    if (left.length === 0) {
      run("UPDATE reservations SET status='cancelled', cancelled_at=?, cancel_reason=?, updated_at=? WHERE id=?", Date.now(), reason || 'Cancelled by customer', Date.now(), r.id);
    } else if (part.is_host) {
      run('UPDATE reservation_participants SET is_host=1 WHERE id=?', left[0].id);
    }
    effects.notifications.push([part.user_id, 'cancellation', {
      reference: r.reference, when: fmtDateTime(r.start_at), refund: refundCents, minutes_restored: pv.corporate_minutes_restored, reason,
    }, { reservationId: r.id }]);
    audit(actor.id, isAdmin ? 'admin.cancel_participant' : 'cancel_participant', 'reservation', r.id, { participant: part.id, refundCents, pct });
    return effects;
  });
  runEffects(effects);
  return effects;
}

function cancelReservation(actor, reservationId, reason) {
  const parts = all(`SELECT id FROM reservation_participants WHERE reservation_id=? AND status IN ${ACTIVE}`, reservationId);
  for (const p of parts) cancelParticipant(actor, p.id, { isAdmin: true, reason: reason || 'Cancelled by Privora', refundPercentOverride: 100 });
  tx(() => run("UPDATE reservations SET status='cancelled', cancelled_at=COALESCE(cancelled_at, ?), cancel_reason=?, updated_at=? WHERE id=? AND status IN ('pending','confirmed')", Date.now(), reason || 'Cancelled by Privora', Date.now(), reservationId));
}

// ------------------------------------------------------------------ admin modifications
function moveReservation(actor, reservationId, newStartAt) {
  tx(() => {
    const r = get('SELECT * FROM reservations WHERE id=?', reservationId);
    if (!r || !['pending', 'confirmed'].includes(r.status)) fail(404, 'Active reservation not found');
    const slot = assertBookableSlot(Number(newStartAt), Math.round((r.end_at - r.start_at) / 60000));
    const clash = overlapping(slot.start_at, slot.end_at).filter((x) => x.id !== r.id);
    if (clash.length) fail(409, 'The new time overlaps another reservation', 'slot_taken');
    for (const p of all(`SELECT user_id FROM reservation_participants WHERE reservation_id=? AND status IN ${ACTIVE}`, r.id)) {
      assertNoPersonalClash(p.user_id, slot.start_at, slot.end_at, r.id);
    }
    run('UPDATE reservations SET start_at=?, end_at=?, updated_at=? WHERE id=?', slot.start_at, slot.end_at, Date.now(), r.id);
    access.retimeForReservation(r.id);
    audit(actor.id, 'admin.move_reservation', 'reservation', r.id, { from: r.start_at, to: slot.start_at });
  });
}
function updateReservationMeta(actor, reservationId, { capacity, notes }) {
  tx(() => {
    const r = get('SELECT * FROM reservations WHERE id=?', reservationId);
    if (!r) fail(404, 'Reservation not found');
    if (capacity != null) {
      if (r.type !== 'shared') fail(400, 'Only open sessions have a capacity');
      const c = Number(capacity);
      if (!Number.isInteger(c) || c < activeCount(r.id) || c > 50) fail(400, `Capacity must be between ${activeCount(r.id)} and 50`);
      run('UPDATE reservations SET capacity=? WHERE id=?', c, r.id);
    }
    if (notes != null) run('UPDATE reservations SET notes=? WHERE id=?', String(notes).slice(0, 1000), r.id);
    run('UPDATE reservations SET updated_at=? WHERE id=?', Date.now(), r.id);
    audit(actor.id, 'admin.update_reservation', 'reservation', r.id, { capacity, notes });
  });
}
// ------------------------------------------------------------------ blocking & company slots
/** Company of an active employee (or null). */
function companyOf(userId) {
  return userId ? (get("SELECT corporate_account_id id FROM corporate_employees WHERE user_id=? AND status='active' ORDER BY id LIMIT 1", userId)?.id || null) : null;
}
function assertCompany(id) {
  if (id == null || id === '') return null;
  const a = get("SELECT id FROM corporate_accounts WHERE id=? AND status != 'cancelled'", Number(id));
  if (!a) fail(400, 'Unknown company');
  return a.id;
}
/** Admin slot check: on the grid of an open day and not in the past (no booking horizon for the owner). */
function assertAdminSlot(startAt) {
  if (!Number.isFinite(startAt)) fail(400, 'Invalid start time');
  const slot = daySlots(localDate(startAt)).find((s) => s.start_at === startAt);
  if (!slot) fail(400, 'This time is outside opening hours or not on the booking grid', 'invalid_slot');
  if (startAt <= Date.now()) fail(400, 'This time slot has already started or is too soon', 'slot_past');
  return slot;
}
/**
 * A company never gets more fixed hours than its package: per week (one-off company blocks) and in its weekly pattern
 * (recurring rules). The limit is the package's hours per week.
 */
const nlH = (m) => String(Math.round((m / 60) * 10) / 10).replace('.', ',');
function packageMinutes(companyId) {
  const r = get('SELECT p.hours_per_week FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id WHERE a.id=?', companyId);
  return Math.round((r ? r.hours_per_week : 0) * 60);
}
function assertCompanyWeek(companyId, slot) {
  const max = packageMinutes(companyId);
  const ws = weekStart(localDate(slot.start_at));
  const from = localToUtc(ws, 0); const to = localToUtc(addDays(ws, 7), 0);
  const used = get(`SELECT COALESCE(SUM((end_at - start_at) / 60000), 0) n FROM reservations WHERE corporate_account_id=? AND type='blocked' AND status='confirmed' AND start_at >= ? AND start_at < ?`, companyId, from, to).n;
  if (used + (slot.end_at - slot.start_at) / 60000 > max) {
    fail(409, `Het pakket van dit bedrijf heeft ${nlH(max)} u per week en de week van ${ws.split('-').reverse().join('/')} heeft al ${nlH(used)} u. Haal eerst een uur weg.`, 'package_limit');
  }
}
function plannedRuleMinutes(companyId) {
  return all('SELECT start_time, end_time FROM recurring_blocks WHERE corporate_account_id=? AND active=1', companyId).reduce((t, r) => t + hm(r.end_time) - hm(r.start_time), 0);
}
function insertHold(actor, slot, { notes, companyId, recurringId }) {
  if (companyId && !recurringId) assertCompanyWeek(companyId, slot);
  return insert(`INSERT INTO reservations (reference, type, status, start_at, end_at, capacity, price_cents, vat_rate_bp, created_by, source, notes, corporate_account_id, recurring_id, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, reference('BLK'), 'blocked', 'confirmed', slot.start_at, slot.end_at, 0, 0, 0, actor?.id || null, 'admin',
  notes || (companyId ? 'Reserved for company' : 'Blocked'), companyId || null, recurringId || null, Date.now(), Date.now());
}
/** Block one slot, for everyone or as a fixed session of one company. */
function blockSlot(actor, startAt, notes, companyId = null) {
  return tx(() => {
    const cid = assertCompany(companyId);
    const slot = assertAdminSlot(Number(startAt));
    if (overlapping(slot.start_at, slot.end_at).length) fail(409, 'This slot is already booked');
    const id = insertHold(actor, slot, { notes, companyId: cid });
    audit(actor.id, cid ? 'admin.reserve_slot_company' : 'admin.block_slot', 'reservation', id, { company: cid });
    return id;
  });
}
/** Block a set of slots (calendar multi-select). Already booked ones are skipped. */
function blockMany(actor, { start_ats, notes, corporate_account_id }) {
  if (!Array.isArray(start_ats) || !start_ats.length || start_ats.length > 500) fail(400, 'Choose at least one time slot');
  return tx(() => {
    const cid = assertCompany(corporate_account_id);
    const out = { blocked: 0, skipped: [] };
    for (const t of [...new Set(start_ats.map(Number))]) {
      const slot = assertAdminSlot(t);
      if (overlapping(slot.start_at, slot.end_at).length) { out.skipped.push(t); continue; }
      insertHold(actor, slot, { notes, companyId: cid }); out.blocked++;
    }
    audit(actor.id, 'admin.block_many', 'reservation', null, { company: cid, ...out });
    return out;
  });
}
function unblockMany(actor, ids) {
  if (!Array.isArray(ids) || !ids.length) fail(400, 'Choose at least one time slot');
  if (ids.some((id) => get("SELECT 1 FROM reservations WHERE id=? AND type='blocked' AND corporate_account_id IS NOT NULL", Number(id)))) fail(409, 'Fixed company hours stay in the calendar until the company cancels. Change them via the company planner (Vaste uren wijzigen).', 'company_fixed');
  return tx(() => {
    let n = 0;
    for (const id of ids.map(Number)) n += run("UPDATE reservations SET status='cancelled', cancelled_at=?, updated_at=? WHERE id=? AND type='blocked' AND status='confirmed' AND start_at > ?", Date.now(), Date.now(), id, Date.now()).changes;
    audit(actor.id, 'admin.unblock_many', 'reservation', null, { n });
    return { freed: n };
  });
}
/** Block every free slot of one day between two times. Returns what was blocked and what was skipped (already booked). */
function blockRange(actor, { date, from, to, notes, corporate_account_id }) {
  if (!isDateStr(date)) fail(400, 'Invalid date');
  if (!/^\d{2}:\d{2}$/.test(from || '') || !/^\d{2}:\d{2}$/.test(to || '') || hm(to) <= hm(from)) fail(400, 'Choose a start and end time');
  return tx(() => {
    const cid = assertCompany(corporate_account_id);
    const out = { blocked: 0, skipped: [] };
    for (const s of daySlots(date)) {
      const m = hm(s.time);
      if (m < hm(from) || m >= hm(to) || s.start_at <= Date.now()) continue;
      if (overlapping(s.start_at, s.end_at).length) { out.skipped.push(s.time); continue; }
      insertHold(actor, s, { notes, companyId: cid }); out.blocked++;
    }
    audit(actor.id, 'admin.block_range', 'day', null, { date, from, to, company: cid, ...out });
    return out;
  });
}
/**
 * Recurring blocks: weekly rules ("every Tuesday 12:00–14:00, for company X / for everyone").
 * Each occurrence is stored as a normal blocked reservation (recurring_id set) up to the booking horizon, so every
 * availability check already respects it. An occurrence the owner removes stays removed (it is never recreated);
 * occurrences that clash with an existing booking are skipped and reported.
 */
const COMPANY_AHEAD_DAYS = 365;
function materializeRecurring(ruleId = null, now = Date.now()) {
  const horizon = getSetting('booking').horizon_days;
  const rules = all(`SELECT * FROM recurring_blocks b WHERE active=1 ${ruleId ? 'AND id=?' : ''}
    AND (corporate_account_id IS NULL OR EXISTS (SELECT 1 FROM corporate_accounts a WHERE a.id=b.corporate_account_id AND a.status != 'cancelled'))`, ...(ruleId ? [ruleId] : []));
  const result = { created: 0, conflicts: [] };
  const today = localDate(now);
  for (const rule of rules) {
    tx(() => {
      // fixed company hours stand in the calendar a year ahead (until the company cancels); other rules up to the booking horizon
      const ahead = rule.corporate_account_id ? Math.max(horizon, COMPANY_AHEAD_DAYS) : horizon;
      for (let i = 0; i <= ahead + 1; i++) {
        const d = addDays(today, i);
        if (weekdayOf(d) !== rule.weekday || d < rule.valid_from || (rule.valid_until && d > rule.valid_until)) continue;
        for (const s of daySlots(d)) {
          const m = hm(s.time);
          if (m < hm(rule.start_time) || m >= hm(rule.end_time) || s.start_at <= now) continue;
          if (get('SELECT 1 FROM reservations WHERE recurring_id=? AND start_at=?', rule.id, s.start_at)) continue;
          if (overlapping(s.start_at, s.end_at).length) {
            if (!result.conflicts.some((c) => c.start_at === s.start_at)) result.conflicts.push({ rule_id: rule.id, date: d, time: s.time, start_at: s.start_at });
            continue;
          }
          insertHold(null, s, { notes: rule.note, companyId: rule.corporate_account_id, recurringId: rule.id }); result.created++;
        }
      }
    });
  }
  return result;
}
function createRecurring(actor, b) {
  const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const weekdays = (Array.isArray(b.weekdays) ? b.weekdays : [b.weekday]).filter((d) => days.includes(d));
  if (!weekdays.length) fail(400, 'Choose at least one day');
  if (!/^\d{2}:\d{2}$/.test(b.start_time || '') || !/^\d{2}:\d{2}$/.test(b.end_time || '') || hm(b.end_time) <= hm(b.start_time)) fail(400, 'Choose a start and end time');
  const from = isDateStr(b.valid_from) ? b.valid_from : localDate(Date.now());
  const cid0 = b.corporate_account_id ? Number(b.corporate_account_id) : null;
  const until = isDateStr(b.valid_until) && !cid0 ? b.valid_until : null; // company hours have no end date: they run until the company cancels
  if (until && until < from) fail(400, 'The end date must be after the start date');
  const cid = assertCompany(b.corporate_account_id);
  if (cid) {
    const max = packageMinutes(cid); const now = plannedRuleMinutes(cid); const add = (hm(b.end_time) - hm(b.start_time)) * weekdays.length;
    if (now + add > max) fail(409, `Het pakket heeft ${nlH(max)} u per week; er is al ${nlH(now)} u ingepland en dit voegt ${nlH(add)} u toe.`, 'package_limit');
  }
  const ids = weekdays.map((wd) => insert(`INSERT INTO recurring_blocks (corporate_account_id, weekday, start_time, end_time, valid_from, valid_until, note, active, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,1,?,?)`, cid, wd, b.start_time, b.end_time, from, until, String(b.note || '').slice(0, 200) || null, actor.id, Date.now()));
  const res = { ids, created: 0, conflicts: [] };
  for (const id of ids) { const r = materializeRecurring(id); res.created += r.created; res.conflicts.push(...r.conflicts); }
  audit(actor.id, 'admin.recurring_block_create', 'recurring_block', ids[0], { weekdays, start: b.start_time, end: b.end_time, company: cid, created: res.created });
  return res;
}
/** Stop a rule and free its future occurrences (bookings made in them are not touched). */
function deleteRecurring(actor, id, { force = false } = {}) {
  return tx(() => {
    const rule = get('SELECT * FROM recurring_blocks WHERE id=?', id);
    if (!rule) fail(404, 'Not found');
    if (rule.corporate_account_id && !force) fail(409, 'Fixed company hours stay in the calendar until the company cancels. Change them via the company planner (Vaste uren wijzigen).', 'company_fixed');
    run('UPDATE recurring_blocks SET active=0 WHERE id=?', id);
    const n = run("UPDATE reservations SET status='cancelled', cancelled_at=?, updated_at=? WHERE recurring_id=? AND type='blocked' AND status='confirmed' AND start_at > ?", Date.now(), Date.now(), id, Date.now()).changes;
    audit(actor.id, 'admin.recurring_block_delete', 'recurring_block', id, { freed: n });
    return { freed: n };
  });
}
/**
 * Weekly pattern of a company's fixed hours, for the "Vaste uren inplannen" planner: per weekday the bookable hours,
 * which of them belong to this company's rules, and which are already fixed for someone else.
 */
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const toHM = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function patternSlots(wd) {
  const hours = getSetting('opening_hours')[wd];
  const b = getSetting('booking');
  if (!hours || hours.closed) return [];
  const out = [];
  for (let m = hm(hours.open); m + b.duration_minutes <= hm(hours.close); m += b.slot_interval_minutes) out.push({ time: toHM(m), end: toHM(m + b.duration_minutes), m });
  return out;
}
function companyPattern(companyId) {
  const a = get(`SELECT a.id, a.name, a.status, p.name package_name, p.hours_per_week, p.days_per_week, p.session_hours FROM corporate_accounts a JOIN corporate_packages p ON p.id=a.package_id WHERE a.id=?`, companyId);
  if (!a) fail(404, 'Not found');
  const rules = all('SELECT b.*, c.name company FROM recurring_blocks b LEFT JOIN corporate_accounts c ON c.id=b.corporate_account_id WHERE b.active=1');
  const days = WEEKDAYS.map((wd) => ({
    weekday: wd,
    slots: patternSlots(wd).map((s) => {
      const r = rules.filter((x) => x.weekday === wd && s.m >= hm(x.start_time) && s.m < hm(x.end_time));
      const mine = r.find((x) => x.corporate_account_id === a.id);
      const other = r.find((x) => x.corporate_account_id !== a.id);
      return { time: s.time, end: s.end, mine: !!mine, taken: other ? (other.company || 'Geblokkeerd') : null };
    }),
  }));
  const mine = rules.filter((x) => x.corporate_account_id === a.id);
  return { account: a, days, rules: mine, duration_minutes: getSetting('booking').duration_minutes, valid_from: mine.length ? mine.map((x) => x.valid_from).sort()[0] : null };
}
/**
 * Save a company's weekly fixed hours. `hours` = [{weekday, time}] is the complete new pattern: rules that are still
 * fully selected stay, the others stop (their future occurrences are freed), new hours become new rules that are
 * blocked straight away up to the booking horizon.
 */
function saveCompanyPattern(actor, companyId, b = {}) {
  const P = companyPattern(companyId);
  const want = new Set();
  for (const h of Array.isArray(b.hours) ? b.hours : []) {
    const d = P.days.find((x) => x.weekday === h?.weekday);
    const s = d && d.slots.find((x) => x.time === h.time);
    if (!s) fail(400, 'This time is outside opening hours or not on the booking grid', 'invalid_slot');
    if (s.taken) fail(409, `${h.time} is already fixed for ${s.taken}`, 'slot_taken');
    want.add(`${h.weekday} ${h.time}`);
  }
  const max = Math.round(P.account.hours_per_week * 60);
  if (want.size * P.duration_minutes > max) fail(409, `Het pakket heeft maximaal ${nlH(max)} u per week; je koos ${nlH(want.size * P.duration_minutes)} u.`, 'package_limit');
  // packages with fixed sessions: at most N days a week, one unbroken session of X hours per day
  const { days_per_week: maxDays, session_hours: sesH } = P.account;
  if (maxDays && sesH) {
    const NL = { mon: 'maandag', tue: 'dinsdag', wed: 'woensdag', thu: 'donderdag', fri: 'vrijdag', sat: 'zaterdag', sun: 'zondag' };
    const byDay = {};
    for (const k of want) { const [wd, t] = k.split(' '); (byDay[wd] ||= []).push(hm(t)); }
    const dayCount = Object.keys(byDay).length;
    if (dayCount > maxDays) fail(409, `Het ${P.account.package_name}-pakket is ${maxDays} ${maxDays === 1 ? 'dag' : 'dagen'} per week; je koos ${dayCount} dagen.`, 'package_limit');
    for (const [wd, ms] of Object.entries(byDay)) {
      ms.sort((x, y) => x - y);
      if (ms.length * P.duration_minutes > sesH * 60) fail(409, `Per dag is het één sessie van ${nlH(sesH * 60)} u; op ${NL[wd]} koos je ${nlH(ms.length * P.duration_minutes)} u.`, 'package_limit');
      if (ms.some((m, i) => i && m - ms[i - 1] !== P.duration_minutes)) fail(409, `Per dag is het één aaneengesloten sessie van ${nlH(sesH * 60)} u (bv. 10:00 – 12:00); op ${NL[wd]} liggen de uren uit elkaar.`, 'package_limit');
    }
  }
  const slotsIn = (r) => P.days.find((d) => d.weekday === r.weekday).slots.filter((s) => hm(s.time) >= hm(r.start_time) && hm(s.time) < hm(r.end_time));
  const keep = P.rules.filter((r) => { const ss = slotsIn(r); return ss.length && ss.every((s) => want.has(`${r.weekday} ${s.time}`)); });
  const stop = P.rules.filter((r) => !keep.includes(r));
  const covered = new Set(keep.flatMap((r) => slotsIn(r).map((s) => `${r.weekday} ${s.time}`)));
  const res = { created: 0, freed: 0, rules_added: 0, rules_stopped: stop.length, conflicts: [] };
  for (const r of stop) res.freed += deleteRecurring(actor, r.id, { force: true }).freed;
  for (const d of P.days) {
    let cur = null;
    const flush = () => {
      if (!cur) return;
      const x = createRecurring(actor, { weekdays: [d.weekday], start_time: cur.start, end_time: cur.end, corporate_account_id: companyId, valid_from: b.valid_from, valid_until: b.valid_until, note: b.note });
      res.created += x.created; res.conflicts.push(...x.conflicts); res.rules_added++; cur = null;
    };
    for (const s of d.slots) {
      const k = `${d.weekday} ${s.time}`;
      if (!want.has(k) || covered.has(k)) { flush(); continue; }
      if (cur && hm(s.time) <= hm(cur.end)) cur.end = s.end; else { flush(); cur = { start: s.time, end: s.end }; }
    }
    flush();
  }
  audit(actor.id, 'admin.company_pattern', 'corporate_account', companyId, { hours: want.size, added: res.rules_added, stopped: res.rules_stopped });
  return { ...res, pattern: companyPattern(companyId) };
}
/** A company cancelled: stop its fixed hours and free every future company block. */
function releaseCompany(actor, companyId) {
  let freed = 0;
  for (const r of all('SELECT id FROM recurring_blocks WHERE corporate_account_id=? AND active=1', companyId)) freed += deleteRecurring(actor, r.id, { force: true }).freed;
  freed += run("UPDATE reservations SET status='cancelled', cancelled_at=?, updated_at=? WHERE corporate_account_id=? AND type='blocked' AND status='confirmed' AND start_at > ?", Date.now(), Date.now(), companyId, Date.now()).changes;
  audit(actor?.id || null, 'admin.company_released', 'corporate_account', companyId, { freed });
  return { freed };
}
/** Remove one blocked slot (frees the time again). */
function unblock(actor, id) {
  return tx(() => {
    const r = get("SELECT * FROM reservations WHERE id=? AND type='blocked' AND status='confirmed'", id);
    if (!r) fail(404, 'Not found');
    if (r.corporate_account_id) fail(409, 'Fixed company hours stay in the calendar until the company cancels. Change them via the company planner (Vaste uren wijzigen).', 'company_fixed');
    run("UPDATE reservations SET status='cancelled', cancelled_at=?, updated_at=? WHERE id=?", Date.now(), Date.now(), id);
    audit(actor.id, 'admin.unblock', 'reservation', id, {});
  });
}

// ------------------------------------------------------------------ loyalty
function checkLoyalty(userId) {
  const L = getSetting('loyalty');
  if (!L.enabled) return null;
  const u = get('SELECT u.created_at, p.discount_eligible FROM users u JOIN customer_profiles p ON p.user_id=u.id WHERE u.id=?', userId);
  if (!u || !u.discount_eligible) return null;
  if (Date.now() - u.created_at < L.min_account_age_days * 864e5) return null;
  const since = Date.now() - L.window_days * 864e5;
  const n = get(`SELECT COUNT(*) n FROM reservation_participants WHERE user_id=? AND status='confirmed' AND confirmed_at >= ? AND corporate_minutes = 0`, userId, since).n;
  if (n < L.bookings_required) return null;
  if (get('SELECT 1 FROM loyalty_awards WHERE user_id=? AND created_at >= ?', userId, since)) return null;
  const code = discounts.generateCode('VIP');
  const until = Date.now() + L.validity_days * 864e5;
  const id = insert(`INSERT INTO discount_codes (code, description, kind, value, visibility, assigned_user_id, applies_to, valid_from, valid_until, max_uses, max_uses_per_user, active, source, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, code, `Loyalty reward: ${L.bookings_required} sessions in ${L.window_days} days`, 'percent', L.discount_percent * 100,
  'personal', userId, 'all', Date.now(), until, L.max_uses, L.max_uses, 1, 'loyalty', Date.now());
  insert('INSERT INTO loyalty_awards (user_id, code_id, window_start, created_at) VALUES (?,?,?,?)', userId, id, since, Date.now());
  notifyLater(userId, 'discount_issued', {
    code, percent: L.discount_percent, until: new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
    loyalty: { bookings: L.bookings_required, days: L.window_days },
  });
  return code;
}

// ------------------------------------------------------------------ reminders
function sendReminders() {
  const h = getSetting('notifications').reminder_hours_before;
  const now = Date.now();
  const due = all(`SELECT rp.id, rp.user_id, r.id rid, r.reference, r.start_at FROM reservation_participants rp JOIN reservations r ON r.id=rp.reservation_id
    WHERE rp.status='confirmed' AND r.status='confirmed' AND rp.reminder_sent_at IS NULL AND r.start_at > ? AND r.start_at <= ?`, now, now + h * 3600000);
  for (const d of due) {
    run('UPDATE reservation_participants SET reminder_sent_at=? WHERE id=?', now, d.id);
    notifyLater(d.user_id, 'reminder', { reservation_id: d.rid, reference: d.reference, when: fmtDateTime(d.start_at), reveal_minutes: getSetting('access').early_entry_minutes }, { reservationId: d.rid });
  }
  return due.length;
}

// ------------------------------------------------------------------ read models
function reservationDetail(reservationId, viewerId, isAdmin = false) {
  const r = get('SELECT * FROM reservations WHERE id=?', reservationId);
  if (!r) fail(404, 'Booking not found');
  const parts = all(`SELECT rp.*, p.first_name, p.last_name, u.email FROM reservation_participants rp
    JOIN users u ON u.id=rp.user_id LEFT JOIN customer_profiles p ON p.user_id=rp.user_id
    WHERE rp.reservation_id=? ORDER BY rp.joined_at`, r.id);
  const mine = parts.filter((p) => p.user_id === viewerId).sort((a, b) => b.id - a.id)[0];
  if (!isAdmin && !mine) fail(404, 'Booking not found');
  const activeParts = parts.filter((p) => ['pending', 'confirmed'].includes(p.status));
  const now = Date.now();
  const out = {
    id: r.id, reference: r.reference, type: r.type, status: r.status, start_at: r.start_at, end_at: r.end_at,
    date: localDate(r.start_at), time: localTime(r.start_at), end_time: localTime(r.end_at),
    capacity: r.capacity, price_cents: r.price_cents, vat_rate_bp: r.vat_rate_bp,
    participants_count: activeParts.length, spaces_left: Math.max(0, r.capacity - activeParts.length),
    phase: r.status === 'cancelled' ? 'cancelled' : r.status === 'expired' ? 'expired' : now > r.end_at ? 'completed' : now >= r.start_at ? 'in_progress' : 'upcoming',
    // Customers see first names only of co-participants (privacy); admins see everything.
    participants: (isAdmin ? parts : activeParts).map((p) => ({
      id: isAdmin || p.user_id === viewerId ? p.id : undefined,
      name: isAdmin ? `${p.first_name} ${p.last_name}` : (p.user_id === viewerId ? 'You' : p.first_name),
      email: isAdmin ? p.email : undefined, user_id: isAdmin ? p.user_id : undefined,
      status: p.status, is_host: !!p.is_host, is_you: p.user_id === viewerId,
      share_cents: isAdmin || p.user_id === viewerId ? p.share_cents : undefined,
      paid_cents: isAdmin ? p.paid_cents : undefined, discount_cents: isAdmin ? p.discount_cents : undefined,
      corporate_minutes: isAdmin ? p.corporate_minutes : undefined,
    })),
    notes: isAdmin ? r.notes : undefined, cancel_reason: r.cancel_reason, source: r.source,
  };
  if (r.type === 'shared') out.next_join_price_cents = out.spaces_left > 0 ? splitCents(r.price_cents, activeParts.length + 1)[activeParts.length] : null;
  if (mine) {
    const cred = get('SELECT * FROM access_credentials WHERE participant_id=? ORDER BY id DESC LIMIT 1', mine.id);
    const pays = all('SELECT * FROM payments WHERE participant_id=? ORDER BY id', mine.id);
    const refunds = all(`SELECT f.* FROM refunds f JOIN payments p ON p.id=f.payment_id WHERE p.participant_id=? ORDER BY f.id`, mine.id);
    const code = mine.discount_code_id ? get('SELECT code FROM discount_codes WHERE id=?', mine.discount_code_id) : null;
    out.my = {
      participant_id: mine.id, status: mine.status, is_host: !!mine.is_host, share_cents: mine.share_cents,
      discount_cents: mine.discount_cents, discount_code: code?.code || null, amount_due_cents: mine.amount_due_cents, paid_cents: mine.paid_cents,
      corporate_minutes: mine.corporate_minutes, hold_expires_at: mine.hold_expires_at,
      payments: pays.map(payments.publicPayment), refunds: refunds.map((f) => ({ amount_cents: f.amount_cents, reason: f.reason, status: f.status, created_at: f.created_at })),
      // The PIN and QR code are only released once the access window opens (a few minutes before the start).
      access: cred ? (() => {
        const st = access.credentialState(cred);
        const reveal = mine.status === 'confirmed' && st === 'active';
        return {
          id: cred.id, pin: reveal ? cred.pin : null, valid_from: cred.valid_from, valid_until: cred.valid_until, reveal_at: cred.valid_from,
          state: st, revealed: reveal, qr_url: reveal ? `/api/access/${cred.id}/qr.svg` : null,
        };
      })() : null,
      cancellation: mine.status === 'confirmed' && now < r.start_at ? cancellationPreview({ id: viewerId }, mine.id, false) : null,
    };
  }
  return out;
}

function myBookings(userId) {
  const rows = all(`SELECT rp.reservation_id, MAX(rp.id) pid FROM reservation_participants rp WHERE rp.user_id=?
    AND rp.status IN ('pending','confirmed','cancelled') GROUP BY rp.reservation_id`, userId);
  return rows.map((x) => reservationDetail(x.reservation_id, userId)).sort((a, b) => a.start_at - b.start_at);
}

module.exports = {
  daySlots, getAvailability, openSessions, quote, createBooking, joinShared, confirmPayment, markPaymentSucceeded,
  expireHolds, abandonPayment, cancellationPreview, cancelParticipant, cancelReservation, moveReservation,
  updateReservationMeta, blockSlot, blockRange, blockMany, unblockMany, materializeRecurring, createRecurring, deleteRecurring, companyPattern, saveCompanyPattern, releaseCompany, unblock, companyOf, checkLoyalty, startTopup, adjustWallet, cashOutWallet, sendReminders, reservationDetail, myBookings, refundPercent, runEffects, addDays,
};
