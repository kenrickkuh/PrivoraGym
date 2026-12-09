import {
  api, esc, eur, pct, fmt, todayStr, addDays, dateNoon, relDay, initials, icon, toast, toastErr, sheet, confirmSheet,
  busy, formData, router, go, pwa, showInstallSheet, downloadICS, lang, setLang,
} from './core.js';

const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
const topbar = $('#topbar');
const tabbar = $('#tabbar');
const state = { me: null, perms: [], corporate: null, cfg: null };

// ------------------------------------------------------------------ boot
async function loadMe() {
  const r = await api('GET', '/api/auth/me');
  state.me = r.user; state.perms = r.permissions || []; state.corporate = r.corporate || null;
}
const [cfg] = await Promise.all([api('GET', '/api/public/config').catch(() => null), loadMe().catch(() => {})]);
state.cfg = cfg;
if (state.me && state.me.lang !== lang) api('PUT', '/api/me/lang', { lang }).catch(() => {});
/** Language switch: remembered on this device and on the account (used for emails). */
async function switchLang(l) {
  if (state.me) await api('PUT', '/api/me/lang', { lang: l }).catch(() => {});
  setLang(l);
}
const langToggle = () => `<div class="lang-toggle" role="group" aria-label="Language"><button data-lang="en" class="${lang === 'en' ? 'active' : ''}">EN</button><button data-lang="nl" class="${lang === 'nl' ? 'active' : ''}">NL</button></div>`;
document.addEventListener('click', (e) => { const b = e.target.closest('[data-lang]'); if (b && b.dataset.lang !== lang) switchLang(b.dataset.lang); });
setTimeout(() => $('#splash').classList.add('gone'), 250);

// ------------------------------------------------------------------ chrome
const TABS = [['/', 'home', 'Home'], ['/book', 'calendar', 'Book'], ['/bookings', 'bookings', 'My Bookings'], ['/profile', 'user', 'Profile']];
function renderTabs(path) {
  tabbar.innerHTML = TABS.map(([p, ic, label]) => {
    const active = p === '/' ? path === '/'
      : p === '/book' ? path === '/book'
        : p === '/bookings' ? path.startsWith('/booking')
          : path.startsWith('/profile') || path.startsWith('/company') || path.startsWith('/wallet');
    return `<a class="tab ${active ? 'active' : ''}" href="#${p}" aria-current="${active ? 'page' : 'false'}">${icon(ic, 22)}<span>${label}</span></a>`;
  }).join('');
}
function chrome({ title = '', back = null, tabs = true, right = '' } = {}) {
  document.body.classList.toggle('no-tabs', !tabs);
  topbar.innerHTML = `
    <div class="row">${back ? `<a class="icon-btn" href="#${back}" aria-label="Back">${icon('back', 18)}</a>` : `<a href="/" class="brand-logo" aria-label="PRIVORA"><img src="/assets/img/logo-mark.webp" class="mark" style="height:26px" alt=""><img src="/assets/img/logo-word.webp" class="word" style="height:11px" alt="PRIVORA"></a>`}</div>
    ${title ? `<div class="title">${esc(title)}</div>` : ''}
    <div class="row">${right || (state.me ? `<a href="#/profile" class="avatar" style="width:36px;height:36px;font-size:12px">${avatarInner(state.me)}</a>` : `<a href="#/login" class="btn btn-text small">Log in</a>`)}</div>`;
  view.classList.remove('auth-view', 'wide');
  window.scrollTo(0, 0);
}
addEventListener('scroll', () => topbar.classList.toggle('line', scrollY > 6), { passive: true });
const avatarInner = (u) => (u.avatar_url ? `<img src="${esc(u.avatar_url)}" alt="">` : esc(initials(u)));
const loading = () => { view.innerHTML = `<div class="stack" style="margin-top:20px"><div class="skeleton" style="height:42px;width:60%"></div><div class="skeleton" style="height:180px"></div><div class="skeleton" style="height:80px"></div><div class="skeleton" style="height:80px"></div></div>`; };
const testBadge = () => (state.cfg?.payments.provider === 'test' ? '<span class="badge badge-test">Test mode</span>' : '');

function requireLogin(fn) {
  return (...args) => {
    if (!state.me) { go(`/login?next=${encodeURIComponent(location.hash.slice(1))}`); return; }
    return fn(...args);
  };
}
function greeting() {
  const h = Number(fmt.time(Date.now()).slice(0, 2));
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}
const typeBadge = (t) => (t === 'private' ? '<span class="badge badge-gold">Private</span>' : t === 'shared' ? '<span class="badge">Open session</span>' : `<span class="badge">${esc(t)}</span>`);
function statusBadge(b) {
  const s = b.my?.status === 'pending' ? 'pending' : b.phase;
  const map = { upcoming: ['badge-ok', 'Confirmed'], in_progress: ['badge-solid', 'In progress'], completed: ['', 'Completed'], cancelled: ['badge-err', 'Cancelled'], expired: ['', 'Expired'], pending: ['badge-gold', 'Awaiting payment'] };
  if (b.my?.status === 'cancelled' && b.phase !== 'cancelled') return '<span class="badge badge-err">You left</span>';
  const [c, l] = map[s] || ['', s];
  return `<span class="badge ${c}">${l}</span>`;
}
function capacityDots(n, cap) { return `<span class="capacity">${Array.from({ length: cap }, (_, i) => `<i class="${i < n ? 'f' : ''}"></i>`).join('')}</span>`; }

// ------------------------------------------------------------------ dev outbox (only when SMTP isn't configured, dev builds)
function devOutboxNote(email) {
  if (!(state.cfg?.dev && state.cfg?.email_mode === 'log')) return '';
  return `<div class="dev-note" style="margin-top:14px"><b>Development mode:</b> email delivery is not configured, so messages are stored instead of sent. <button class="btn btn-text small" data-outbox="${esc(email || '')}">View emails</button></div>`;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-outbox]'); if (!b) return;
  try {
    const r = b.dataset.outbox ? await api('POST', '/api/auth/dev-outbox', { email: b.dataset.outbox }) : await api('GET', '/api/auth/dev-outbox');
    sheet(`<div class="stack"><div class="row between"><h3 class="h3">Email outbox</h3><span class="badge badge-test">Dev only</span></div><p class="muted small">${esc(r.notice)}</p>
      ${r.emails.length ? r.emails.map((m) => {
        const link = (m.body_text.match(/https?:\/\/\S+/) || [])[0];
        return `<div class="card card-flat" style="padding:16px"><div class="h4">${esc(m.subject)}</div><div class="muted tiny">${fmt.dateTime(m.created_at)}</div><p class="small" style="word-break:break-word">${esc(m.body_text)}</p>${link ? `<a class="btn btn-outline btn-sm" href="${esc(link.replace(/^https?:\/\/[^/]+/, ''))}" data-close>Open link</a>` : ''}</div>`;
      }).join('') : '<p class="muted">No emails yet.</p>'}<button class="btn btn-ghost btn-block" data-close>Close</button></div>`);
  } catch (err) { toastErr(err); }
});

// ------------------------------------------------------------------ AUTH
function authShell(inner) {
  chrome({ tabs: false, right: `<div class="row" style="gap:6px">${langToggle()}<a href="/" class="btn btn-text small">Website</a></div>` });
  view.classList.add('auth-view');
  view.innerHTML = `<div class="auth-bg"></div><div class="auth fade-in">${inner}</div>`;
}
function nextAfterLogin(q) { return q.next && q.next.startsWith('/') && !q.next.startsWith('/login') ? q.next : '/'; }

function loginPage(_, q) {
  if (state.me) return go(nextAfterLogin(q));
  authShell(`
    <img src="/assets/img/logo-mark.webp" class="auth-mark" alt="">
    <div class="eyebrow">Members</div>
    <h1 class="display" style="font-size:52px;margin:14px 0 8px">Welcome back.</h1>
    <p class="muted" style="margin:0 0 28px">Log in to book your private session.</p>
    <form class="stack" style="--gap:14px" id="f" novalidate>
      <label class="field"><span>Email</span><input class="input" name="email" type="email" autocomplete="email" required></label>
      <label class="field"><span>Password</span><input class="input" name="password" type="password" autocomplete="current-password" required></label>
      <div class="form-error" id="err"></div>
      <button class="btn btn-gold btn-block btn-lg">Log in</button>
      <div class="row between small"><a href="#/forgot" class="gold">Forgot password?</a><a href="#/register${q.next ? `?next=${encodeURIComponent(q.next)}` : ''}" class="muted">Create account</a></div>
    </form>`);
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    busy(e.submitter, async () => {
      try { await api('POST', '/api/auth/login', formData(e.target)); await loadMe(); go(nextAfterLogin(q)); }
      catch (err) { $('#err').textContent = err.message; }
    });
  };
}

function registerPage(_, q) {
  if (state.me) return go('/');
  authShell(`
    <div class="eyebrow">Join Privora</div>
    <h1 class="display" style="font-size:48px;margin:14px 0 8px">Your private gym awaits.</h1>
    <p class="muted" style="margin:0 0 26px">Create your account in less than a minute.</p>
    <form class="stack" style="--gap:14px" id="f" novalidate>
      <div class="grid grid-2" style="gap:12px"><label class="field"><span>First name</span><input class="input" name="first_name" autocomplete="given-name" required></label>
      <label class="field"><span>Last name</span><input class="input" name="last_name" autocomplete="family-name" required></label></div>
      <label class="field"><span>Email</span><input class="input" name="email" type="email" autocomplete="email" required></label>
      <label class="field"><span>Telephone</span><input class="input" name="phone" type="tel" autocomplete="tel" placeholder="+32 4xx xx xx xx"></label>
      <label class="field"><span>Password</span><input class="input" name="password" type="password" autocomplete="new-password" minlength="10" required placeholder="At least 10 characters, letters and numbers"></label>
      <label class="check"><input type="checkbox" name="accept_terms" required><span>I accept the terms of use, the house rules and the privacy policy.</span></label>
      <label class="check"><input type="checkbox" name="marketing"><span>Send me occasional news and offers.</span></label>
      <div class="form-error" id="err"></div>
      <button class="btn btn-gold btn-block btn-lg">Create account</button>
      <div class="small center muted">Already a member? <a href="#/login" class="gold">Log in</a></div>
    </form>`);
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    busy(e.submitter, async () => {
      try {
        const data = formData(e.target);
        await api('POST', '/api/auth/register', { ...data, lang });
        await loadMe();
        authShell(`<div class="center"><div class="success-mark">${icon('mail', 34, 1.2)}</div>
          <h1 class="display" style="font-size:44px">Check your inbox.</h1>
          <p class="muted">We sent a confirmation link to <b style="color:#fff">${esc(data.email)}</b>. Confirm your email to start booking.</p>
          <a href="#${esc(nextAfterLogin(q))}" class="btn btn-gold btn-block" style="margin-top:18px">Continue to Privora</a>
          ${devOutboxNote('')}</div>`);
      } catch (err) { $('#err').textContent = err.message; }
    });
  };
}

