import { api, eur, esc, icon, pct, pwa, showInstallSheet, revealOnScroll, toast, busy, formData, lang, setLang } from './core.js';

document.querySelectorAll('[data-lang]').forEach((b) => {
  b.classList.toggle('active', b.dataset.lang === lang);
  b.onclick = () => { if (b.dataset.lang !== lang) setLang(b.dataset.lang); };
});

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
$('#year').textContent = new Date().getFullYear();

// nav
const nav = $('#nav');
const onScroll = () => nav.classList.toggle('solid', scrollY > 40);
addEventListener('scroll', onScroll, { passive: true }); onScroll();
const burger = $('#burger'); const menu = $('#mobileMenu');
burger.innerHTML = icon('menu', 18);
burger.onclick = () => { const o = menu.classList.toggle('open'); burger.innerHTML = icon(o ? 'close' : 'menu', 18); };
menu.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => { menu.classList.remove('open'); burger.innerHTML = icon('menu', 18); }));

revealOnScroll();

// live configuration (prices etc. are managed in the admin dashboard)
let cfg;
try { cfg = await api('GET', '/api/public/config'); } catch { cfg = null; }
if (cfg) {
  $$('[data-price-hour]').forEach((el) => el.textContent = eur(cfg.hourly_price_cents, { round: true }));
  $$('[data-slot-price]').forEach((el) => el.textContent = eur(cfg.slot_price_cents, { round: true }));
  $$('[data-duration]').forEach((el) => el.textContent = cfg.duration_minutes);
  $$('[data-vat]').forEach((el) => el.textContent = pct(cfg.vat_rate_bp));
  const net = Math.round(cfg.slot_price_cents * 10000 / (10000 + cfg.vat_rate_bp));
  $$('[data-vat-line]').forEach((el) => el.textContent = `${eur(net)} excl. VAT + ${eur(cfg.slot_price_cents - net)} VAT (${pct(cfg.vat_rate_bp)}).`);
  $$('[data-min-share]').forEach((el) => el.textContent = eur(Math.floor(cfg.slot_price_cents / cfg.max_participants)));
  $$('[data-cancel-hours]').forEach((el) => el.textContent = cfg.cancellation.full_refund_hours);
  $$('[data-loyalty]').forEach((el) => el.textContent = `${cfg.loyalty.bookings_required} sessions in ${cfg.loyalty.window_days} days (${cfg.loyalty.discount_percent}% off)`);
  for (const [k, v] of Object.entries(cfg.business)) $$(`[data-biz="${k}"]`).forEach((el) => { el.textContent = v; if (el.tagName === 'A' && k === 'email') el.href = `mailto:${v}`; });

  // opening hours
  const names = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
  const allDay = Object.values(cfg.opening_hours).every((h) => !h.closed && h.open === '00:00' && h.close === '24:00');
  if (allDay) $('#hoursList').innerHTML = '<div><b style="font-weight:500;color:var(--gold-2,#C5A45A)">Open 24/7</b></div><div class="muted">Every day, day and night</div>';
  else $('#hoursList').innerHTML = Object.entries(cfg.opening_hours).map(([d, h]) => `<div class="row between" style="max-width:180px"><span class="muted">${names[d]}</span><span>${h.closed ? 'Closed' : `${h.open} – ${h.close}`}</span></div>`).join('');

  // packages
  $('#packages').innerHTML = cfg.packages.map((p, i) => `
    <article class="card pkg reveal ${i === cfg.packages.length - 1 ? 'featured' : ''}">
      <div class="row between"><span class="pkg-name">${esc(p.name.toUpperCase())}</span>${i === cfg.packages.length - 1 ? '<span class="badge badge-gold">Most complete</span>' : p.package_discount_bp ? `<span class="badge">−${p.package_discount_bp / 100}%</span>` : ''}</div>
      <div><span class="pkg-price">${eur(Math.round(p.monthly_price_cents * 10000 / 12100), { round: true })}</span><span class="muted"> / month excl. VAT</span></div>
      <p class="muted small" style="margin:0">${esc(p.description || '')}</p>
      <ul>
        ${p.days_per_week ? `<li><span class="muted">Days per week</span><span>${p.days_per_week}</span></li><li><span class="muted">Fixed session</span><span>${p.session_hours} <span>hours</span></span></li>` : ''}
        <li><span class="muted">Hours per week</span><span>${p.hours_per_week}</span></li>
        ${p.package_discount_bp ? `<li><span class="muted">Package discount</span><span class="gold">${p.package_discount_bp / 100}%</span></li>` : ''}
        <li><span class="muted">Price per hour</span><span>${p.package_discount_bp ? `<s class="muted">${eur(p.reference_hourly_cents, { round: true })}</s> ` : ''}${eur(Math.round(p.reference_hourly_cents * (1 - (p.package_discount_bp || 0) / 10000)), { round: true })} <span>excl. VAT</span></span></li>
        <li><span class="muted">Employee discount</span><span>${p.employee_discount_bp ? `${p.employee_discount_bp / 100}% on individual bookings` : '—'}</span></li>
      </ul>
    </article>`).join('');
  revealOnScroll($('#packages'));
}

