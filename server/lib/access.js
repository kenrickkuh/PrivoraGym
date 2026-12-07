'use strict';
const crypto = require('crypto');
const { get, all, run, insert } = require('../db');
const { getSetting } = require('./settings');
const { randomToken } = require('./util');

/**
 * Smart-lock provider adapters. Each adapter must implement provision/revoke against real hardware.
 * None are connected yet: they report 'not_connected' instead of pretending a door was programmed.
 * To connect hardware, implement the adapter using the vendor API (see docs/INTEGRATIONS.md).
 */
const PROVIDERS = {
  none: { label: 'No lock connected', connected: false },
  nuki: { label: 'Nuki Smart Lock (Web API)', connected: false, needs: ['NUKI_API_TOKEN', 'NUKI_SMARTLOCK_ID'] },
  salto_ks: { label: 'SALTO KS', connected: false, needs: ['SALTO_CLIENT_ID', 'SALTO_CLIENT_SECRET', 'SALTO_SITE_ID'] },
  igloohome: { label: 'igloohome (algoPIN)', connected: false, needs: ['IGLOO_API_KEY', 'IGLOO_DEVICE_ID'] },
  custom_webhook: { label: 'Custom controller (uses /api/access/verify)', connected: false, needs: ['ACCESS_DEVICE_KEY'] },
};

function providerStatus() {
  const s = getSetting('access');
  const p = PROVIDERS[s.provider] || PROVIDERS.none;
  const config = require('../config');
  // The verify endpoint is live as soon as a device key exists; a physical controller must still call it.
  const verifyReady = !!config.access.deviceKey;
  return { provider: s.provider, label: p.label, hardware_connected: p.connected, verify_endpoint_ready: verifyReady, needs: p.needs || [] };
}

function uniquePin(len, from, until) {
  for (let i = 0; i < 50; i++) {
    const max = 10 ** len;
    const pin = String(crypto.randomInt(0, max)).padStart(len, '0');
    if (/^(\d)\1+$/.test(pin)) continue; // avoid 000000 etc.
    const clash = get(`SELECT 1 FROM access_credentials WHERE pin = ? AND status='active' AND valid_from < ? AND valid_until > ?`, pin, until, from);
    if (!clash) return pin;
  }
  throw new Error('Could not allocate a unique PIN');
}

/** Called inside the confirmation transaction. Idempotent per participant. */
function issueCredential(participantId) {
  const existing = get("SELECT * FROM access_credentials WHERE participant_id=? AND status='active'", participantId);
  if (existing) return existing;
  const p = get(`SELECT rp.id, rp.user_id, r.id reservation_id, r.start_at, r.end_at FROM reservation_participants rp
    JOIN reservations r ON r.id = rp.reservation_id WHERE rp.id = ?`, participantId);
  const s = getSetting('access');
  const from = p.start_at - s.early_entry_minutes * 60000;
  const until = p.end_at + s.grace_minutes * 60000;
  const id = insert(`INSERT INTO access_credentials (reservation_id, participant_id, user_id, pin, token, valid_from, valid_until, status, provider, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, p.reservation_id, p.id, p.user_id, uniquePin(s.pin_length, from, until), randomToken(24), from, until, 'active', s.provider, Date.now());
  return get('SELECT * FROM access_credentials WHERE id=?', id);
}

function revokeForParticipant(participantId, reason) {
  run("UPDATE access_credentials SET status='revoked', revoked_reason=? WHERE participant_id=? AND status='active'", reason, participantId);
}

/** Re-time credentials after an admin moves a reservation. */
function retimeForReservation(reservationId) {
  const r = get('SELECT start_at, end_at FROM reservations WHERE id=?', reservationId);
  const s = getSetting('access');
  run("UPDATE access_credentials SET valid_from=?, valid_until=? WHERE reservation_id=? AND status='active'",
    r.start_at - s.early_entry_minutes * 60000, r.end_at + s.grace_minutes * 60000, reservationId);
}

function credentialState(c, now = Date.now()) {
  if (!c) return 'none';
  if (c.status === 'revoked') return 'revoked';
  if (now > c.valid_until) return 'expired';
  if (now < c.valid_from) return 'scheduled';
  return 'active';
}

/**
 * Door-side validation. Used by the hardware endpoint (device key) and by the admin test tool.
 * Grants only an active, non-revoked credential inside its time window for a confirmed participant.
 */
function verify({ token, pin, door_id }, source = 'device') {
  const now = Date.now();
  let c = null; let method = null;
  if (token) { method = 'qr'; c = get('SELECT * FROM access_credentials WHERE token = ?', String(token).replace(/^PRIVORA:ACCESS:/, '')); }
  else if (pin) {
    method = 'pin';
    c = get("SELECT * FROM access_credentials WHERE pin = ? AND status='active' AND valid_from <= ? AND valid_until >= ?", String(pin), now, now)
      || get('SELECT * FROM access_credentials WHERE pin = ? ORDER BY valid_from DESC LIMIT 1', String(pin));
  }
  let result = 'denied'; let reason;
  if (!c) reason = 'unknown_credential';
  else {
    const state = credentialState(c, now);
    const part = get('SELECT rp.status, r.status rstatus FROM reservation_participants rp JOIN reservations r ON r.id=rp.reservation_id WHERE rp.id=?', c.participant_id);
    if (state === 'revoked') reason = 'revoked';
    else if (state === 'expired') reason = 'expired';
    else if (state === 'scheduled') reason = 'not_yet_valid';
    else if (!part || part.status !== 'confirmed' || part.rstatus !== 'confirmed') reason = 'booking_not_confirmed';
    else { result = 'granted'; reason = 'ok'; }
  }
  insert('INSERT INTO access_events (credential_id, door_id, method, result, reason, source, at) VALUES (?,?,?,?,?,?,?)',
    c ? c.id : null, door_id || getSetting('access').door_id, method, result, reason, source, now);
  return { result, reason, credential_id: c ? c.id : null, valid_from: c?.valid_from, valid_until: c?.valid_until };
}

function credentialsForUser(userId) {
  return all('SELECT * FROM access_credentials WHERE user_id=? ORDER BY valid_from DESC', userId);
}

module.exports = { PROVIDERS, providerStatus, issueCredential, revokeForParticipant, retimeForReservation, credentialState, verify, credentialsForUser };