function forgotPage() {
  authShell(`
    <div class="eyebrow">Password</div><h1 class="display" style="font-size:46px;margin:14px 0 8px">Reset your password.</h1>
    <p class="muted" style="margin:0 0 24px">Enter your email and we'll send you a secure link.</p>
    <form class="stack" style="--gap:14px" id="f"><label class="field"><span>Email</span><input class="input" name="email" type="email" required autocomplete="email"></label>
    <button class="btn btn-gold btn-block btn-lg">Send reset link</button><a href="#/login" class="small muted center">Back to log in</a></form><div id="done"></div>`);
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    const email = e.target.email.value;
    busy(e.submitter, async () => {
      try { await api('POST', '/api/auth/forgot', { email }); $('#done').innerHTML = `<div class="notice notice-gold" style="margin-top:18px">${icon('mail', 18)}<div>If an account exists for this email, a reset link is on its way. It is valid for one hour.</div></div>${devOutboxNote(email)}`; }
      catch (err) { toastErr(err); }
    });
  };
}
function resetPage({ token }) {
  authShell(`<div class="eyebrow">Password</div><h1 class="display" style="font-size:46px;margin:14px 0 24px">Choose a new password.</h1>
    <form class="stack" style="--gap:14px" id="f"><label class="field"><span>New password</span><input class="input" name="password" type="password" autocomplete="new-password" required minlength="10"></label>
    <div class="form-error" id="err"></div><button class="btn btn-gold btn-block btn-lg">Save password</button></form>`);
  $('#f').onsubmit = (e) => {
    e.preventDefault();
    busy(e.submitter, async () => {
      try { await api('POST', '/api/auth/reset', { token, password: e.target.password.value }); state.me = null; toast('Password updated. Please log in.'); go('/login'); }
      catch (err) { $('#err').textContent = err.message; }
    });
  };
}
async function verifyPage({ token }) {
  authShell(`<div class="center"><div class="skeleton" style="height:90px;width:90px;border-radius:50%;margin:30px auto"></div></div>`);
  try {
    await api('POST', '/api/auth/verify', { token });
    await loadMe().catch(() => {});
    authShell(`<div class="center"><div class="success-mark">${icon('check', 40, 1.2)}</div><h1 class="display" style="font-size:46px">Email confirmed.</h1>
      <p class="muted">Your account is ready. Reserve your first session.</p><a href="#/book" class="btn btn-gold btn-block btn-lg" style="margin-top:20px">Book a session</a></div>`);
  } catch (err) {
    authShell(`<div class="center"><h1 class="display" style="font-size:40px">Link expired.</h1><p class="muted">${esc(err.message)}</p>
      ${state.me ? '<button class="btn btn-gold" id="resend">Send a new link</button>' : '<a href="#/login" class="btn btn-gold">Log in to request a new link</a>'}</div>`);
    $('#resend') && ($('#resend').onclick = (e) => busy(e.target, async () => { await api('POST', '/api/auth/resend-verification'); toast('A new confirmation link was sent.'); }));
  }
}
async function invitePage({ token }) {
  let inv;
  try { inv = await api('GET', `/api/auth/invite/${token}`); } catch (err) { authShell(`<h1 class="display" style="font-size:40px">Invitation unavailable</h1><p class="muted">${esc(err.message)}</p>`); return; }
  authShell(`<div class="eyebrow">Corporate membership</div><h1 class="display" style="font-size:46px;margin:14px 0 10px">${esc(inv.company)} invited you.</h1>
    <p class="muted">Join their <b class="gold">${esc(inv.package)}</b> package. Your company's training sessions are fixed time slots agreed with Privora. Invitation for <b style="color:#fff">${esc(inv.email)}</b>.</p>
    ${state.me ? `<button class="btn btn-gold btn-block btn-lg" id="acc" style="margin-top:20px">Accept invitation</button>` :
    `<div class="stack" style="margin-top:20px;--gap:10px"><a class="btn btn-gold btn-block btn-lg" href="#/register?next=${encodeURIComponent(`/invite/${token}`)}">Create account</a><a class="btn btn-ghost btn-block" href="#/login?next=${encodeURIComponent(`/invite/${token}`)}">I already have an account</a></div>`}`);
  $('#acc') && ($('#acc').onclick = (e) => busy(e.target, async () => {
    try { await api('POST', '/api/auth/accept-invite', { token }); await loadMe(); toast(`Welcome to ${inv.company}'s Privora package`); go('/company'); } catch (err) { toastErr(err); }
  }));
}

// ------------------------------------------------------------------ HOME / DASHBOARD
const homePage = requireLogin(async () => {
  chrome();
  loading();
  const d = await api('GET', '/api/me/dashboard');
  const u = d.user;
  const next = d.next;
  view.innerHTML = `
    <section class="greet fade-in"><div class="eyebrow">${esc(fmt.day(Date.now()))}</div>
      <h1 class="display" style="margin-top:10px">${greeting()},<br><span class="italic gold">${esc(u.first_name)}.</span></h1></section>
    ${!u.email_verified ? `<div class="notice notice-gold fade-in" style="margin-top:16px">${icon('mail', 18)}<div class="grow">Please confirm your email address to start booking.
      <div class="row" style="margin-top:8px;gap:16px"><button class="btn btn-text small" id="resend">Resend link</button>${devOutboxNote('') ? '<button class="btn btn-text small" data-outbox="">View emails (dev)</button>' : ''}</div></div></div>` : ''}

    <div class="section-title"><h2>Next session</h2>${next ? '<a href="#/bookings" class="small gold">All bookings</a>' : ''}</div>
    ${next ? `<a class="card card-gold next-card card-link fade-in" href="#/booking/${next.id}">
        <div class="row between">${typeBadge(next.type)}${statusBadge(next)}</div>
        <div class="big-time" style="margin-top:22px">${next.time}</div>
        <div class="muted" style="margin-top:6px">${esc(relDay(next.date))} · ${fmt.day(next.start_at)} · until ${next.end_time}</div>
        ${next.type === 'shared' ? `<div class="small" style="margin-top:12px">${next.participants_count} of ${next.capacity} participants ${capacityDots(next.participants_count, next.capacity)}</div>` : ''}
        <div class="row" style="margin-top:22px;gap:10px"><span class="btn btn-outline btn-sm">${icon('qr', 16)} ${next.my?.access?.revealed ? 'Access pass' : 'View booking'}</span>${next.my?.status === 'pending' ? '<span class="btn btn-gold btn-sm">Complete payment</span>' : ''}</div>
      </a>` : `<div class="card fade-in center" style="padding:34px 22px"><div class="muted">No upcoming sessions.</div><div class="display" style="font-size:30px;margin-top:6px">The gym is waiting.</div></div>`}
    <a href="#/book" class="btn btn-gold btn-lg btn-block cta-book">${icon('calendar', 18)} Book a session</a>
    <a class="card card-link wallet-card fade-in" href="#/wallet"><div class="row" style="gap:16px"><span class="ico">${icon('wallet', 22)}</span>
      <div class="grow"><div class="tiny muted eyebrow" style="color:var(--muted)">Wallet</div><div class="display" style="font-size:34px;line-height:1.1">${eur(d.wallet.balance_cents)}</div></div>
      <span class="btn btn-outline btn-sm">Top up</span></div></a>

    ${d.quick_slots.length ? `<div class="section-title"><h2>Available soon</h2><a href="#/book" class="small gold">Calendar</a></div>
      <div class="hscroll">${d.quick_slots.map((s) => `<button class="quick-slot" data-quick="${s.date}|${s.start_at}">
        <div class="tiny muted">${esc(relDay(s.date))}</div><div class="t">${s.time}</div>
        <div class="small ${s.status === 'joinable' ? 'gold' : ''}">${s.status === 'joinable' ? `Join · ${eur(s.join_price_cents)}` : eur(s.price_cents)}</div></button>`).join('')}</div>` : ''}

    ${d.open_sessions.length ? `<div class="section-title"><h2>Open sessions</h2><a href="#/book?mode=open" class="small gold">View all</a></div>
      <div class="stack" style="--gap:10px">${d.open_sessions.map(openSessionCard).join('')}</div>` : ''}

    ${d.corporate ? `<div class="section-title"><h2>Company sessions</h2><a href="#/company" class="small gold">Details</a></div>
      <a class="card card-link row" href="#/company" style="gap:18px;display:flex;align-items:center">${icon('building', 26)}<div class="grow"><div class="h4">${esc(d.corporate.company)} · ${esc(d.corporate.package)}</div>
      <div class="muted small">${d.corporate.next_session ? `<span>Next fixed session</span> · ${fmt.dayShort(d.corporate.next_session.start_at)} · ${fmt.time(d.corporate.next_session.start_at)}` : 'No fixed sessions planned yet'}</div></div>${icon('chevron', 18)}</a>` : ''}

    ${d.discounts.length ? `<div class="section-title"><h2>Your codes</h2><a href="#/profile/codes" class="small gold">All codes</a></div>
      <div class="stack" style="--gap:10px">${d.discounts.slice(0, 3).map(codeChip).join('')}</div>` : ''}

    ${d.recent.length ? `<div class="section-title"><h2>Recent</h2></div><div class="card" style="padding:0 18px"><div class="list">${d.recent.map((b) => `
      <a class="list-row" href="#/booking/${b.id}"><div class="grow"><div>${fmt.dayShort(b.start_at)} · ${b.time}</div><div class="muted small">${b.type === 'private' ? 'Private' : 'Open session'} · ${b.reference}</div></div>${statusBadge(b)}</a>`).join('')}</div></div>` : ''}

    <div class="section-title"><h2>Account</h2><a href="#/profile/edit" class="small gold">Edit</a></div>
    <div class="card"><div class="kv"><span>Name</span><span>${esc(u.first_name)} ${esc(u.last_name)}</span></div><div class="kv"><span>Email</span><span>${esc(u.email)}</span></div>
      <div class="kv"><span>Telephone</span><span>${esc(u.phone || '—')}</span></div><div class="kv"><span>Sessions trained</span><span>${d.stats.sessions}</span></div></div>
    <div id="installCard"></div>`;
  $('#resend') && ($('#resend').onclick = (e) => busy(e.target, async () => { await api('POST', '/api/auth/resend-verification'); toast('Confirmation link sent'); }));
  view.querySelectorAll('[data-quick]').forEach((b) => b.onclick = () => { const [date, start] = b.dataset.quick.split('|'); go(`/book?date=${date}&slot=${start}`); });
  bindCopy(view);
  bindJoinButtons(view);
  pwa.on((mode) => {
    const host = $('#installCard'); if (!host) return;
    host.innerHTML = (mode === 'prompt' || mode === 'ios') && !localStorage.getItem('privora_install_dismissed') ? `
      <div class="card row" style="margin-top:30px;gap:16px"><img src="/icons/icon-192.png" width="48" height="48" style="border-radius:12px" alt="">
      <div class="grow"><div class="h4">Install Privora</div><div class="muted small">One tap to your access pass.</div></div>
      <button class="btn btn-gold btn-sm" id="inst">Install</button><button class="icon-btn" id="instX" aria-label="Dismiss" style="width:34px;height:34px">${icon('close', 14)}</button></div>` : '';
    $('#inst') && ($('#inst').onclick = () => (mode === 'prompt' ? pwa.prompt() : showInstallSheet()));
    $('#instX') && ($('#instX').onclick = () => { localStorage.setItem('privora_install_dismissed', '1'); host.innerHTML = ''; });
  });
});
const hrs = (m) => `${(m / 60).toLocaleString('en', { maximumFractionDigits: 1 })} h`;
function codeChip(c) {
  return `<div class="code-chip"><div><div class="code">${esc(c.code)}</div><div class="muted tiny" style="margin-top:4px">${esc(c.label)} · ${c.visibility === 'personal' ? 'Personal' : c.visibility === 'corporate' ? 'Company' : 'Public'}${c.valid_until ? ` · until ${fmt.date(c.valid_until)}` : ''}</div></div>
    <button class="btn btn-outline btn-sm" data-copy="${esc(c.code)}">Copy</button></div>`;
}
function bindCopy(root) {
  root.querySelectorAll('[data-copy]').forEach((b) => b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); } catch { toast(b.dataset.copy); }
  });
}
function openSessionCard(s) {
  return `<div class="card row" style="gap:16px;padding:18px"><div class="b-date" style="border:0;padding:0;width:auto;text-align:left"><div class="display" style="font-size:30px">${s.time}</div><div class="muted tiny">${esc(relDay(s.date))}</div></div>
    <div class="grow"><div class="small">${s.participants}/${s.capacity} joined ${capacityDots(s.participants, s.capacity)}</div><div class="muted tiny">${s.spaces_left} space${s.spaces_left > 1 ? 's' : ''} left</div></div>
    ${s.mine ? '<span class="badge badge-gold">Joined</span>' : `<button class="btn btn-gold btn-sm" data-join="${s.reservation_id}">Join · ${eur(s.join_price_cents)}</button>`}</div>`;
}
function bindJoinButtons(root) {
  root.querySelectorAll('[data-join]').forEach((b) => b.onclick = () => openJoinSheet(Number(b.dataset.join)));
}

