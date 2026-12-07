'use strict';
const crypto = require('crypto');
const config = require('../config');

class AppError extends Error {
  constructor(status, message, code, details) {
    super(message);
    this.status = status;
    this.code = code || 'error';
    this.details = details || null;
  }
}
const fail = (status, message, code, details) => { throw new AppError(status, message, code, details); };

// ---------------- Time (business timezone, default Europe/Brussels) ----------------
const TZ = config.timezone;
const dtf = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
});
function parts(ts) {
  const o = {};
  for (const p of dtf.formatToParts(new Date(ts))) o[p.type] = p.value;
  return {
    y: +o.year, m: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second,
    weekday: o.weekday.toLowerCase().slice(0, 3),
  };
}
function tzOffset(ts) {
  const p = parts(ts);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ts / 1000) * 1000;
}
/** Local business date 'YYYY-MM-DD' + minutes since midnight -> UTC epoch ms */
function localToUtc(dateStr, minutes) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, 0) + minutes * 60000;
  let ts = guess - tzOffset(guess);
  const off2 = tzOffset(ts);
  if (guess - off2 !== ts) ts = guess - off2;
  return ts;
}
const pad = (n) => String(n).padStart(2, '0');
function localDate(ts) { const p = parts(ts); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; }
function localTime(ts) { const p = parts(ts); return `${pad(p.h)}:${pad(p.mi)}`; }
function localMinutes(ts) { const p = parts(ts); return p.h * 60 + p.mi; }
function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
/** Monday of the ISO week containing dateStr */
function weekStart(dateStr) {
  const idx = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 }[weekdayOf(dateStr)];
  return addDays(dateStr, -idx);
}
function hm(str) { const [h, m] = String(str).split(':').map(Number); return h * 60 + (m || 0); }
function isDateStr(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)); }
function fmtDateTime(ts) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ts));
}

// ---------------- Money ----------------
/** Split a VAT-inclusive gross amount into net + VAT (integer cents). */
function vatSplit(grossCents, vatBp) {
  const net = Math.round((grossCents * 10000) / (10000 + vatBp));
  return { gross: grossCents, net, vat: grossCents - net };
}
/** Divide total cents across n people; earlier people carry the extra cents so the sum is exact. */
function splitCents(total, n) {
  const base = Math.floor(total / n);
  const rem = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}
const eur = (c) => '€' + (c / 100).toFixed(2);

// ---------------- Tokens ----------------
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
function reference(prefix) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(7)) s += alphabet[b % alphabet.length];
  return `${prefix}-${s}`;
}

module.exports = {
  AppError, fail, TZ, parts, localToUtc, localDate, localTime, localMinutes, weekdayOf, addDays,
  weekStart, hm, pad, isDateStr, fmtDateTime, vatSplit, splitCents, eur, randomToken, sha256, reference,
};
