// PRIVORA shared front-end core
import { locale } from './i18n.js';
export { t, lang, setLang } from './i18n.js';
export const TZ = 'Europe/Brussels';

// ---------- API ----------
export async function api(method, url, body) {
  const res = await fetch(url, {
    method, credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) data = await res.json();
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status; err.code = data && data.code; err.data = data || {};
    throw err;
  }
  return data;
}

// ---------- escaping & formatting ----------
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const eur = (c, opts = {}) => {
  const v = (c || 0) / 100;
  return new Intl.NumberFormat('nl-BE', { style: 'currency', currency: 'EUR', minimumFractionDigits: opts.round && Number.isInteger(v) ? 0 : 2 }).format(v);
};
export const pct = (bp) => `${(bp / 100).toLocaleString('en', { maximumFractionDigits: 2 })}%`;
const f = (o) => new Intl.DateTimeFormat(locale, { timeZone: TZ, ...o });
export const fmt = {
  time: (ts) => f({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ts),
  day: (ts) => f({ weekday: 'long', day: 'numeric', month: 'long' }).format(ts),
  dayShort: (ts) => f({ weekday: 'short', day: 'numeric', month: 'short' }).format(ts),
  date: (ts) => f({ day: 'numeric', month: 'short', year: 'numeric' }).format(ts),
  dateTime: (ts) => f({ day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ts),
  weekday: (ts) => f({ weekday: 'short' }).format(ts),
  dom: (ts) => f({ day: 'numeric' }).format(ts),
  month: (ts) => f({ month: 'long', year: 'numeric' }).format(ts),
};
export function todayStr() {
  const p = Object.fromEntries(f({ year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(Date.now()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
export const dateNoon = (dateStr) => Date.parse(dateStr + 'T12:00:00Z');
export function relDay(dateStr) {
  const t = todayStr();
  if (dateStr === t) return 'Today';
  if (dateStr === addDays(t, 1)) return 'Tomorrow';
  return fmt.dayShort(dateNoon(dateStr));
}
export function initials(u) { return ((u?.first_name || '?')[0] + (u?.last_name || '')[0] || '').toUpperCase(); }

// ---------- icons (1.5px line, minimal) ----------
const P = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/>',
  bookings: '<path d="M6 3.5h12v17l-6-3.5-6 3.5z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>',
  qr: '<rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/><path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5"/><circle cx="17" cy="9" r="2.5"/><path d="M17 14c2.5 0 4 1.5 4.5 4"/>',
  solo: '<circle cx="12" cy="7.5" r="3.5"/><path d="M5 21c1-4 3.8-6 7-6s6 2 7 6"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  tag: '<path d="M3.5 12.5V4.5h8l9 9-8 8z"/><circle cx="8" cy="9" r="1.3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.3-6.4 3.8-9z"/>',
  wallet: '<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3"/><rect x="4" y="7.5" width="16" height="11.5" rx="2"/><path d="M20 11h-4a2 2 0 0 0 0 4h4"/><circle cx="16.5" cy="13" r=".6"/>',
  card: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h3"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  logout: '<path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/>',
  building: '<rect x="4" y="3.5" width="11" height="17"/><path d="M15 9.5h5v11h-5M7.5 7.5h4M7.5 11h4M7.5 14.5h4M9 20.5v-3"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  share: '<path d="M12 15V3.5M7.5 8 12 3.5 16.5 8"/><path d="M6 11H4.5v9.5h15V11H18"/>',
  plusSquare: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M12 8v8M8 12h8"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8v.4"/>',
  shield: '<path d="M12 3 4.5 6v6c0 4.5 3.2 7.8 7.5 9 4.3-1.2 7.5-4.5 7.5-9V6z"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h0a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v0a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6 8.5 7 8.5-7"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  camera: '<path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  door: '<path d="M6 21V3.5h12V21M3.5 21h17"/><circle cx="14.5" cy="12" r=".8"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  dumbbell: '<path d="M6.5 7v10M17.5 7v10M3.5 9.5v5M20.5 9.5v5M6.5 12h11"/>',
};
export const icon = (name, size = 20, sw = 1.5) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;

// ---------- toasts ----------
let toastHost;
export function toast(msg, kind = '') {
  if (!toastHost) { toastHost = document.createElement('div'); toastHost.className = 'toasts'; toastHost.setAttribute('role', 'status'); document.body.append(toastHost); }
  const t = document.createElement('div');
  t.className = `toast ${kind}`; t.textContent = msg;
  toastHost.append(t);
  setTimeout(() => { t.style.transition = 'opacity .4s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 400); }, kind === 'err' ? 5200 : 3600);
}
export const toastErr = (e) => toast(e.message || String(e), 'err');

// ---------- sheet / modal ----------
export function sheet(html, { onMount, dismissible = true } = {}) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-grip"></div>${html}</div>`;
  const close = () => { ov.style.transition = 'opacity .25s'; ov.style.opacity = '0'; setTimeout(() => ov.remove(), 250); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape' && dismissible) close(); };
  ov.addEventListener('click', (e) => { if (e.target === ov && dismissible) close(); });
  ov.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(ov);
  onMount && onMount(ov.querySelector('.sheet'), close);
  return close;
}
export function confirmSheet({ title, body, confirm = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const close = sheet(`<div class="stack" style="--gap:18px">
      <h3 class="h3">${esc(title)}</h3><div class="muted">${body}</div>
      <div class="row" style="gap:10px"><button class="btn btn-ghost grow" data-close>Keep</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-gold'} grow" data-ok>${esc(confirm)}</button></div></div>`, {
      onMount: (el, c) => el.querySelector('[data-ok]').onclick = () => { done = true; c(); resolve(true); },
    });
    const obs = new MutationObserver(() => { if (!document.body.contains(document.querySelector('.overlay')) && !done) { obs.disconnect(); resolve(false); } });
    obs.observe(document.body, { childList: true });
    void close;
  });
}

// ---------- button loading helper ----------
export async function busy(btn, fn) {
  if (!btn) return fn();
  btn.classList.add('loading'); btn.disabled = true;
  try { return await fn(); } finally { btn.classList.remove('loading'); btn.disabled = false; }
}
export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; }
    else o[el.name] = el.value;
  }
  return o;
}

// ---------- tiny hash router ----------
export function router(routes, onChange) {
  function resolve() {
    const hash = location.hash.slice(1) || '/';
    const [pathPart, query = ''] = hash.split('?');
    const q = Object.fromEntries(new URLSearchParams(query));
    for (const [pattern, handler] of routes) {
      const keys = [];
      const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
      const m = pathPart.match(re);
      if (m) {
        const params = Object.fromEntries(keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        onChange && onChange(pathPart);
        return handler(params, q);
      }
    }
    location.hash = '#/';
  }
  window.addEventListener('hashchange', resolve);
  return resolve;
}
export const go = (path) => { if (location.hash === '#' + path) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = path; };

// ---------- PWA install ----------
export const pwa = {
  deferred: null,
  listeners: new Set(),
  isStandalone: () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true,
  isIOS: () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  isIOSSafari() { const ua = navigator.userAgent; return this.isIOS() && /safari/i.test(ua) && !/crios|fxios|edgios|opios/i.test(ua); },
  /** 'installed' | 'prompt' (native install available) | 'ios' (manual Share → Add to Home Screen) | 'ios-other' | 'unsupported' */
  mode() {
    if (this.isStandalone()) return 'installed';
    if (this.deferred) return 'prompt';
    if (this.isIOS()) return this.isIOSSafari() ? 'ios' : 'ios-other';
    return 'unsupported';
  },
  async prompt() {
    if (!this.deferred) return false;
    this.deferred.prompt();
    const { outcome } = await this.deferred.userChoice;
    this.deferred = null; this.emit();
    return outcome === 'accepted';
  },
  emit() { this.listeners.forEach((l) => l(this.mode())); },
  on(fn) { this.listeners.add(fn); fn(this.mode()); return () => this.listeners.delete(fn); },
};
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pwa.deferred = e; pwa.emit(); });
window.addEventListener('appinstalled', () => { pwa.deferred = null; pwa.emit(); toast('PRIVORA is installed on your device'); });
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

/** Installation sheet: only shows options that really work on the current device. */
export function showInstallSheet() {
  const mode = pwa.mode();
  const step = (n, html) => `<div class="row" style="align-items:flex-start;gap:14px"><div class="monogram" style="width:32px;height:32px;font-size:16px;flex:none">${n}</div><div class="grow" style="padding-top:5px">${html}</div></div>`;
  let body = '';
  if (mode === 'installed') body = `<p class="muted">PRIVORA is already installed and running as an app on this device.</p>`;
  else if (mode === 'prompt') body = `<p class="muted">Install PRIVORA on this device for one-tap access to bookings and your access pass.</p><button class="btn btn-gold btn-block" data-native>${icon('download', 18)} Install PRIVORA</button>`;
  else if (mode === 'ios') body = `<p class="muted">Add PRIVORA to your Home Screen in three steps:</p><div class="stack" style="--gap:14px">
      ${step(1, `Tap the <b class="gold">Share</b> button ${icon('share', 18)} in Safari's toolbar.`)}
      ${step(2, `Scroll and choose <b class="gold">Add to Home Screen</b> ${icon('plusSquare', 18)}.`)}
      ${step(3, `Tap <b class="gold">Add</b>. PRIVORA opens full-screen, like a native app.`)}</div>`;
  else if (mode === 'ios-other') body = `<p class="muted">On iPhone, open <b class="gold">${esc(location.host)}</b> in <b>Safari</b>, then tap Share ${icon('share', 16)} → <b>Add to Home Screen</b>. (Newer iOS versions also offer this in the Share menu of other browsers.)</p>`;
  else body = `<p class="muted">Your current browser does not offer app installation. On Android use Chrome, Edge or Samsung Internet; on iPhone use Safari. You can keep using PRIVORA right here in the browser — it's the same account and bookings.</p>`;
  sheet(`<div class="stack" style="--gap:18px"><div class="row"><img src="/icons/icon-192.png" width="52" height="52" style="border-radius:14px" alt=""><div><div class="wordmark">PRIVORA</div><div class="muted small">Install the app</div></div></div>${body}<button class="btn btn-ghost btn-block" data-close>Close</button></div>`, {
    onMount: (el, close) => { const b = el.querySelector('[data-native]'); if (b) b.onclick = async () => { await pwa.prompt(); close(); }; },
  });
}

// ---------- calendar export ----------
export function downloadICS(b) {
  const d = (ts) => new Date(ts).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PRIVORA//Booking//EN', 'BEGIN:VEVENT', `UID:${b.reference}@privora.be`, `DTSTAMP:${d(Date.now())}`,
    `DTSTART:${d(b.start_at)}`, `DTEND:${d(b.end_at)}`, `SUMMARY:PRIVORA — ${b.type === 'private' ? 'Private' : 'Open'} training`,
    `DESCRIPTION:Reference ${b.reference}. Your access pass is in the PRIVORA app.`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = `privora-${b.reference}.ics`; a.click();
}

// ---------- reveal on scroll ----------
export function revealOnScroll(root = document) {
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .12 });
  root.querySelectorAll('.reveal').forEach((el) => io.observe(el));
}