// ------------------------------------------------------------------ BOOK
const bookState = { date: null, mode: 'week', range: null };
const BOOK_MODES = [['week', 'Week'], ['calendar', 'Day'], ['open', 'Open sessions']];
const bookPage = requireLogin(async (_, q) => {
  chrome({ title: 'Book a session' });
  bookState.mode = BOOK_MODES.some(([k]) => k === q.mode) ? q.mode : (q.date || q.slot ? 'calendar' : 'week');
  bookState.date = q.date || bookState.date || todayStr();
  const days = Math.min(state.cfg?.horizon_days || 30, 45);
  view.innerHTML = `
    <div class="row" style="gap:8px;margin:12px 0 18px">${BOOK_MODES.map(([k, l]) => `<button class="chip ${bookState.mode === k ? 'active' : ''}" data-mode="${k}" style="white-space:nowrap">${l}</button>`).join('')}<span class="grow"></span><span class="hide-sm">${testBadge()}</span></div>
    <div id="bookBody"></div>`;
  view.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => go(`/book?mode=${b.dataset.mode}`));
  if (!state.me.email_verified) {
    $('#bookBody').innerHTML = `<div class="notice notice-gold">${icon('mail', 18)}<div>Please confirm your email address before booking. <button class="btn btn-text small" id="rs">Resend link</button></div></div>${devOutboxNote('')}`;
    $('#rs').onclick = (e) => busy(e.target, async () => { await api('POST', '/api/auth/resend-verification'); toast('Link sent'); });
    return;
  }
  if (q.join) { history.replaceState(null, '', '#/book?mode=open'); bookState.mode = 'open'; await renderOpenList(); return openJoinSheet(Number(q.join)); }
  if (bookState.mode === 'open') return renderOpenList();
  if (bookState.mode === 'week') return renderWeek(q.week || bookState.week || todayStr());
  const range = await api('GET', `/api/availability/range?from=${todayStr()}&days=${days}`);
  bookState.range = range.days;
  const body = $('#bookBody');
  body.innerHTML = `<div class="month-label" id="monthLabel"></div><div class="date-strip" id="strip">${range.days.map((d) => `
      <button class="date-pill ${d.closed ? 'closed' : ''}" data-date="${d.date}" aria-label="${fmt.day(dateNoon(d.date))}">
        <div class="wd">${fmt.weekday(dateNoon(d.date))}</div><div class="dn">${fmt.dom(dateNoon(d.date))}</div>
        <div class="av">${d.available ? '<i></i>' : ''}${d.joinable ? '<i class="o"></i>' : ''}</div></button>`).join('')}</div>
    <div class="row small muted" style="gap:16px;margin-top:4px"><span class="row" style="gap:6px"><i class="dot gold"></i>Available</span><span class="row" style="gap:6px"><i class="dot" style="background:transparent;border:1px solid var(--gold)"></i>Open session</span></div>
    <div id="slots"></div>`;
  $('#strip').onclick = (e) => { const p = e.target.closest('[data-date]'); if (p) selectDate(p.dataset.date); };
  await selectDate(bookState.date, true);
  if (q.slot) {
    const s = bookState.slots?.find((x) => String(x.start_at) === q.slot);
    if (s) onSlot(s, Number(q.dur) || null);
    history.replaceState(null, '', `#/book?date=${bookState.date}`);
  }
});

async function selectDate(date, scroll) {
  bookState.date = date;
  document.querySelectorAll('.date-pill').forEach((p) => p.classList.toggle('active', p.dataset.date === date));
  const pill = document.querySelector(`.date-pill[data-date="${date}"]`);
  if (pill && scroll) pill.scrollIntoView({ inline: 'center', block: 'nearest' });
  $('#monthLabel').textContent = fmt.month(dateNoon(date));
  const host = $('#slots');
  host.innerHTML = '<div class="stack" style="margin-top:24px"><div class="skeleton" style="height:62px"></div><div class="skeleton" style="height:62px"></div><div class="skeleton" style="height:62px"></div></div>';
  const a = await api('GET', `/api/availability?date=${date}`);
  const hs = a.halves || a.slots; bookState.slots = hs;
  if (a.closed) { host.innerHTML = `<div class="empty"><div class="ico">${icon('clock', 22)}</div>The club is closed on this day.</div>`; return; }
  // one row per free half hour (where at least 1 hour fits) and one per booking, at its start
  const visible = hs.filter((s, i) => (s.status === 'available') || (s.res_start_at != null && s.status !== 'past' && (i === 0 || hs[i - 1].res_start_at !== s.res_start_at) && ['joinable', 'mine', 'full', 'booked'].includes(s.status)));
  if (!visible.length) { host.innerHTML = `<div class="empty"><div class="ico">${icon('clock', 22)}</div>No more sessions today. <button class="btn btn-text" id="nextDay">See tomorrow</button></div>`; $('#nextDay').onclick = () => selectDate(addDays(date, 1), true); return; }
  const groups = [['Night', (h) => h < 6], ['Morning', (h) => h >= 6 && h < 12], ['Afternoon', (h) => h >= 12 && h < 17], ['Evening', (h) => h >= 17]];
  host.innerHTML = `<p class="muted tiny" style="margin:14px 0 0">Minimum 1 hour, then per extra half hour.</p>` + groups.map(([label, fn]) => {
    const list = visible.filter((s) => fn(Number(s.time.slice(0, 2))));
    if (!list.length) return '';
    return `<div class="slot-group-label">${label}</div><div class="slots">${list.map(slotRow).join('')}</div>`;
  }).join('');
  host.querySelectorAll('[data-start]').forEach((el) => el.onclick = () => onSlot(hs.find((s) => String(s.start_at) === el.dataset.start)));
}
function slotRow(s) {
  const end = fmt.time(s.res_end_at || s.end_at);
  const off = ['booked', 'full', 'unavailable', 'past'].includes(s.status);
  let meta = ''; let price = ''; let until = `until ${end}`;
  switch (s.status) {
    case 'available': meta = `<span>Private or open</span> · <span>${durLabel(60)}</span> – <span>${durLabel(s.max_minutes || 60)}</span>`; price = `from ${eur(s.price_cents)}`; until = `up to ${fmt.time(s.start_at + (s.max_minutes || 60) * 60000)}`; break;
    case 'joinable': meta = `Open session · ${s.participants}/${s.capacity}${capacityDots(s.participants, s.capacity)}`; price = `Join ${eur(s.join_price_cents)}`; break;
    case 'mine': meta = '<span class="gold">Your booking</span>'; price = icon('chevron', 18); break;
    case 'full': meta = 'Open session · full'; price = '—'; break;
    case 'booked': meta = s.type === 'blocked' ? 'Unavailable' : 'Reserved'; price = '—'; break;
    default: meta = 'Not bookable'; price = '—';
  }
  return `<button class="slot ${s.status} ${off ? 'off' : ''}" ${off ? 'disabled' : ''} data-start="${s.start_at}">
    <div><div class="time">${s.time}</div><div class="end">${until}</div></div><div class="meta">${meta}</div><div class="price">${price}</div></button>`;
}
function onSlot(s, dur) {
  if (!s) return;
  if (s.status === 'available') openCreateSheet(s, dur);
  else if (s.status === 'joinable') openJoinSheet(s.reservation_id);
  else if (s.status === 'mine') go(`/booking/${s.reservation_id}`);
}
// ---- week calendar: every hour of the week, private or open, with the open sessions beside it
const mondayOf = (d) => { const wd = (new Date(dateNoon(d)).getUTCDay() + 6) % 7; return addDays(d, -wd); };
const WEEK_STATE = { available: 'free', short: 'short', joinable: 'open', mine: 'mine', full: 'full', booked: 'taken', unavailable: 'taken', past: 'past' };
const hm2 = (ts) => fmt.time(ts);
const durLabel = (m) => `${String(m / 60).replace('.', ',')} h`;
async function renderWeek(date) {
  view.classList.add('wide');
  const ws = mondayOf(date); bookState.week = ws;
  const body = $('#bookBody');
  body.innerHTML = '<div class="skeleton" style="height:420px"></div>';
  const [w, open] = await Promise.all([api('GET', `/api/availability/week?date=${ws}`), api('GET', '/api/open-sessions')]);
  const today = todayStr(); const lastDay = addDays(today, (state.cfg?.horizon_days || 30) - 1);
  // one row per half hour; a booking is one block over all its half hours
  const times = [...new Set(w.days.flatMap((d) => (d.halves || []).map((s) => s.time)))].sort();
  const rowOf = Object.fromEntries(times.map((t, i) => [t, i + 2]));
  const cells = [];
  w.days.forEach((d, di) => {
    const col = di + 2; const hs = d.halves || [];
    for (let i = 0; i < hs.length; i++) {
      const s = hs[i]; const k = WEEK_STATE[s.status] || 'taken';
      const row = rowOf[s.time];
      if (s.res_start_at != null && ['open', 'mine', 'full', 'taken'].includes(k)) {
        if (i > 0 && hs[i - 1].res_start_at === s.res_start_at) continue; // part of the block above
        let n = 1; while (hs[i + n] && hs[i + n].res_start_at === s.res_start_at) n++;
        const span = `${hm2(s.res_start_at)}–${hm2(s.res_end_at)}`;
        const label = k === 'open' ? `<span>Open ${s.participants}/${s.capacity}</span><span class="wk-p">${span} · ${eur(s.join_price_cents, { round: true })}</span>`
          : k === 'mine' ? `<span>You</span><span class="wk-p">${span}</span>` : k === 'full' ? `<span>Full</span><span class="wk-p">${span}</span>` : '';
        const can = k === 'open' || k === 'mine';
        cells.push(`<button class="wk-c wk-${k} wk-block" style="grid-column:${col};grid-row:${row} / span ${n}" ${can ? `data-start="${s.start_at}" data-date="${d.date}"` : 'disabled'} title="${esc(fmt.day(dateNoon(d.date)))} · ${span}">${label}</button>`);
        continue;
      }
      const can = k === 'free';
      cells.push(`<button class="wk-c wk-${k} ${s.time.endsWith(':00') ? 'wk-hr' : ''}" style="grid-column:${col};grid-row:${row}" ${can ? `data-start="${s.start_at}" data-date="${d.date}"` : 'disabled'} title="${esc(fmt.day(dateNoon(d.date)))} · ${s.time}${can ? ` · up to ${durLabel(s.max_minutes)}` : k === 'short' ? ' · too short for 1 h' : ''}">${can ? `<span class="wk-hv">${s.time}</span>` : ''}</button>`);
    }
    for (const t of times) if (!hs.some((s) => s.time === t)) cells.push(`<div class="wk-c wk-closed" style="grid-column:${col};grid-row:${rowOf[t]}"></div>`);
  });
  const openByDay = {}; for (const o of open.sessions) (openByDay[o.date] ||= []).push(o);
  const weekOpen = open.sessions.filter((o) => o.date >= ws && o.date <= addDays(ws, 6));
  const lab = `${fmt.dom(dateNoon(ws))} – ${fmt.dom(dateNoon(addDays(ws, 6)))} ${fmt.month(dateNoon(addDays(ws, 6)))}`;
  const hp = w.days[0]?.hour_price_cents ?? state.cfg?.hourly_price_cents ?? 4000;
  body.innerHTML = `<div class="wk-layout">
    <div class="wk-main">
      <div class="wk-nav"><button class="icon-btn" id="wPrev" ${ws <= mondayOf(today) ? 'disabled' : ''} aria-label="Previous week">${icon('back', 16)}</button><div class="wk-title">${esc(lab)}</div><button class="icon-btn" id="wNext" ${addDays(ws, 7) > lastDay ? 'disabled' : ''} aria-label="Next week">${icon('chevron', 16)}</button></div>
      <div class="wk-legend"><span><i class="wk-c wk-free"></i>Private · free</span><span><i class="wk-c wk-open"></i>Open session · join</span><span><i class="wk-c wk-mine"></i>Your booking</span><span><i class="wk-c wk-taken"></i>Taken</span></div>
      <p class="muted tiny wk-rule"><span>Tap where you want to start: you select 1 hour, the minimum. Tap a later half hour to make it longer.</span> <b class="gold">${eur(hp, { round: true })}</b> <span>per hour</span> · <b class="gold">${eur(hp / 2, { round: true })}</b> <span>per extra half hour</span></p>
      <div class="wk-scroll" id="wkScroll"><div class="wk-grid">
        <div class="wk-h wk-corner" style="grid-column:1;grid-row:1"></div>${w.days.map((d, di) => `<div class="wk-h ${d.date === today ? 'today' : ''}" style="grid-column:${di + 2};grid-row:1"><span>${esc(fmt.weekday(dateNoon(d.date)))}</span><b>${fmt.dom(dateNoon(d.date))}</b>${openByDay[d.date] ? `<em title="Open sessions">${openByDay[d.date].length} open</em>` : '<em></em>'}</div>`).join('')}
        ${times.map((t) => `<div class="wk-t ${t.endsWith(':00') ? 'hr' : 'half'}" data-t="${t}" style="grid-column:1;grid-row:${rowOf[t]}">${t}</div>`).join('')}
        ${cells.join('')}
      </div></div>
      <div class="wk-selbar hidden" id="wkSel"><div class="grow"><div id="wkSelWhen"></div><div class="tiny muted">Tap a later half hour to make it longer · minimum 1 hour</div></div>
        <button class="icon-btn" id="wkLess" aria-label="Half an hour shorter">−</button><button class="icon-btn" id="wkMore" aria-label="Half an hour longer">+</button>
        <b class="wk-selprice" id="wkSelPrice"></b><button class="btn btn-gold btn-sm" id="wkBook">Book</button><button class="btn btn-text btn-sm" id="wkClear">Clear</button></div>
    </div>
    <aside class="wk-side">
      <div class="wk-side-head"><span class="eyebrow">Open sessions</span><a class="small gold" href="#/book?mode=open">All</a></div>
      <p class="muted tiny" style="margin:0 0 12px">Join an open session and split the cost: the more people, the lower your price.</p>
      ${weekOpen.length ? `<div class="stack" style="--gap:8px">${weekOpen.map((o) => `<button class="wk-open-card" data-join="${o.reservation_id}" ${o.mine ? 'disabled' : ''}>
          <div><div class="small" style="text-transform:capitalize">${esc(fmt.dayShort(dateNoon(o.date)))}</div><div class="display" style="font-size:22px">${o.time}</div><div class="tiny muted">until ${o.end_time || ''}</div></div>
          <div class="grow"><div class="tiny muted">${o.participants}/${o.capacity} joined ${capacityDots(o.participants, o.capacity)}</div><div class="tiny muted">${o.spaces_left} space${o.spaces_left > 1 ? 's' : ''} left</div></div>
          ${o.mine ? `<span class="wk-join"><span>Joined</span><br><b>${icon('check', 14)}</b></span>` : `<span class="wk-join">Join<br><b>${eur(o.join_price_cents)}</b></span>`}</button>`).join('')}</div>`
        : `<div class="empty" style="padding:18px 0">${icon('users', 20)}<div class="small" style="margin-top:8px">No open sessions this week yet.</div><div class="tiny muted">Pick a free hour and choose “open” to start one.</div></div>`}
    </aside></div>`;
  $('#wPrev').onclick = () => go(`/book?mode=week&week=${addDays(ws, -7)}`);
  $('#wNext').onclick = () => go(`/book?mode=week&week=${addDays(ws, 7)}`);
  // Selecting time: a tap on a free half hour selects 1 hour (the minimum) from there; tapping a later half hour on the
  // same day stretches it to that half hour (per half hour, up to what is free); the bar below books the selection.
  const HALF = 30 * 60000;
  const sel = { date: null, start: null, minutes: 0 };
  const cellOf = (d, t) => d.halves.find((s) => s.start_at === t);
  const maxFrom = (d, t) => cellOf(d, t)?.max_minutes || 0;
  const paint = () => {
    body.querySelectorAll('.wk-c.wk-sel').forEach((x) => x.classList.remove('wk-sel', 'wk-sel-first', 'wk-sel-last'));
    const bar = $('#wkSel');
    if (!sel.start) { bar.classList.add('hidden'); return; }
    const end = sel.start + sel.minutes * 60000;
    for (let t = sel.start; t < end; t += HALF) {
      const c = body.querySelector(`.wk-c[data-date="${sel.date}"][data-start="${t}"]`);
      if (c) c.classList.add('wk-sel', ...(t === sel.start ? ['wk-sel-first'] : []), ...(t + HALF === end ? ['wk-sel-last'] : []));
    }
    const d = w.days.find((x) => x.date === sel.date); const max = maxFrom(d, sel.start);
    const hp = d.hour_price_cents ?? state.cfg?.hourly_price_cents ?? 4000;
    $('#wkSelWhen').innerHTML = `<b>${esc(fmt.dayShort(dateNoon(sel.date)))}</b> · ${fmt.time(sel.start)} – ${fmt.time(end)} · <span>${durLabel(sel.minutes)}</span>`;
    $('#wkSelPrice').textContent = eur(Math.round(hp * sel.minutes / 60));
    $('#wkLess').disabled = sel.minutes <= (state.cfg?.duration_minutes || 60);
    $('#wkMore').disabled = sel.minutes + 30 > max;
    bar.classList.remove('hidden');
  };
  body.querySelectorAll('.wk-c[data-start]').forEach((el) => el.onclick = () => {
    const d = w.days.find((x) => x.date === el.dataset.date); bookState.date = d.date; bookState.slots = d.halves;
    const t = Number(el.dataset.start); const s = cellOf(d, t);
    if (!s || s.status !== 'available') { onSlot(s); return; } // open session or own booking
    const minM = state.cfg?.duration_minutes || 60;
    if (sel.start && sel.date === d.date && t === sel.start) { sel.start = null; paint(); return; } // tap the start again: clear
    if (sel.start && sel.date === d.date && t > sel.start && (t + HALF - sel.start) / 60000 <= maxFrom(d, sel.start)) {
      sel.minutes = Math.max(minM, (t + HALF - sel.start) / 60000); // stretch to this half hour (never under 1 h)
    } else { sel.date = d.date; sel.start = t; sel.minutes = minM; }
    paint();
  });
  $('#wkLess').onclick = () => { sel.minutes -= 30; paint(); };
  $('#wkMore').onclick = () => { sel.minutes += 30; paint(); };
  $('#wkClear').onclick = () => { sel.start = null; paint(); };
  $('#wkBook').onclick = () => { const d = w.days.find((x) => x.date === sel.date); openCreateSheet(cellOf(d, sel.start), sel.minutes); };
  // hover: show the minimum hour that a tap would select
  body.querySelectorAll('.wk-c.wk-free').forEach((el) => {
    const nx = () => body.querySelector(`.wk-c[data-date="${el.dataset.date}"][data-start="${Number(el.dataset.start) + HALF}"]`);
    el.onmouseenter = () => { if (!sel.start) { el.classList.add('wk-hov'); nx()?.classList.add('wk-hov'); } };
    el.onmouseleave = () => { el.classList.remove('wk-hov'); nx()?.classList.remove('wk-hov'); };
  });
  bindJoinButtons(body);
  // scroll to the current hour (this week) or the morning
  const sc = $('#wkScroll'); const now = new Date(); const h = ws === mondayOf(today) ? Math.max(0, now.getHours() - 1) : 7;
  const row = sc.querySelector(`.wk-t[data-t="${String(h).padStart(2, '0')}:00"]`); if (row) sc.scrollTop = row.offsetTop - sc.querySelector('.wk-h').offsetHeight - 4;
}
async function renderOpenList() {
  const body = $('#bookBody');
  body.innerHTML = '<div class="skeleton" style="height:80px"></div>';
  const r = await api('GET', '/api/open-sessions');
  body.innerHTML = `<p class="muted" style="margin-top:0">Join someone's open session and split the cost. The fewer spaces left, the lower your price.</p>
    ${r.sessions.length ? `<div class="stack" style="--gap:10px">${r.sessions.map((s) => openSessionCard(s).replace(esc(relDay(s.date)), `${esc(relDay(s.date))}`)).join('')}</div>`
    : `<div class="empty"><div class="ico">${icon('users', 22)}</div>No open sessions right now.<br><a href="#/book" class="btn btn-outline btn-sm" style="margin-top:14px">Open one yourself</a></div>`}`;
  bindJoinButtons(body);
}