// shared-price calculator
const max = cfg?.max_participants || 4;
const price = cfg?.slot_price_cents || 4000;
const ctr = $('.split-controls');
ctr.innerHTML = Array.from({ length: max }, (_, i) => `<button type="button" role="radio" aria-checked="${i === 1}" data-n="${i + 1}">${i + 1}</button>`).join('');
ctr.onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  ctr.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', x === b));
  const n = +b.dataset.n;
  const el = $('#splitPrice'); el.style.opacity = 0;
  setTimeout(() => { el.textContent = eur(Math.floor(price / n), { round: true }); el.style.opacity = 1; }, 150);
  $('#splitLabel').textContent = `per person with ${n} participant${n > 1 ? 's' : ''}`;
};
$('#splitPrice').textContent = eur(Math.floor(price / 2), { round: true });

// FAQ
const faqs = [
  ['What exactly do I book?', `You reserve the entire Privora gym for a ${cfg?.duration_minutes || 60}-minute session. In a private session, nobody else can enter. In an open session, up to ${max} people can train together.`],
  ['How does open training pricing work?', `The session price (${eur(price)}) is split equally between all participants. When you open a session you pay the full price; each time someone joins, the price per person drops and the difference goes straight back to your Privora wallet. With ${max} people, everyone pays ${eur(Math.floor(price / max))}.`],
  ['How do I get into the gym?', `Your personal QR code and door PIN appear in the app ${cfg?.access_reveal_minutes ?? 5} minutes before your session starts, and expire shortly after it ends. Cancelled bookings are invalidated immediately.`],
  ['Can I cancel?', (() => {
    const c = cfg?.cancellation || { full_refund_hours: 4, partial_refund_percent: 0 };
    const partial = c.partial_refund_percent && c.partial_refund_hours < c.full_refund_hours ? ` Up to ${c.partial_refund_hours} hours before, you get ${c.partial_refund_percent}% back.` : '';
    return `Yes. Cancel at least ${c.full_refund_hours} hours before your session and you get a full refund, automatically credited to your Privora wallet.${partial} Later cancellations are not refunded.`;
  })()],
  ['Is there staff on site?', 'Privora is a self-service facility without permanent staff. The space is monitored for safety, and you can reach us by phone during opening hours.'],
  ['How does paying work?', `You top up your personal Privora wallet${cfg?.wallet ? ` (from ${eur(cfg.wallet.min_topup_cents)})` : ''} through Stripe — cards, Apple Pay, Google Pay and Bancontact where available. Every booking is then paid instantly from your balance, with its own VAT receipt. Refunds and price drops in open sessions go straight back to your wallet. Company employees can book with corporate credits.`],
  ['Do I need to download an app?', 'No. Privora works in any browser, and you can install it on your iPhone or Android home screen in seconds — no app store required.'],
  ['Do you offer corporate packages?', 'Yes — Bronze (1 fixed session of 2 hours a week), Silver (3 days × 2 hours) and Gold Experience (5 days × 2 hours), at €40 per hour excl. VAT with 5% (Silver) or 10% (Gold Experience) package discount, with a company dashboard, a shared door code and (Gold Experience) an employee discount code.'],
];
$('#faqList').innerHTML = faqs.map(([q, a]) => `<details><summary>${esc(q)}</summary><div class="ans">${esc(a)}</div></details>`).join('');

// install (only real, working options)
const area = $('#installArea'); const hint = $('#installHint');
pwa.on((mode) => {
  area.querySelector('[data-install]')?.remove();
  hint.textContent = '';
  if (mode === 'prompt' || mode === 'ios' || mode === 'ios-other') {
    const b = document.createElement('button');
    b.className = 'btn btn-gold'; b.dataset.install = '1';
    b.innerHTML = `${icon('download', 18)} Install the app`;
    b.onclick = () => (mode === 'prompt' ? pwa.prompt() : showInstallSheet());
    area.prepend(b);
  } else if (mode === 'installed') hint.textContent = 'Privora is installed on this device.';
  else hint.textContent = 'Tip: open this page on your phone (Safari on iPhone, Chrome on Android) to install Privora.';
});

// contact
$$('[data-subject]').forEach((a) => a.addEventListener('click', () => { $('#contactSubject').value = a.dataset.subject; }));
$('#contactForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget; $('#contactErr').textContent = '';
  await busy(f.querySelector('button'), async () => {
    try {
      await api('POST', '/api/public/contact', formData(f));
      f.reset(); toast('Thank you — we will get back to you shortly.');
    } catch (err) { $('#contactErr').textContent = err.message; }
  });
});