// ---- booking sheets
function priceRows(q) {
  return `
    <div class="kv"><span>${q.mode === 'join' ? `Your share (split ${q.participants_after} ways)` : q.type === 'shared' ? 'Session price (paid now)' : 'Private session'}</span><span class="num">${eur(q.share_cents)}</span></div>
    ${q.discount_cents ? `<div class="kv"><span>Discount ${esc(q.discount.code)} (${esc(q.discount.label)})</span><span class="num gold">−${eur(q.discount_cents)}</span></div>` : ''}
    ${q.corporate ? `<div class="kv"><span>Paid with company hours</span><span class="num gold">${hrs(q.corporate.minutes_required)}</span></div>` : ''}
    <div class="kv total"><span>Total incl. VAT</span><span class="num">${eur(q.total_cents)}</span></div>
    <div class="kv small"><span>Amount excl. VAT</span><span class="num">${eur(q.net_cents)}</span></div>
    <div class="kv small"><span>VAT ${pct(q.vat_rate_bp)}</span><span class="num">${eur(q.vat_cents)}</span></div>`;
}
function policyLine() {
  const c = state.cfg?.cancellation; if (!c) return '';
  if (!c.partial_refund_percent || c.partial_refund_hours >= c.full_refund_hours) return `Free cancellation up to ${c.full_refund_hours} h before the start · later cancellations are not refunded.`;
  return `Free cancellation up to ${c.full_refund_hours} h before · ${c.partial_refund_percent}% refund up to ${c.partial_refund_hours} h before.`;
}
function paymentNote() {
  return '<div id="walletBox"></div>';
}
/** Shows the wallet balance under the price and sets the confirm button: pay from wallet, or top up first. */
function walletPanel(el, q, balance, label, resume) {
  const box = $('#walletBox', el); const btn = $('#confirm', el);
  delete btn.dataset.topup;
  if (!box || q.corporate || q.total_cents === 0) { if (box) box.innerHTML = ''; return; }
  const short = Math.max(0, q.total_cents - balance);
  box.innerHTML = `<div class="wallet-line ${short ? 'short' : ''}">${icon('wallet', 18)}<div class="grow"><div class="small">Wallet balance</div>
    <div class="muted tiny">${short ? `${eur(short)} short for this booking` : `After booking: ${eur(balance - q.total_cents)}`}</div></div><b class="num">${eur(balance)}</b></div>`;
  if (short) {
    const w = state.cfg?.wallet || {};
    const amount = Math.max(short, w.min_topup_cents || 0);
    btn.disabled = false;
    btn.textContent = `Top up ${eur(amount)} to book`;
    btn.dataset.topup = String(amount);
    btn.dataset.resume = resume;
  } else {
    btn.textContent = `${label} ${eur(q.total_cents)} from wallet`;
  }
}
/** Starts a wallet top-up (Stripe Checkout or the labelled test sandbox) and remembers where to come back to. */
async function startTopup(amountCents, resume) {
  if (resume) sessionStorage.setItem('privora_after_topup', resume); else sessionStorage.removeItem('privora_after_topup');
  const r = await api('POST', '/api/wallet/topup', { amount_cents: amountCents });
  if (r.checkout_url.startsWith('http')) { location.href = r.checkout_url; return; }
  location.hash = r.checkout_url.replace(/^\/app\/#/, '');
}
function afterTopup(balance) {
  const next = sessionStorage.getItem('privora_after_topup');
  sessionStorage.removeItem('privora_after_topup');
  toast(`Wallet topped up · balance ${eur(balance)}`);
  go(next || '/wallet');
}

async function openCreateSheet(slot, dur) {
  // how long can it last from here? (the week and day views send it; elsewhere ask the server)
  if (slot.max_minutes == null) {
    try { const a = await api('GET', `/api/availability?date=${fmtDate(slot.start_at)}`); const h = (a.halves || []).find((x) => x.start_at === slot.start_at); if (h) slot = { ...h }; } catch { /* keep 1 h */ }
  }
  const minM = state.cfg?.duration_minutes || 60; const stepM = state.cfg?.step_minutes || 30;
  const maxM = Math.max(minM, slot.max_minutes || minM);
  const durs = []; for (let m = minM; m <= maxM; m += stepM) durs.push(m);
  const hourPrice = state.cfg?.hourly_price_cents || slot.price_cents;
  const priceOf = (m) => Math.round(hourPrice * m / 60);
  const st = { type: 'private', code: '', quote: null, minutes: durs.includes(dur) ? dur : minM };
  const max = state.cfg?.max_participants || 4;
  sheet(`<div class="stack" style="--gap:18px" id="cs">
    <div><div class="eyebrow">${esc(relDay(fmtDate(slot.start_at)))}</div><h3 class="h3" style="margin-top:8px">${fmt.day(slot.start_at)}</h3><div class="muted" id="when">${slot.time} – ${fmt.time(slot.start_at + st.minutes * 60000)}</div></div>
    <div><div class="eyebrow" style="margin-bottom:8px">How long?</div><div class="dur-pick">${durs.map((m) => `<button type="button" class="chip ${m === st.minutes ? 'active' : ''}" data-dur="${m}"><b>${durLabel(m)}</b><span>${eur(priceOf(m), { round: true })}</span></button>`).join('')}</div>
      ${durs.length === 1 && maxM === minM ? '<div class="muted tiny" style="margin-top:6px">Another booking starts right after this hour.</div>' : ''}</div>
    <div class="stack" style="--gap:10px">
      <button class="type-opt active" data-type="private"><div class="row" style="gap:14px"><span class="ico">${icon('solo', 20)}</span><div class="grow"><div class="h4">Private training</div><div class="muted small">The entire gym, exclusively yours.</div></div><div class="radio"></div></div></button>
      <button class="type-opt" data-type="shared"><div class="row" style="gap:14px"><span class="ico">${icon('users', 20)}</span><div class="grow"><div class="h4">Open training</div><div class="muted small">Others can join; the price is split equally.</div></div><div class="radio"></div></div>
        <div id="splitInfo" class="hidden"><div class="split-table" id="splitTable"></div>
        <p class="muted tiny" style="margin:10px 0 0">You pay the full price now. Each time someone joins, your share drops and the difference goes straight back to your wallet.</p></div></button>
    </div>
    <div id="codeBox"><div class="input-group"><input class="input" id="code" placeholder="Discount code" autocomplete="off" style="text-transform:uppercase"><button class="btn btn-ghost" id="applyCode">Apply</button></div><div class="form-error" id="codeErr" style="margin-top:6px"></div></div>
    <div class="card card-flat" id="price" style="padding:16px 18px"><div class="skeleton" style="height:120px"></div></div>
    <div class="muted tiny">${policyLine()}</div>
    ${paymentNote()}
    <button class="btn btn-gold btn-lg btn-block" id="confirm" disabled>Confirm</button>
  </div>`, {
    onMount: (el, close) => {
      const refresh = async () => {
        $('#codeErr', el).textContent = '';
        try {
          const qr = await api('POST', '/api/bookings/quote', { start_at: slot.start_at, type: st.type, code: st.code, duration_minutes: st.minutes });
          st.quote = qr.quote; st.balance = qr.wallet_balance_cents;
        } catch (err) {
          if (err.code && err.code.startsWith('discount')) { $('#codeErr', el).textContent = err.message; st.code = ''; return refresh(); }
          $('#price', el).innerHTML = `<div class="form-error">${esc(err.message)}</div>`; $('#confirm', el).disabled = true; return;
        }
        const q = st.quote;
        $('#price', el).innerHTML = priceRows(q);
        const btn = $('#confirm', el);
        btn.disabled = false;
        btn.textContent = q.total_cents === 0 ? 'Confirm booking' : `Confirm & pay ${eur(q.total_cents)}`;
        walletPanel(el, q, st.balance, 'Pay', `/book?date=${fmtDate(slot.start_at)}&slot=${slot.start_at}&dur=${st.minutes}`);
      };
      const drawSplit = () => { $('#splitTable', el).innerHTML = Array.from({ length: max }, (_, i) => `<div class="${i === 0 ? 'hl' : ''}">${i + 1} ${i ? 'people' : 'person'}<b>${eur(Math.floor(priceOf(st.minutes) / (i + 1)))}</b></div>`).join(''); };
      drawSplit();
      el.querySelectorAll('[data-dur]').forEach((b) => b.onclick = () => {
        st.minutes = Number(b.dataset.dur);
        el.querySelectorAll('[data-dur]').forEach((x) => x.classList.toggle('active', x === b));
        $('#when', el).textContent = `${slot.time} – ${fmt.time(slot.start_at + st.minutes * 60000)}`;
        drawSplit(); refresh();
      });
      el.querySelectorAll('[data-type]').forEach((b) => b.onclick = () => {
        st.type = b.dataset.type;
        el.querySelectorAll('[data-type]').forEach((x) => x.classList.toggle('active', x === b));
        $('#splitInfo', el).classList.toggle('hidden', st.type !== 'shared');
        refresh();
      });
      $('#applyCode', el).onclick = () => { st.code = $('#code', el).value.trim(); refresh(); };
      $('#code', el).onkeydown = (e) => { if (e.key === 'Enter') { st.code = e.target.value.trim(); refresh(); } };
      $('#confirm', el).onclick = (e) => busy(e.target, async () => {
        if (e.target.dataset.topup) { try { await startTopup(Number(e.target.dataset.topup), e.target.dataset.resume); close(); } catch (err) { toastErr(err); } return; }
        try {
          const r = await api('POST', '/api/bookings', { start_at: slot.start_at, type: st.type, code: st.code, duration_minutes: st.minutes });
          close(); afterBooking(r);
        } catch (err) {
          toastErr(err);
          if (err.code === 'slot_taken') { close(); selectDate(bookState.date); }
          if (err.code === 'insufficient_balance') refresh();
        }
      });
      refresh();
    },
  });
}
const fmtDate = (ts) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(ts);

async function openJoinSheet(reservationId) {
  const st = { code: '' };
  sheet(`<div class="stack" style="--gap:18px"><div id="jhead"><div class="skeleton" style="height:70px"></div></div>
    <div class="input-group"><input class="input" id="code" placeholder="Discount code" style="text-transform:uppercase"><button class="btn btn-ghost" id="applyCode">Apply</button></div><div class="form-error" id="codeErr"></div>
    <div class="card card-flat" id="price" style="padding:16px 18px"><div class="skeleton" style="height:120px"></div></div>
    <div class="muted tiny">${policyLine()} If more people join after you, your share drops and the difference goes back to your wallet.</div>
    ${paymentNote()}
    <button class="btn btn-gold btn-lg btn-block" id="confirm" disabled>Join session</button></div>`, {
    onMount: (el, close) => {
      const refresh = async () => {
        $('#codeErr', el).textContent = '';
        let q;
        let bal = 0;
        try { const qr = await api('POST', '/api/bookings/quote', { reservation_id: reservationId, code: st.code }); q = qr.quote; bal = qr.wallet_balance_cents; }
        catch (err) { if (err.code?.startsWith('discount')) { $('#codeErr', el).textContent = err.message; st.code = ''; return refresh(); } $('#price', el).innerHTML = `<div class="form-error">${esc(err.message)}</div>`; return; }
        const slots = await api('GET', `/api/open-sessions`);
        const s = slots.sessions.find((x) => x.reservation_id === reservationId);
        $('#jhead', el).innerHTML = s ? `<div class="eyebrow">Open session · ${esc(relDay(s.date))}</div><h3 class="h3" style="margin-top:8px">${fmt.day(s.start_at)}</h3>
          <div class="muted">${s.time} – ${fmt.time(s.end_at)} · ${s.participants} of ${s.capacity} joined ${capacityDots(s.participants, s.capacity)}</div>
          <div class="split-table" style="grid-template-columns:repeat(${s.capacity},1fr)">${Array.from({ length: s.capacity }, (_, i) => `<div class="${i + 1 === q.participants_after ? 'hl' : ''}">${i + 1}<b>${eur(Math.floor(s.price_cents / (i + 1)))}</b></div>`).join('')}</div>` : '<h3 class="h3">Open session</h3>';
        $('#price', el).innerHTML = priceRows(q);
        const b = $('#confirm', el); b.disabled = false; b.textContent = q.total_cents ? `Join & pay ${eur(q.total_cents)}` : 'Join session';
        walletPanel(el, q, bal, 'Join · pay', `/book?join=${reservationId}`);
      };
      $('#applyCode', el).onclick = () => { st.code = $('#code', el).value.trim(); refresh(); };
      $('#confirm', el).onclick = (e) => busy(e.target, async () => {
        if (e.target.dataset.topup) { try { await startTopup(Number(e.target.dataset.topup), e.target.dataset.resume); close(); } catch (err) { toastErr(err); } return; }
        try { const r = await api('POST', `/api/bookings/${reservationId}/join`, { code: st.code }); close(); afterBooking(r); }
        catch (err) { toastErr(err); if (['session_full', 'join_closed'].includes(err.code)) close(); if (err.code === 'insufficient_balance') refresh(); }
      });
      refresh();
    },
  });
}
function afterBooking(r) {
  if (r.confirmed) return go(`/confirmed/${r.reservation.id}`);
  if (r.checkout_url.startsWith('http')) { location.href = r.checkout_url; return; }
  location.hash = r.checkout_url.replace(/^\/app\/#/, '');
}

// ------------------------------------------------------------------ PAYMENT
let countdownTimer;
const payPage = requireLogin(async ({ ref }) => {
  chrome({ title: 'Payment', tabs: false, back: '/bookings' });
  loading();
  const r = await api('GET', `/api/payments/${ref}`);
  const p = r.payment; const b = r.booking;
  const isTopup = p.kind === 'wallet_topup';
  if (p.status === 'succeeded') return isTopup ? go('/wallet') : go(`/confirmed/${b.id}`);
  if (isTopup && p.status !== 'pending') {
    view.innerHTML = `<div class="empty"><div class="ico">${icon('clock', 22)}</div><div class="h3" style="color:#fff">This top-up is ${esc(p.status)}.</div><p>No money was added to your wallet.</p><a href="#/wallet" class="btn btn-gold">Back to wallet</a></div>`;
    return;
  }
  if (p.status !== 'pending') {
    view.innerHTML = `<div class="empty"><div class="ico">${icon('clock', 22)}</div><div class="h3" style="color:#fff">This payment is ${esc(p.status)}.</div><p>The reserved place was released.</p><a href="#/book" class="btn btn-gold">Choose a new time</a></div>`;
    return;
  }
  const isTest = p.provider === 'test';
  view.innerHTML = `<div class="checkout stack fade-in" style="--gap:16px">
    ${isTest ? `<div class="notice notice-test">${icon('info', 18)}<div><b>TEST MODE — no real money is charged.</b><br>Stripe is not connected yet. This sandbox lets you try the full flow with test credit; once Stripe keys are configured, this screen is replaced by secure Stripe Checkout.</div></div>` : ''}
    <div class="card">
      <div class="row between"><img src="/assets/img/logo-word.webp" class="logo-sm" alt="PRIVORA">${isTest ? '<span class="badge badge-test">Test payment</span>' : '<span class="badge">Stripe</span>'}</div>
      <div class="display" style="font-size:54px;margin:20px 0 4px">${eur(p.amount_cents)}</div>
      <div class="muted small">${esc(p.description)}</div><hr class="hr">
      ${isTopup ? `<div class="kv"><span>Current wallet balance</span><span>${eur(r.wallet_balance_cents)}</span></div>
      <div class="kv total"><span>Balance after top-up</span><span>${eur(r.wallet_balance_cents + p.amount_cents)}</span></div>
      <div class="kv small"><span>Reference</span><span>${esc(p.reference)}</span></div>
      <p class="muted tiny" style="margin:10px 0 0">Wallet credit is prepaid balance. VAT is shown on the receipt of each booking you pay with it.</p>` : `
      ${b.my.share_cents !== p.amount_cents ? `<div class="kv"><span>Price</span><span>${eur(b.my.share_cents)}</span></div>` : ''}
      ${p.discount_cents ? `<div class="kv"><span>Discount ${esc(b.my.discount_code || '')}</span><span class="gold">−${eur(p.discount_cents)}</span></div>` : ''}
      <div class="kv"><span>Excl. VAT</span><span>${eur(p.net_cents)}</span></div>
      <div class="kv"><span>VAT ${pct(p.vat_rate_bp)}</span><span>${eur(p.vat_cents)}</span></div>
      <div class="kv total"><span>Total incl. VAT</span><span>${eur(p.amount_cents)}</span></div>
      <div class="kv small"><span>Reference</span><span>${esc(p.reference)}</span></div>`}
    </div>
    <div class="muted small center">${isTopup ? 'This checkout expires in' : 'Your place is held for'} <b class="gold countdown" id="cd"></b></div>
    ${isTest ? `<button class="btn btn-gold btn-lg btn-block" id="pay">${icon('lock', 16)} Pay ${eur(p.amount_cents)} — test mode</button>
      <button class="btn btn-text small" id="decline" style="justify-self:center">Simulate a declined payment</button>`
    : `<a class="btn btn-gold btn-lg btn-block" href="${esc(p.checkout_url)}">${icon('lock', 16)} Continue to secure payment</a>`}
    <button class="btn btn-ghost btn-block" id="cancel">${isTopup ? 'Cancel top-up' : 'Cancel and release this time'}</button></div>`;
  clearInterval(countdownTimer);
  const tick = () => {
    const ms = p.expires_at - Date.now();
    const el = $('#cd'); if (!el) return clearInterval(countdownTimer);
    if (ms <= 0) { el.textContent = 'expired'; clearInterval(countdownTimer); return; }
    el.textContent = `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
  };
  tick(); countdownTimer = setInterval(tick, 1000);
  $('#pay') && ($('#pay').onclick = (e) => busy(e.target, async () => {
    try { const x = await api('POST', `/api/payments/${ref}/test-complete`, {}); if (isTopup) afterTopup(x.wallet_balance_cents); else go(`/confirmed/${b.id}`); } catch (err) { toastErr(err); }
  }));
  $('#decline') && ($('#decline').onclick = (e) => busy(e.target, async () => {
    await api('POST', `/api/payments/${ref}/test-complete`, { outcome: 'decline' });
    if (isTopup) { toast('Payment declined (test). Nothing was added to your wallet.', 'err'); go('/wallet'); return; }
    toast('Payment declined (test). The time slot was released.', 'err'); go('/book');
  }));
  $('#cancel').onclick = (e) => busy(e.target, async () => {
    await api('POST', `/api/payments/${ref}/abandon`, {});
    if (isTopup) { sessionStorage.removeItem('privora_after_topup'); toast('Top-up cancelled'); go('/wallet'); return; }
    toast('Booking cancelled — the time slot was released.'); go('/book');
  });
});

const paymentReturnPage = requireLogin(async ({ ref }, q) => {
  chrome({ title: 'Payment', tabs: false });
  if (q.cancelled) {
    await api('POST', `/api/payments/${ref}/abandon`, {}).catch(() => {});
    view.innerHTML = `<div class="empty"><div class="ico">${icon('close', 22)}</div><div class="h3" style="color:#fff">Payment cancelled</div><p>No payment was taken.</p><a class="btn btn-gold" href="#/wallet">Back to wallet</a></div>`;
    return;
  }
  view.innerHTML = `<div class="center"><div class="success-mark">${icon('lock', 34, 1.2)}</div><div class="h3">Confirming your payment…</div><p class="muted">This takes a few seconds.</p></div>`;
  for (let i = 0; i < 12; i++) {
    const r = await api('POST', `/api/payments/${ref}/verify`, {}).catch(() => null);
    if (r && r.payment.status === 'succeeded') return r.payment.kind === 'wallet_topup' ? afterTopup(r.wallet_balance_cents) : go(`/confirmed/${r.booking.id}`);
    await new Promise((res) => setTimeout(res, 1500));
  }
  view.innerHTML = `<div class="empty"><div class="ico">${icon('clock', 22)}</div><div class="h3" style="color:#fff">Still processing</div><p>We haven't received confirmation from the payment provider yet. Your wallet will update automatically as soon as it arrives.</p><a class="btn btn-gold" href="#/wallet">Go to wallet</a></div>`;
});

const confirmedPage = requireLogin(async ({ id }) => {
  chrome({ tabs: false, right: `<a href="#/" class="icon-btn" aria-label="Close">${icon('close', 16)}</a>` });
  const { booking: b } = await api('GET', `/api/bookings/${id}`);
  view.innerHTML = `<div class="center fade-in"><div class="success-mark">${icon('check', 42, 1.2)}</div>
    <div class="eyebrow">Booking confirmed</div><h1 class="display" style="font-size:50px;margin:12px 0">You're in.</h1>
    <p class="muted">${b.type === 'private' ? 'The entire gym is reserved for you.' : `Open session · ${b.participants_count} of ${b.capacity} participants`}</p></div>
    <div class="card card-gold stack" style="margin-top:26px">
      <div class="row between">${typeBadge(b.type)}<span class="muted small">${esc(b.reference)}</span></div>
      <div class="display" style="font-size:44px">${b.time} – ${b.end_time}</div><div class="muted">${fmt.day(b.start_at)}</div><hr class="hr" style="margin:6px 0">
      <div class="kv"><span>Paid</span><span>${b.my.corporate_minutes ? `${hrs(b.my.corporate_minutes)} company hours` : eur(b.my.paid_cents)}</span></div>
      ${b.my.access ? `<div class="kv"><span>Access</span><span>${fmt.time(b.my.access.valid_from)} – ${fmt.time(b.my.access.valid_until)}</span></div>` : ''}
    </div>
    ${b.my.access ? `<div class="notice" style="margin-top:14px">${icon('lock', 18)}<div class="small">For your security, your QR code and door PIN appear in the app ${Math.round((b.start_at - b.my.access.reveal_at) / 60000)} minutes before your session starts.</div></div>` : ''}
    <p class="muted small center" style="margin-top:14px">A confirmation and receipt have been sent to <span data-no-i18n>${esc(state.me.email)}</span>.</p>
    <div class="stack" style="--gap:10px;margin-top:10px"><a href="#/booking/${b.id}" class="btn btn-gold btn-lg btn-block">${icon('qr', 18)} View booking</a>
    <button class="btn btn-ghost btn-block" id="ics">${icon('calendar', 16)} Add to calendar</button><a href="#/" class="btn btn-text" style="justify-self:center">Back to home</a></div>`;
  $('#ics').onclick = () => downloadICS(b);
});

// ------------------------------------------------------------------ MY BOOKINGS
const bookingsPage = requireLogin(async (_, q) => {
  chrome({ title: 'My Bookings' });
  loading();
  const { bookings } = await api('GET', '/api/bookings');
  const tab = q.tab || 'upcoming';
  const isUpcoming = (b) => ['upcoming', 'in_progress'].includes(b.phase) && ['confirmed', 'pending'].includes(b.my?.status);
  const isCancelled = (b) => b.phase === 'cancelled' || b.my?.status === 'cancelled';
  const lists = {
    upcoming: bookings.filter(isUpcoming),
    past: bookings.filter((b) => b.phase === 'completed' && !isCancelled(b)).reverse(),
    cancelled: bookings.filter((b) => isCancelled(b) && b.phase !== 'expired').reverse(),
  };
  const list = lists[tab];
  view.innerHTML = `<div class="row" style="gap:8px;margin:12px 0 20px">${['upcoming', 'past', 'cancelled'].map((t) => `<a class="chip ${t === tab ? 'active' : ''}" href="#/bookings?tab=${t}" style="display:inline-flex;align-items:center">${t[0].toUpperCase() + t.slice(1)}${lists[t].length ? ` · ${lists[t].length}` : ''}</a>`).join('')}</div>
    ${list.length ? `<div class="stack" style="--gap:10px">${list.map((b) => `
      <a class="card card-link b-row" href="#/booking/${b.id}">
        <div class="b-date"><div class="d">${fmt.dom(b.start_at)}</div><div class="m">${new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Brussels', month: 'short' }).format(b.start_at)}</div></div>
        <div class="grow"><div class="h4">${b.time} – ${b.end_time}</div><div class="muted small">${fmt.weekday(b.start_at)} · ${b.type === 'shared' ? `Open · ${b.participants_count}/${b.capacity}` : 'Private'}</div>
          <div class="row" style="gap:6px;margin-top:8px">${typeBadge(b.type)}${statusBadge(b)}</div></div>
        <span class="chev">${icon('chevron', 18)}</span></a>`).join('')}</div>`
    : `<div class="empty"><div class="ico">${icon('bookings', 22)}</div>${tab === 'upcoming' ? 'No upcoming sessions.' : tab === 'past' ? 'No past sessions yet.' : 'No cancelled bookings.'}${tab === 'upcoming' ? '<br><a href="#/book" class="btn btn-gold" style="margin-top:18px">Book a session</a>' : ''}</div>`}`;
});

let revealTimer;
const bookingDetailPage = requireLogin(async ({ id }) => {
  chrome({ title: 'Booking', back: '/bookings' });
  loading();
  const [{ booking: b }, acc] = await Promise.all([api('GET', `/api/bookings/${id}`), api('GET', '/api/access')]);
  const my = b.my;
  const a = my?.access;
  const pending = my?.status === 'pending';
  const showPass = my?.status === 'confirmed' && a && a.state === 'active' && a.revealed && b.status === 'confirmed';
  const lockedPass = my?.status === 'confirmed' && a && a.state === 'scheduled' && b.status === 'confirmed';
  const pin = a?.pin ? a.pin.split('').map((d) => `<span>${esc(d)}</span>`).join('') : '';
  const stateLabel = { scheduled: `Activates ${fmt.dayShort(a?.valid_from || 0)} at ${fmt.time(a?.valid_from || 0)}`, active: 'Active now', expired: 'Expired', revoked: 'Revoked' }[a?.state] || '';
  const pendingPay = my?.payments.find((p) => p.status === 'pending');
  view.innerHTML = `<div class="fade-in">
    <div class="row" style="gap:8px;margin-top:12px">${typeBadge(b.type)}${statusBadge(b)}</div>
    <h1 class="display" style="font-size:52px;margin:16px 0 4px">${b.time} – ${b.end_time}</h1>
    <div class="muted">${fmt.day(b.start_at)} · Ref. ${esc(b.reference)}</div>

    ${pending && pendingPay ? `<div class="card card-gold" style="margin-top:22px"><div class="h4">Payment required</div><p class="muted small">Your place is held until ${fmt.time(my.hold_expires_at)}. Complete payment to confirm.</p>
      <a class="btn btn-gold btn-block" href="${pendingPay.provider === 'stripe' ? esc(pendingPay.checkout_url) : `#/pay/${pendingPay.reference}`}">Pay ${eur(pendingPay.amount_cents)}</a></div>` : ''}

    ${lockedPass ? `<div class="section-title"><h2>Access pass</h2></div>
      <div class="pass pass-locked">
        <img src="/assets/img/logo-word.webp" class="logo-sm" alt="PRIVORA">
        <div class="lock-ring">${icon('lock', 34, 1.2)}</div>
        <div class="h4">Your QR code and PIN appear ${Math.round((b.start_at - a.reveal_at) / 60000)} minutes before your session.</div>
        <div class="muted small" style="margin-top:8px">Available from <span>${fmt.dayShort(a.reveal_at)} · ${fmt.time(a.reveal_at)}</span></div>
        <div class="countdown-big" id="revealCd"></div>
      </div>` : ''}
    ${showPass ? `<div class="section-title"><h2>Access pass</h2></div>
      <div class="pass">
        <img src="/assets/img/logo-word.webp" class="logo-sm" alt="PRIVORA">
        <div class="pass-qr ${a.state !== 'active' ? '' : ''}"><img src="${esc(a.qr_url)}" alt="Access QR code"></div>
        <div class="muted tiny eyebrow" style="color:var(--muted)">Door PIN</div><div class="pin">${pin}</div>
        <div class="pass-state ${a.state}" style="margin-top:12px"><i class="dot"></i>${esc(stateLabel)}</div>
        <div class="muted small" style="margin-top:6px">Valid ${fmt.time(a.valid_from)} – ${fmt.time(a.valid_until)} · personal &amp; non-transferable</div>
      </div>
      ${!acc.provider.hardware_connected ? `<div class="notice" style="margin-top:12px">${icon('door', 18)}<div class="small">Your credential is issued and validated by Privora. <span class="muted">The smart-lock hardware is not connected yet; until it is installed, the door will not read this code automatically.</span></div></div>` : ''}` : ''}
    ${my?.status === 'confirmed' && a && a.state === 'revoked' ? `<div class="notice notice-err" style="margin-top:18px">${icon('lock', 18)}<div>This access pass was revoked.</div></div>` : ''}

    ${b.type === 'shared' ? `<div class="section-title"><h2>Participants</h2><span class="small muted">${b.participants_count}/${b.capacity}</span></div>
      <div class="card"><div class="seats">${b.participants.map((p) => `<div class="seat"><div class="avatar" style="${p.is_you ? 'border-color:var(--gold)' : ''}">${esc((p.name || '?')[0])}</div>${esc(p.name)}${p.is_host ? '<span class="gold tiny">Host</span>' : ''}</div>`).join('')}
        ${Array.from({ length: b.spaces_left }, () => '<div class="seat"><div class="avatar empty">+</div>Open</div>').join('')}</div>
        ${b.spaces_left && b.phase === 'upcoming' ? `<hr class="hr"><div class="row between wrap"><div class="small muted">Next participant pays <b class="gold">${eur(b.next_join_price_cents)}</b> — and lowers your share.</div><button class="btn btn-outline btn-sm" id="invite">${icon('share', 15)} Invite</button></div>` : ''}</div>` : ''}

    ${my ? `<div class="section-title"><h2>Payment</h2></div><div class="card">
      ${my.corporate_minutes ? `<div class="kv"><span>Company hours used</span><span>${hrs(my.corporate_minutes)}</span></div>` : `
      <div class="kv"><span>${b.type === 'shared' ? 'Your current share' : 'Session price'}</span><span>${eur(my.share_cents)}</span></div>
      ${my.discount_cents ? `<div class="kv"><span>Discount ${esc(my.discount_code || '')}</span><span class="gold">−${eur(my.discount_cents)}</span></div>` : ''}
      <div class="kv total"><span>Net paid</span><span>${eur(my.paid_cents)}</span></div>`}
      ${my.payments.filter((p) => p.status !== 'expired').map((p) => `<div class="kv small"><span>${esc(p.reference)} · ${p.provider === 'wallet' ? 'wallet' : esc(p.provider)} ${p.mode === 'test' ? '<span class="badge badge-test" style="height:18px">test</span>' : ''}</span><span>${eur(p.amount_cents)} <span class="muted">(VAT ${eur(p.vat_cents)})</span></span></div>`).join('')}
      ${my.refunds.map((f) => `<div class="kv small"><span>Refund · ${f.reason === 'shared_rebalance' ? 'someone joined' : esc(f.reason)} · to wallet</span><span class="gold">+${eur(f.amount_cents)}</span></div>`).join('')}
    </div>` : ''}

    <div class="stack" style="--gap:10px;margin-top:24px">
      ${['upcoming', 'in_progress'].includes(b.phase) && my?.status === 'confirmed' ? `<button class="btn btn-ghost btn-block" id="ics">${icon('calendar', 16)} Add to calendar</button>` : ''}
      ${my?.cancellation ? `<button class="btn btn-danger btn-block" id="cancelBtn">${b.type === 'shared' && b.participants_count > 1 ? 'Leave session' : 'Cancel booking'}</button>` : ''}
      ${b.cancel_reason && b.phase === 'cancelled' ? `<p class="muted small center">${esc(b.cancel_reason)}</p>` : ''}
    </div></div>`;
  $('#ics') && ($('#ics').onclick = () => downloadICS(b));
  if (lockedPass) {
    clearInterval(revealTimer);
    const tick = () => {
      const el = $('#revealCd'); if (!el) return clearInterval(revealTimer);
      const ms = a.reveal_at - Date.now();
      if (ms <= 0) { clearInterval(revealTimer); bookingDetailPage({ id }); return; }
      const h = Math.floor(ms / 3600e3); const m = Math.floor(ms / 60000) % 60; const sec = Math.floor(ms / 1000) % 60;
      el.textContent = h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(sec).padStart(2, '0')}`;
    };
    tick(); revealTimer = setInterval(tick, 1000);
  }
  $('#invite') && ($('#invite').onclick = async () => {
    const url = `${location.origin}/app/#/book?date=${b.date}&slot=${b.start_at}`;
    const text = `Join my open training session at PRIVORA on ${fmt.day(b.start_at)} at ${b.time} — just ${eur(b.next_join_price_cents)}.`;
    if (navigator.share) { try { await navigator.share({ title: 'PRIVORA open session', text, url }); } catch { /* cancelled */ } }
    else { await navigator.clipboard.writeText(`${text} ${url}`).catch(() => {}); toast('Invite link copied'); }
  });
  $('#cancelBtn') && ($('#cancelBtn').onclick = async () => {
    const c = my.cancellation;
    const body = my.corporate_minutes
      ? (c.corporate_minutes_restored ? `${hrs(c.corporate_minutes_restored)} will be returned to your company balance.` : `It is less than ${c.policy.corporate_restore_hours} hours before the session — company hours will not be restored.`)
      : `You will be refunded <b class="gold">${eur(c.refund_cents)}</b> (${c.refund_percent}% of ${eur(c.paid_cents)}) straight to your PRIVORA wallet.<br><span class="tiny">${policyLine()}</span>`;
    if (!(await confirmSheet({ title: 'Cancel this booking?', body: `${body}<br><br>Your access pass will be invalidated immediately.`, confirm: 'Cancel booking', danger: true }))) return;
    try { await api('POST', `/api/participants/${my.participant_id}/cancel`, {}); toast('Booking cancelled'); bookingDetailPage({ id }); } catch (err) { toastErr(err); }
  });
});

// ------------------------------------------------------------------ PROFILE
const profilePage = requireLogin(() => {
  chrome({ title: 'Profile' });
  const u = state.me;
  const item = (href, ic, label, extra = '') => `<a class="menu-item" href="${href}"><span class="mi">${icon(ic, 20)}</span><span>${label}</span>${extra}<span class="chev">${icon('chevron', 18)}</span></a>`;
  view.innerHTML = `<div class="profile-head fade-in">
      <label class="avatar-edit" title="Change photo"><div class="avatar avatar-lg">${avatarInner(u)}</div><span class="cam">${icon('camera', 14)}</span><input type="file" accept="image/png,image/jpeg,image/webp" id="av" hidden></label>
      <div class="grow"><div class="display" style="font-size:32px">${esc(u.first_name)} ${esc(u.last_name)}</div><div class="muted small">${esc(u.email)}</div>
      <div class="row" style="gap:6px;margin-top:8px">${u.email_verified ? '<span class="badge badge-ok">Verified</span>' : '<span class="badge badge-gold">Email not verified</span>'}${state.corporate ? `<span class="badge">${esc(state.corporate.company)}</span>` : ''}</div></div></div>
    <div class="section-title"><h2>Account</h2></div>
    <div class="menu-list">${item('#/profile/edit', 'user', 'Personal information')}${item('#/wallet', 'wallet', 'Wallet', '<span class="muted small" id="walBal"></span>')}${item('#/profile/payments', 'card', 'Payment history')}${item('#/profile/codes', 'tag', 'Discount codes')}${item('#/profile/notifications', 'bell', 'Notifications')}${item('#/profile/security', 'shield', 'Password & security')}</div>
    ${state.corporate ? `<div class="section-title"><h2>Company</h2></div><div class="menu-list">${item('#/company', 'building', esc(state.corporate.company), `<span class="muted small">${esc(state.corporate.package)}</span>`)}</div>` : ''}
    <div class="section-title"><h2>App</h2></div>
    <div class="menu-list"><div class="menu-item"><span class="mi">${icon('globe', 20)}</span><span>Language</span><span class="grow"></span>${langToggle()}</div>
      <button class="menu-item" id="install"><span class="mi">${icon('phone', 20)}</span><span>Install Privora</span><span class="muted small" id="instState"></span><span class="chev">${icon('chevron', 18)}</span></button>
      <a class="menu-item" href="/#faq"><span class="mi">${icon('info', 20)}</span><span>Help &amp; FAQ</span><span class="chev">${icon('chevron', 18)}</span></a>
      <a class="menu-item" href="/#contact"><span class="mi">${icon('mail', 20)}</span><span>Contact Privora</span><span class="chev">${icon('chevron', 18)}</span></a>
      ${state.perms.includes('admin.access') ? `<a class="menu-item" href="/admin/"><span class="mi">${icon('settings', 20)}</span><span>Administrator dashboard</span><span class="chev">${icon('chevron', 18)}</span></a>` : ''}</div>
    <button class="btn btn-ghost btn-block" id="logout" style="margin-top:26px">${icon('logout', 16)} Log out</button>
    <p class="muted tiny center" style="margin-top:18px">Member since <span>${fmt.date(u.created_at)}</span></p>`;
  $('#install').onclick = () => showInstallSheet();
  api('GET', '/api/wallet').then((w) => { const el = $('#walBal'); if (el) el.textContent = eur(w.balance_cents); }).catch(() => {});
  pwa.on((m) => { const el = $('#instState'); if (el) el.textContent = m === 'installed' ? 'Installed' : ''; });
  $('#logout').onclick = async () => { await api('POST', '/api/auth/logout'); state.me = null; state.corporate = null; go('/login'); };
  $('#av').onchange = (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > 2 * 1024 * 1024) return toast('Please choose an image under 2 MB', 'err');
    const rd = new FileReader();
    rd.onload = async () => { try { const r = await api('POST', '/api/me/avatar', { data_url: rd.result }); state.me.avatar_url = r.avatar_url; profilePage(); toast('Photo updated'); } catch (err) { toastErr(err); } };
    rd.readAsDataURL(file);
  };
});

const editProfilePage = requireLogin(() => {
  chrome({ title: 'Personal information', back: '/profile' });
  const u = state.me;
  view.innerHTML = `<form class="stack fade-in" style="--gap:14px;margin-top:14px" id="f">
    <div class="grid grid-2" style="gap:12px"><label class="field"><span>First name</span><input class="input" name="first_name" value="${esc(u.first_name)}" required></label><label class="field"><span>Last name</span><input class="input" name="last_name" value="${esc(u.last_name)}" required></label></div>
    <label class="field"><span>Email</span><input class="input" name="email" type="email" value="${esc(u.email)}" required></label>
    <label class="field"><span>Telephone</span><input class="input" name="phone" type="tel" value="${esc(u.phone || '')}"></label>
    <p class="muted tiny">Changing your email requires confirming the new address.</p>
    <div class="form-error" id="err"></div><button class="btn btn-gold btn-block btn-lg">Save changes</button>
    ${u.avatar_url ? '<button type="button" class="btn btn-text small" id="rmAv">Remove profile photo</button>' : ''}</form>`;
  $('#f').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { const r = await api('PATCH', '/api/me', formData(e.target)); state.me = r.user; toast('Saved'); go('/profile'); } catch (err) { $('#err').textContent = err.message; } }); };
  $('#rmAv') && ($('#rmAv').onclick = async () => { await api('DELETE', '/api/me/avatar'); state.me.avatar_url = null; toast('Photo removed'); go('/profile'); });
});
const securityPage = requireLogin(() => {
  chrome({ title: 'Password & security', back: '/profile' });
  view.innerHTML = `<form class="stack" style="--gap:14px;margin-top:14px" id="f">
    <label class="field"><span>Current password</span><input class="input" type="password" name="current_password" autocomplete="current-password" required></label>
    <label class="field"><span>New password</span><input class="input" type="password" name="new_password" autocomplete="new-password" required minlength="10"></label>
    <div class="form-error" id="err"></div><button class="btn btn-gold btn-block">Update password</button></form>
    <div class="notice" style="margin-top:22px">${icon('shield', 18)}<div class="small">Passwords are stored with scrypt hashing. Sessions are secured with HTTP-only cookies.</div></div>`;
  $('#f').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { await api('POST', '/api/me/password', formData(e.target)); e.target.reset(); toast('Password updated'); } catch (err) { $('#err').textContent = err.message; } }); };
});
const paymentsPage = requireLogin(async () => {
  chrome({ title: 'Payment history', back: '/profile' });
  loading();
  const r = await api('GET', '/api/me/payments');
  view.innerHTML = r.payments.length ? `<div class="stack" style="--gap:10px;margin-top:14px">${r.payments.map((p) => `
    <div class="card" style="padding:18px"><div class="row between"><div><div class="h4">${p.kind === 'wallet_topup' ? '+' : ''}${eur(p.amount_cents)}</div><div class="muted small">${esc(p.description || '')}${p.provider === 'wallet' ? ' · paid from wallet' : ''}</div></div>
      <div class="row" style="gap:6px">${p.mode === 'test' ? '<span class="badge badge-test">Test</span>' : ''}<span class="badge ${p.status === 'succeeded' ? 'badge-ok' : p.status.includes('refund') ? 'badge-gold' : ''}">${esc(p.status.replace('_', ' '))}</span></div></div>
      <div class="row between small muted" style="margin-top:10px"><span>${esc(p.reference)} · ${fmt.dateTime(p.paid_at || p.created_at)}</span><span>${p.kind === 'wallet_topup' ? 'Wallet top-up' : `excl. VAT ${eur(p.net_cents)} · VAT ${eur(p.vat_cents)}`}</span></div>
      ${p.refunded_cents ? `<div class="small gold" style="margin-top:6px">${p.provider === 'wallet' ? 'Returned to wallet' : 'Refunded to card'} ${eur(p.refunded_cents)}</div>` : ''}
      ${p.reservation_id ? `<a class="btn btn-text small" href="#/booking/${p.reservation_id}" style="margin-top:8px">View booking</a>` : ''}</div>`).join('')}</div>`
    : `<div class="empty"><div class="ico">${icon('card', 22)}</div>No payments yet.</div>`;
});
const TX_LABEL = { topup: 'Top-up', booking: 'Booking', refund: 'Refund', adjustment: 'Adjustment by Privora', cashout: 'Paid back to card' };
const walletPage = requireLogin(async () => {
  chrome({ title: 'Wallet', back: '/profile' });
  loading();
  const w = await api('GET', '/api/wallet');
  const s = w.settings;
  const room = s.max_balance_cents - w.balance_cents;
  view.innerHTML = `<div class="fade-in">
    <div class="card card-gold wallet-hero"><div class="row between"><img src="/assets/img/logo-word.webp" class="logo-sm" alt="PRIVORA">${w.provider === 'test' ? '<span class="badge badge-test">Test mode</span>' : ''}</div>
      <div class="tiny muted eyebrow" style="margin-top:26px;color:var(--muted)">Balance</div>
      <div class="display" style="font-size:58px;line-height:1">${eur(w.balance_cents)}</div>
      <div class="muted small" style="margin-top:8px">${w.balance_cents ? `Enough for ${Math.floor(w.balance_cents / (state.cfg?.slot_price_cents || 4000))} private session(s) at ${eur(state.cfg?.slot_price_cents || 4000)}` : 'Top up once, then book instantly.'}</div></div>

    <div class="section-title"><h2>Top up</h2><span class="muted small">min. ${eur(s.min_topup_cents)}</span></div>
    ${room < s.min_topup_cents ? `<div class="notice">${icon('info', 18)}<div class="small">Your wallet is at its maximum of ${eur(s.max_balance_cents)}.</div></div>` : `
    <div class="preset-grid">${s.presets_cents.filter((c) => c <= room).map((c, i) => `<button class="preset ${i === 1 ? 'active' : ''}" data-amt="${c}">${eur(c).replace('.00', '')}</button>`).join('')}</div>
    <label class="field" style="margin-top:12px"><span>Or another amount (€)</span><input class="input" id="amt" type="number" inputmode="decimal" min="${s.min_topup_cents / 100}" max="${Math.min(s.max_topup_cents, room) / 100}" step="1" placeholder="${s.min_topup_cents / 100}"></label>
    <div class="form-error" id="err" style="margin-top:6px"></div>
    ${w.provider === 'test' ? `<div class="notice notice-test" style="margin-top:12px">${icon('info', 18)}<div class="small"><b>Test mode.</b> Stripe is not connected yet. Top-ups run in a sandbox and add test credit only — no real money.</div></div>`
      : w.provider === 'none' ? `<div class="notice notice-err" style="margin-top:12px">${icon('info', 18)}<div class="small">Online payments are not configured yet. Please contact Privora.</div></div>`
        : `<div class="muted tiny center" style="margin-top:12px">${icon('lock', 12)} Secure payment by Stripe — card, Apple Pay, Google Pay, Bancontact.</div>`}
    <button class="btn btn-gold btn-lg btn-block" id="go" style="margin-top:14px" ${w.provider === 'none' ? 'disabled' : ''}>Top up</button>`}

    <div class="card card-flat small wallet-info" style="margin-top:22px;padding:16px 18px">
      <div class="row" style="gap:10px;align-items:flex-start">${icon('check', 16)}<span>Bookings are paid instantly from your balance.</span></div>
      <div class="row" style="gap:10px;align-items:flex-start;margin-top:8px">${icon('check', 16)}<span>When someone joins your open session, or you cancel in time, the refund lands back in your wallet immediately.</span></div>
      <div class="row" style="gap:10px;align-items:flex-start;margin-top:8px">${icon('check', 16)}<span>Each booking has its own receipt with VAT.</span></div></div>

    <div class="section-title"><h2>History</h2></div>
    ${w.transactions.length ? `<div class="card" style="padding:0 18px"><div class="list">${w.transactions.map((t) => `
      <${t.reservation_id ? `a href="#/booking/${t.reservation_id}"` : 'div'} class="list-row"><div class="grow"><div>${esc(TX_LABEL[t.type] || t.type)}${t.payment_mode === 'test' && t.type === 'topup' ? ' <span class="badge badge-test" style="height:18px">test</span>' : ''}</div>
        <div class="muted small">${esc(t.description || '')} · ${fmt.dateTime(t.created_at)}</div></div>
        <div style="text-align:right"><div class="num ${t.amount_cents > 0 ? 'gold' : ''}">${t.amount_cents > 0 ? '+' : '−'}${eur(Math.abs(t.amount_cents))}</div><div class="muted tiny">${eur(t.balance_after_cents)}</div></div></${t.reservation_id ? 'a' : 'div'}>`).join('')}</div></div>`
    : `<div class="empty"><div class="ico">${icon('wallet', 22)}</div>No wallet activity yet.</div>`}</div>`;
  let amount = Number(view.querySelector('.preset.active')?.dataset.amt || view.querySelector('.preset')?.dataset.amt || 0);
  const label = () => { const b = $('#go'); if (b) b.textContent = amount ? `Top up ${eur(amount)}` : 'Top up'; };
  view.querySelectorAll('.preset').forEach((b) => b.onclick = () => {
    amount = Number(b.dataset.amt); $('#amt').value = '';
    view.querySelectorAll('.preset').forEach((x) => x.classList.toggle('active', x === b)); label();
  });
  $('#amt') && ($('#amt').oninput = (e) => {
    amount = Math.round(Number(e.target.value) * 100) || 0;
    view.querySelectorAll('.preset').forEach((x) => x.classList.remove('active')); label();
  });
  label();
  $('#go') && ($('#go').onclick = (e) => busy(e.target, async () => {
    $('#err').textContent = '';
    if (amount < s.min_topup_cents || amount > s.max_topup_cents) { $('#err').textContent = `Choose an amount between ${eur(s.min_topup_cents)} and ${eur(s.max_topup_cents)}.`; return; }
    try { await startTopup(amount, sessionStorage.getItem('privora_after_topup')); } catch (err) { $('#err').textContent = err.message; }
  }));
});
const codesPage = requireLogin(async () => {
  chrome({ title: 'Discount codes', back: '/profile' });
  const r = await api('GET', '/api/me/discounts');
  const L = state.cfg?.loyalty;
  view.innerHTML = `<div class="stack" style="--gap:10px;margin-top:14px">${r.discounts.length ? r.discounts.map(codeChip).join('') : `<div class="empty"><div class="ico">${icon('tag', 22)}</div>No active codes.</div>`}</div>
    ${L?.enabled ? `<div class="card card-gold" style="margin-top:22px"><div class="eyebrow">Loyalty</div><div class="h4" style="margin-top:8px">Train ${L.bookings_required}× in ${L.window_days} days</div><p class="muted small" style="margin:6px 0 0">and receive a personal ${L.discount_percent}% code — automatically.</p></div>` : ''}`;
  bindCopy(view);
});
const notificationsPage = requireLogin(async () => {
  chrome({ title: 'Notifications', back: '/profile' });
  const r = await api('GET', '/api/me/notifications');
  view.innerHTML = r.notifications.length ? `<div class="card" style="padding:0 18px;margin-top:14px"><div class="list">${r.notifications.map((n) => `
    <div class="list-row" style="align-items:flex-start"><span class="gold">${icon('mail', 18)}</span><div class="grow"><div>${esc(n.subject)}</div><div class="muted tiny">${fmt.dateTime(n.created_at)} · email ${n.status === 'sent' ? 'sent' : n.status === 'logged' ? 'queued (email not configured)' : esc(n.status)}</div></div></div>`).join('')}</div></div>${devOutboxNote('')}`
    : `<div class="empty"><div class="ico">${icon('bell', 22)}</div>No notifications yet.</div>`;
});

// ------------------------------------------------------------------ COMPANY
const companyPage = requireLogin(async () => {
  chrome({ title: 'Company', back: '/profile' });
  loading();
  const r = await api('GET', '/api/corporate/me');
  if (!r.membership) { view.innerHTML = `<div class="empty"><div class="ico">${icon('building', 22)}</div>You're not linked to a company package.<br><a href="/#corporate" class="btn btn-outline btn-sm" style="margin-top:14px">About corporate memberships</a></div>`; return; }
  const isAdmin = r.membership.role === 'admin';
  // merge back-to-back hours (same day, same note) into one session: 12:00–13:00 + 13:00–14:00 = 12:00–14:00
  const ses = (r.sessions || []).reduce((out, x) => { const l = out[out.length - 1]; if (l && l.end_at === x.start_at && (l.notes || '') === (x.notes || '')) l.end_at = x.end_at; else out.push({ ...x }); return out; }, []);
  view.innerHTML = `<div class="fade-in"><div class="eyebrow" style="margin-top:12px">${esc(r.membership.package)} package</div><h1 class="display" style="font-size:42px;margin:10px 0 20px">${esc(r.membership.company)}</h1>
    <div class="card row" style="gap:18px">${icon('calendar', 26)}<div class="grow"><div class="h4">${r.hours_per_week ? `${r.hours_per_week} h per week` : 'Fixed sessions'}</div>
      <div class="muted small">Your company's sessions are fixed time slots agreed with Privora. They are reserved for your company and cannot be booked or moved in the app.</div></div></div>
    ${r.access ? `<div class="section-title"><h2>Company door code</h2></div>
    <div class="card"><div class="row between" style="gap:14px"><div class="display gold num" style="font-size:40px;letter-spacing:.18em">${esc(r.access.pin)}</div>
      ${!r.access.active ? '<span class="badge badge-err">Inactive</span>' : r.access.current ? '<span class="badge badge-ok">Valid now</span>' : ''}</div>
      <div class="muted small" style="margin-top:8px">One code for your whole company, to share with your colleagues. It opens the door only during your company's fixed sessions, from <span class="num">${r.access.early_entry_minutes}</span> minutes before the start until <span class="num">${r.access.grace_minutes}</span> minutes after the end.</div>
      ${r.access.active && !r.access.current && r.access.next ? `<div class="small" style="margin-top:8px"><span>Next valid</span>: ${fmt.dayShort(r.access.next.start_at)} · ${fmt.time(r.access.next.start_at)}</div>` : ''}</div>` : ''}
    <div class="section-title"><h2>Fixed company sessions</h2></div>
    <div class="card" style="padding:0 18px"><div class="list">${ses.length ? ses.slice(0, 8).map((x) => `<div class="list-row"><div class="grow"><div>${fmt.dayShort(x.start_at)} · ${fmt.time(x.start_at)} – ${fmt.time(x.end_at)}</div>${x.notes ? `<div class="muted tiny">${esc(x.notes)}</div>` : ''}</div>${x.recurring_id ? '<span class="badge badge-gold">Weekly</span>' : ''}</div>`).join('') : '<div class="list-row muted">No fixed sessions planned yet. Privora schedules them together with your company.</div>'}</div></div>
    ${r.account.employee_code ? `<div class="section-title"><h2>Employee discount</h2></div>${codeChip({ code: r.account.employee_code, label: `${r.account.employee_discount_bp / 100}% off individual bookings`, visibility: 'corporate' })}` : ''}
    ${isAdmin ? `
      <div class="section-title"><h2>Employees</h2><span class="small muted">${r.employees.filter((e) => e.status === 'active').length} active</span></div>
      <form class="input-group" id="inv"><input class="input" type="email" name="email" placeholder="colleague@company.com" required><button class="btn btn-gold">Invite</button></form>
      <div class="card" style="padding:0 18px;margin-top:10px"><div class="list">${r.employees.map((e) => `<div class="list-row"><div class="avatar" style="width:36px;height:36px;font-size:12px">${esc((e.first_name || e.email)[0].toUpperCase())}</div>
        <div class="grow"><div>${e.first_name ? esc(`${e.first_name} ${e.last_name}`) : esc(e.email)}</div><div class="muted tiny">${esc(e.email)} · ${e.role === 'admin' ? 'Administrator' : 'Employee'}</div></div>
        <span class="badge ${e.status === 'active' ? 'badge-ok' : 'badge-gold'}">${esc(e.status)}</span>${e.user_id !== state.me.id ? `<button class="icon-btn" style="width:34px;height:34px" data-rm="${e.id}" aria-label="Remove">${icon('close', 14)}</button>` : ''}</div>`).join('')}</div></div>
      <div class="section-title"><h2>Company reservations</h2></div>
      <div class="card" style="padding:0 18px"><div class="list">${r.reservations.length ? r.reservations.slice(0, 15).map((x) => `<div class="list-row"><div class="grow"><div>${fmt.dayShort(x.start_at)} · ${fmt.time(x.start_at)}</div><div class="muted tiny">${esc(x.first_name)} ${esc(x.last_name)} · ${esc(x.reference)}</div></div><span class="badge ${x.status === 'cancelled' ? 'badge-err' : ''}">${esc(x.status)}</span></div>`).join('') : '<div class="list-row muted">No reservations yet.</div>'}</div></div>
      <div class="section-title"><h2>Invoices</h2></div>
      <div class="card" style="padding:0 18px"><div class="list">${r.invoices.map((i) => `<div class="list-row"><div class="grow"><div>${esc(i.number)}</div><div class="muted tiny">${fmt.date(i.period_start)} – ${fmt.date(i.period_end)} · excl. VAT ${eur(i.net_cents)}</div>${i.due_at ? `<div class="muted tiny"><span>Due by</span> ${fmt.date(i.due_at)}</div>` : ''}</div><div class="center"><div>${eur(i.amount_cents)}</div><span class="badge ${i.state === 'overdue' ? 'badge-err' : i.status === 'paid' ? 'badge-ok' : 'badge-gold'}">${i.state === 'overdue' ? 'Overdue' : i.status === 'paid' ? 'Paid' : i.status === 'void' ? 'Void' : 'Open'}</span></div></div>`).join('')}</div></div>` : ''}</div>`;
  $('#inv') && ($('#inv').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { await api('POST', '/api/corporate/invite', { email: e.target.email.value }); toast('Invitation sent'); companyPage(); } catch (err) { toastErr(err); } }); });
  view.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () => { if (await confirmSheet({ title: 'Remove employee?', body: 'They will no longer be part of your company package.', confirm: 'Remove', danger: true })) { await api('POST', `/api/corporate/employees/${b.dataset.rm}/remove`, {}).catch(toastErr); companyPage(); } });
});

// ------------------------------------------------------------------ routes
const routes = [
  ['/', homePage], ['/login', loginPage], ['/register', registerPage], ['/forgot', forgotPage], ['/reset/:token', resetPage],
  ['/verify/:token', verifyPage], ['/invite/:token', invitePage],
  ['/book', bookPage], ['/pay/:ref', payPage], ['/payment-return/:ref', paymentReturnPage], ['/confirmed/:id', confirmedPage],
  ['/bookings', bookingsPage], ['/booking/:id', bookingDetailPage],
  ['/profile', profilePage], ['/profile/edit', editProfilePage], ['/profile/security', securityPage], ['/profile/payments', paymentsPage], ['/wallet', walletPage],
  ['/profile/codes', codesPage], ['/profile/notifications', notificationsPage], ['/company', companyPage],
  ['/install', () => { go('/profile'); setTimeout(showInstallSheet, 50); }],
].map(([p, h]) => [p, async (...a) => {
  try { await h(...a); } catch (err) {
    if (err.status === 401) { state.me = null; go('/login'); return; }
    view.innerHTML = `<div class="empty"><div class="ico">${icon('info', 22)}</div>${esc(err.message)}<br><a href="#/" class="btn btn-outline btn-sm" style="margin-top:14px">Home</a></div>`;
  }
}]);
const start = router(routes, (path) => renderTabs(path));
start();
