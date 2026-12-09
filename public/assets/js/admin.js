import { api, esc, eur, pct, fmt, todayStr, addDays, dateNoon, icon, toast, toastErr, sheet, confirmSheet, busy, formData, router, go } from './core.js';

const $ = (s, r = document) => r.querySelector(s);
const view = $('#view'); const head = $('#ahead'); const side = $('#side');
let me = null; let cfg = null;

// ------------------------------------------------------------------ shell
const NAV = [
  ['Operations', [['/', 'chart', 'Overview'], ['/calendar', 'calendar', 'Kalender'], ['/blocks', 'lock', 'Vaste blokkeringen'], ['/bookings', 'bookings', 'Bookings'], ['/customers', 'users', 'Customers']]],
  ['Business', [['/finance', 'card', 'Finance'], ['/discounts', 'tag', 'Discounts'], ['/corporate', 'building', 'Corporate']]],
  ['System', [['/access', 'key', 'Access control'], ['/notifications', 'mail', 'Notifications'], ['/messages', 'bell', 'Messages'], ['/settings', 'settings', 'Settings']]],
];
function renderSide(path) {
  side.innerHTML = `<div class="brand"><a href="#/" class="brand-logo" aria-label="PRIVORA"><img src="/assets/img/logo-mark.webp" class="mark" style="height:28px" alt=""><img src="/assets/img/logo-word.webp" class="word" style="height:12px" alt="PRIVORA"></a><div class="tiny">ADMINISTRATION</div></div>
    ${NAV.map(([g, items]) => `<div class="nav-group">${g}</div>${items.map(([p, ic, l]) => `<a class="nav-item ${(p === '/' ? path === '/' : path.startsWith(p)) ? 'active' : ''}" href="#${p}">${icon(ic, 18)}${l}</a>`).join('')}`).join('')}
    <div class="side-foot"><a class="nav-item" href="/app/">${icon('phone', 18)}Customer app</a><a class="nav-item" href="/" target="_blank">${icon('home', 18)}Website</a>
    <button class="nav-item" id="logout" style="width:100%;background:none;border:0;cursor:pointer">${icon('logout', 18)}Log out</button></div>`;
  $('#logout').onclick = async () => { await api('POST', '/api/auth/logout'); location.reload(); };
  side.classList.remove('open');
}
function header(title, actions = '') {
  head.innerHTML = `<div class="row"><button class="icon-btn menu-btn" id="mb">${icon('menu', 18)}</button><h1>${esc(title)}</h1></div><div class="row wrap" style="gap:10px">${actions}</div>`;
  $('#mb').onclick = () => side.classList.toggle('open');
}
const load = () => { view.innerHTML = '<div class="grid grid-4">' + '<div class="skeleton" style="height:120px"></div>'.repeat(4) + '</div><div class="skeleton" style="height:300px;margin-top:16px"></div>'; };
const stat = (label, value, sub = '') => `<div class="card stat"><div class="label">${label}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
const sampleBadge = (x) => (x ? '<span class="badge" title="Sample data">Sample</span>' : '');
const statusB = (s) => `<span class="badge ${({ confirmed: 'badge-ok', succeeded: 'badge-ok', paid: 'badge-ok', active: 'badge-ok', granted: 'badge-ok', sent: 'badge-ok', pending: 'badge-gold', open: 'badge-gold', invited: 'badge-gold', partially_refunded: 'badge-gold', logged: 'badge-gold', scheduled: 'badge-gold', cancelled: 'badge-err', failed: 'badge-err', suspended: 'badge-err', revoked: 'badge-err', denied: 'badge-err', refunded: '' })[s] || ''}">${esc(String(s).replace('_', ' '))}</span>`;
const typeB = (t) => (t === 'private' ? '<span class="badge badge-gold">Private</span>' : t === 'shared' ? '<span class="badge">Open</span>' : '<span class="badge">Blocked</span>');
const nlNum = (n, d = 1) => Number(n || 0).toLocaleString('nl-BE', { maximumFractionDigits: d });
/** Goals panel: revenue excl. VAT per week and per month against the owner's four steps, with history. */
const RATING_CLS = { excellent: 'rt-excellent', good: 'rt-good', pay: 'rt-pay', loan: 'rt-loan', breakeven: 'rt-breakeven', below: 'rt-below', bad: 'rt-bad' };
const ratingB = (r, running) => (running ? `<span class="rt rt-running" title="Tot nu toe: ${r.label}">Loopt nog</span>` : `<span class="rt ${RATING_CLS[r.key]}">${r.label}</span>`);
const e0 = (c) => eur(Math.round(c / 100) * 100, { round: true });
const range = (w) => `${fmt.dom(dateNoon(w.start))} – ${fmt.dayShort(dateNoon(w.end)).replace(/^\S+\s/, '')}`;
const monthName = (m) => new Intl.DateTimeFormat('nl-BE', { month: 'long', year: 'numeric', timeZone: 'Europe/Brussels' }).format(dateNoon(m.start));
function miniTrack(value, steps, unit) {
  const top = steps[steps.length - 1][unit];
  const pos = (c) => `${Math.max(0, Math.min(100, (c / top) * 100))}%`;
  return `<div class="mini-track"><i style="width:${pos(value)}"></i>${steps.map((x) => `<span style="left:${pos(x[unit])}" class="${value >= x[unit] ? 'hit' : ''}"></span>`).join('')}</div>`;
}
function goalsPanel(G) {
  return `<div class="card goals" style="margin-bottom:16px" id="goals">
    <div class="card-head"><span class="panel-title">Omzet &amp; doelen <span class="muted" style="letter-spacing:.08em">· excl. btw</span></span><a href="#/settings" class="small gold">Doelen instellen</a></div>
    <div id="goalWeek"></div>
    <div class="goals-hist">
      <div><div class="goals-eyebrow">Weken</div><div class="hist-list" id="weekList">${G.weeks.slice().reverse().map((w) => {
        const i = G.weeks.indexOf(w);
        return `<button class="hist-row" data-w="${i}"><span class="hist-when">${w.current ? 'Deze week' : range(w)}</span>${miniTrack(w.net_cents, G.steps, 'week_cents')}<span class="hist-amt">${e0(w.net_cents)}</span>${ratingB(w.rating, w.current)}</button>`;
      }).join('')}</div></div>
      <div><div class="goals-eyebrow">Maanden</div><div class="hist-list" id="monthList">${G.months.slice().reverse().map((m) => `<button class="hist-row" data-m="${G.months.indexOf(m)}"><span class="hist-when"><span style="text-transform:capitalize">${monthName(m)}</span></span>${miniTrack(m.net_cents, G.steps, 'month_cents')}<span class="hist-amt">${e0(m.net_cents)}</span>${ratingB(m.rating, m.current)}</button>`).join('')}</div>
        <div class="rt-legend">
          ${[['excellent', 'Uitstekend', `≥ ${G.steps[3].label}`], ['good', 'Goed', `≥ ${G.steps[2].label}`], ['pay', 'Loon verdiend', `≥ ${e0(G.steps[1].month_cents)}`], ['breakeven', 'Break-even', `≥ ${e0(G.steps[0].month_cents)}`], ['below', 'Onder break-even', `≥ ${e0(G.bad.month_cents)}`], ['bad', 'Slecht', `< ${e0(G.bad.month_cents)}`]].map(([k, l, t]) => `<div><span class="rt ${RATING_CLS[k]}">${l}</span><span class="muted tiny">${t} per maand</span></div>`).join('')}
        </div></div>
    </div>
    <p class="muted tiny" style="margin:16px 0 0">Zelfde cijfer als Opbrengst bovenaan: alles excl. btw (de btw is niet van jou; inkomstenbelasting op de winst zit er niet in). Privéboekingen tellen op de dag van de sessie, na kortingen en terugbetalingen. Een bedrijf telt elke maand voor zijn volle pakketprijs. Kosten per week = maandbedrag × 12 ÷ 52. Uren per dag in geld: uren × ${eur(G.price_ex_vat_cents)} excl. btw × ${G.settings.open_days_per_week} dagen per week (${G.settings.open_days_per_month} per maand).</p>
  </div>`;
}
let goalKind = 'week'; let goalSched = null;
/** Detail of one week or one month: amount, rating, the four steps on a track, achieved / not achieved per step. */
function drawGoalPeriod(G, kind, i) {
  const el = $('#goalWeek'); if (!el) return;
  goalKind = kind;
  const list = kind === 'week' ? G.weeks : G.months; const unit = kind === 'week' ? 'week_cents' : 'month_cents';
  const per = kind === 'week' ? 'per week' : 'per maand';
  const w = list[i]; const S = G.steps; const top = S[S.length - 1][unit];
  const pos = (c) => `${Math.max(0, Math.min(100, (c / top) * 100))}%`;
  const v = w.net_cents; const next = S.find((x) => v < x[unit]);
  const title = kind === 'week' ? range(w) : `<span style="text-transform:capitalize">${monthName(w)}</span>`;
  const label = w.current ? (kind === 'week' ? 'Deze week' : 'Deze maand') : (kind === 'week' ? 'Week' : 'Maand');
  const thisPer = kind === 'week' ? 'deze week' : 'deze maand';
  // hours: a step in hours per open day, and what is still missing spread over the days left
  const hp = G.price_ex_vat_cents || 1; const openDays = kind === 'week' ? G.settings.open_days_per_week : G.settings.open_days_per_month;
  const h1 = (n) => nlNum(Math.round(n * 10) / 10);
  const perDay = (x) => x[unit] / hp / openDays;
  const left = w.days_left || 0;
  const extra = (x) => { const miss = Math.max(0, x[unit] - v) / hp; return { hours: miss, day: left ? miss / left : 0 }; };
  // On schedule? Per step: the hours per day it asks, what the days before today should have brought, what they did
  // bring (revenue ÷ price excl. VAT, packages included), and so what is still to book today, backlog included.
  const SC = w.schedule;
  const sched = (x) => {
    if (!SC) return null;
    const T = perDay(x); const cap = x[unit] / hp;
    const doneBefore = SC.before_cents / hp; const doneToday = SC.today_cents / hp;
    const planBefore = Math.min(cap, T * SC.days_before); const planToday = Math.min(cap, T * (SC.days_before + 1));
    return { x, T, doneToday, back: planBefore - doneBefore, todayNeed: Math.max(0, planToday - doneBefore - doneToday),
      planToday, doneTotal: doneBefore + doneToday, periodLeft: Math.max(0, x[unit] - v) / hp };
  };
  const schedStep = () => S.find((x) => x.key === goalSched) || next || S[S.length - 1];
  const schedBox = (r) => `<div class="goals-next sched">
      <div class="row between" style="gap:8px;flex-wrap:wrap"><span>Op schema voor <b>${r.x.label}</b></span>
        <span class="sched-pick">${S.map((x) => `<button type="button" data-sk="${x.key}" class="${x.key === r.x.key ? 'on' : ''}">${x.key === 'base' ? 'Break-even' : x.key === 'salary' ? 'Loon' : x.label.replace(' uur per dag', ' u')}</button>`).join('')}</span></div>
      <div class="sched-rows">
        <div><span>Doel per dag</span><b>${h1(r.T)} u</b></div>
        <div><span>Vorige dagen ${thisPer}</span><b class="${r.back > 0.05 ? 'neg' : 'pos'}">${r.back > 0.05 ? `${h1(r.back)} u achter` : r.back < -0.05 ? `${h1(-r.back)} u voor` : 'op schema'}</b></div>
        <div><span>Vandaag al geboekt</span><b>${h1(r.doneToday)} u</b></div>
      </div>
      <div class="sched-today">${r.todayNeed > 0.05 ? `Vandaag nog <b>${h1(r.todayNeed)} u</b> boeken om terug op schema te zitten` : `${icon('check', 14)} Vandaag op schema`}</div>
      <div class="muted tiny">Schema t/m vandaag ${h1(r.planToday)} u · gehaald ${h1(r.doneTotal)} u · ${r.periodLeft > 0.05 ? `nog ${h1(r.periodLeft)} u bij te verkopen ${thisPer} (${e0(r.x[unit] - v)})` : `doel ${thisPer} al verkocht`}</div>
    </div>`;
  const lbl = (x) => `<div class="gl ${v >= x[unit] ? 'hit' : ''} ${x.key === 'ultimate' ? 'gl-end' : ''}" style="left:${pos(x[unit])}"><b>${e0(x[unit])}</b><span>${x.label}${x.key === 'base' || x.key === 'salary' ? ` · ${h1(perDay(x))} u/dag` : ''}</span></div>`;
  el.innerHTML = `<div class="period-toggle" role="tablist"><button data-k="week" class="${kind === 'week' ? 'on' : ''}">Week</button><button data-k="month" class="${kind === 'month' ? 'on' : ''}">Maand</button></div>
    <div class="goals-top">
    <div class="goals-now">
      <div class="week-nav"><button class="icon-btn" id="wPrev" ${i === 0 ? 'disabled' : ''} aria-label="Vorige">${icon('back', 16)}</button>
        <div><div class="goals-eyebrow">${label}</div><div class="week-range">${title}</div></div>
        <button class="icon-btn" id="wNext" ${w.current ? 'disabled' : ''} aria-label="Volgende" style="transform:scaleX(-1)">${icon('back', 16)}</button></div>
      <div class="goals-big"><span class="display">${e0(v)}</span>${ratingB(w.rating, w.current)}</div>
      <div class="muted small">omzet excl. btw · ${e0(w.gross_cents)} incl. btw · ${nlNum(w.hours)} u verhuurd</div>
      ${w.current && w.schedule ? schedBox(sched(schedStep())) : ''}
    </div>
    <div class="goals-scale">
      <div class="goals-labels">${S.filter((x, k) => k % 2 === 0).map(lbl).join('')}</div>
      <div class="goals-track"><i class="fill-done" style="width:${pos(v)}"></i>${(() => {
        // in the bar: where you are now as an average per day, and right after it what to aim for in the days left
        const nowH = v / hp / openDays; const inside = v / top > 0.32;
        const now = `${w.current ? 'Nu ' : ''}gemiddeld <b>${h1(nowH)} u/dag</b>`;
        const e = next && w.current ? extra(next) : null;
        const aim = e ? `→ streef naar <b>${h1(perDay(next))} u/dag</b> · nog <b>+${h1(e.day)} u/dag</b> de komende ${left} ${left === 1 ? 'dag' : 'dagen'}` : '';
        // fill wide enough: "now" inside the gold, the aim right after it; otherwise both together right after the fill
        return inside ? `<span class="gt-now in" style="right:calc(100% - ${pos(v)} + 10px)">${now}</span>${aim ? `<span class="gt-aim" style="left:calc(${pos(v)} + 10px);max-width:calc(100% - ${pos(v)} - 20px)">${aim}</span>` : ''}`
          : `<span class="gt-aim" style="left:calc(${pos(v)} + 10px);max-width:calc(100% - ${pos(v)} - 20px)"><span class="gt-now-o">${now}</span>${aim ? ` ${aim}` : ''}</span>`;
      })()}${S.map((x) => `<span class="mk ${v >= x[unit] ? 'hit' : ''}" style="left:${pos(x[unit])}"></span>`).join('')}</div>
      <div class="goals-labels below">${S.filter((x, k) => k % 2 === 1).map(lbl).join('')}</div>
      <div class="goals-axis"><span>€ 0</span><span>${per}, excl. btw</span></div>
    </div></div>
    <div class="goal-tiles">${S.map((x, k) => {
      const ok = v >= x[unit]; const p = Math.min(1, v / x[unit]);
      const other = kind === 'week' ? `${e0(x.month_cents)} per maand` : `${e0(x.week_cents)} per week`;
      return `<div class="goal-tile ${ok ? 'ok' : w.current ? '' : 'miss'}">
        <div class="row between"><span class="goal-name">${k + 1}. ${x.label}</span>${ok ? `<span class="badge badge-ok">${icon('check', 12)} Gehaald</span>` : w.current ? `<span class="muted tiny">${Math.round(p * 100)}%</span>` : '<span class="badge badge-err">Niet gehaald</span>'}</div>
        <div class="goal-need"><b>${e0(x[unit])}</b> <span class="muted">${per}</span></div>
        <div class="goal-hpd">${h1(perDay(x))} u per dag <span class="muted">gemiddeld</span></div>
        <div class="goal-bar"><i style="width:${p * 100}%"></i></div>
        <div class="muted tiny">${other} · ${x.salary_cents ? `${e0(x.salary_cents)} ${x.sub}` : x.sub}</div>
        ${!ok && w.current ? (() => { const e = extra(x); return `<div class="goal-left"><div class="tiny">Nog ${e0(x[unit] - v)} ${thisPer} = ${h1(e.hours)} u</div><div class="goal-left-d"><b>+${h1(e.day)} u per dag</b> <span class="muted tiny">de komende ${left} ${left === 1 ? 'dag' : 'dagen'}</span></div>${(() => { const r = sched(x); return r ? `<div class="tiny goal-sched">${r.back > 0.05 ? `<span class="neg">${h1(r.back)} u achter</span>` : r.back < -0.05 ? `<span class="pos">${h1(-r.back)} u voor</span>` : 'op schema'} · vandaag nog ${h1(r.todayNeed)} u</div>` : ''; })()}</div>`; })() : ''}</div>`;
    }).join('')}</div>`;
  el.querySelectorAll('[data-sk]').forEach((btn) => btn.onclick = () => { goalSched = btn.dataset.sk; drawGoalPeriod(G, kind, i); });
  $('#wPrev').onclick = () => drawGoalPeriod(G, kind, i - 1);
  $('#wNext').onclick = () => drawGoalPeriod(G, kind, i + 1);
  el.querySelectorAll('.period-toggle button').forEach((b) => b.onclick = () => { const k = b.dataset.k; drawGoalPeriod(G, k, (k === 'week' ? G.weeks : G.months).length - 1); });
  document.querySelectorAll('#weekList .hist-row').forEach((b) => b.classList.toggle('sel', kind === 'week' && +b.dataset.w === i));
  document.querySelectorAll('#monthList .hist-row').forEach((b) => b.classList.toggle('sel', kind === 'month' && +b.dataset.m === i));
}
/** Earnings excl. VAT: private bookings + fixed company hours (all booked and planned sessions on their day), per day, week or month, against the goals. */
const EG_KINDS = [['day', 'Dag'], ['week', 'Week'], ['month', 'Maand']];
function egLabel(v) {
  if (v.kind === 'day') return fmt.day(dateNoon(v.from));
  if (v.kind === 'week') return `Week ${fmt.dom(dateNoon(v.from))} – ${fmt.dom(dateNoon(v.to))} ${MONTHS_NL[+v.to.slice(5, 7) - 1].slice(0, 3)}`;
  const n = MONTHS_NL[+v.from.slice(5, 7) - 1]; return `${n[0].toUpperCase()}${n.slice(1)} ${v.from.slice(0, 4)}`;
}
function egChart(v) {
  if (v.kind === 'day') return '';
  const W = 1000; const H = 190; const padB = 22; const n = v.days.length; const bw = W / n;
  const tot = (d) => d.private_net_cents + d.company_net_cents;
  const dayGoal = v.steps.find((x) => x.key === 'target');
  const perDay = dayGoal ? dayGoal.cents / (v.kind === 'month' ? Math.max(1, v.days.length) : 7) : 0;
  const max = Math.max(1, perDay * 1.15, ...v.days.map(tot));
  const y = (c) => (H - padB) * (1 - c / max);
  const today = todayStr();
  const bars = v.days.map((d, i) => {
    const x = i * bw + bw * 0.18; const w = bw * 0.64;
    let top = H - padB; const seg = (c, cls) => { if (!c) return ''; const h = (H - padB) - y(c); top -= h; return `<rect x="${x}" y="${top}" width="${w}" height="${Math.max(h - 1, 1)}" rx="2" class="${cls}"/>`; };
    const parts = seg(d.private_net_cents, 'eg-priv') + seg(d.company_net_cents, 'eg-comp');
    const tip = `${fmt.dayShort(dateNoon(d.date))}: privé ${eur(d.private_net_cents)} (${nlNum(d.private_hours)} u) · bedrijven ${eur(d.company_net_cents)} (${nlNum(d.company_hours)} u) · totaal ${eur(tot(d))}`;
    const lbl = v.kind === 'week' ? fmt.dayShort(dateNoon(d.date)).split(' ')[0] : (i % 2 === 0 || n <= 16 ? +d.date.slice(8) : '');
    return `<g><title>${esc(tip)}</title><rect x="${i * bw}" y="0" width="${bw}" height="${H - padB}" fill="transparent"/>${parts}<text x="${i * bw + bw / 2}" y="${H - 6}" text-anchor="middle" class="eg-ax ${d.date === today ? 'eg-today' : ''}">${lbl}</text></g>`;
  }).join('');
  const goalLine = perDay ? `<line x1="0" x2="${W}" y1="${y(perDay)}" y2="${y(perDay)}" class="eg-goal"/><text x="${W - 4}" y="${y(perDay) - 5}" text-anchor="end" class="eg-ax">doel ${esc(dayGoal.label)} · ${eur(perDay, { round: true })}/dag</text>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" class="eg-chart" preserveAspectRatio="none" role="img" aria-label="Opbrengst per dag">${bars}${goalLine}</svg>`;
}
/**
 * Occupancy (bezetting) against the goal: booked + planned hours ÷ open hours, as a bar with the break-even and the
 * goal marked, a clear status (under / on / over goal) and, for a week or month, one cell per day.
 */
const OCC_STATE = {
  bad: ['▼', 'Onder break-even'], below: ['▼', 'Onder doel'], on: ['●', 'Op doel'], over: ['▲', 'Boven doel'],
};
const occState = (pct, be, goal) => (pct < be ? 'bad' : pct < goal * 0.95 ? 'below' : pct <= goal * 1.05 ? 'on' : 'over');
function occBar(v) {
  const O = v.occupancy; if (!O || !O.open_hours) return '';
  const st = (k) => O.steps.find((x) => x.key === k);
  const be = st('base'); const goal = st('target'); const top = st('ultimate');
  const state = O.net_cents < be.cents ? 'bad' : O.net_cents < goal.cents * 0.95 ? 'below' : O.net_cents <= goal.cents * 1.05 ? 'on' : 'over';
  const max = Math.max(top.pct * 1.12, O.pct * 1.06, 1);
  const x = (p) => `${Math.min(100, (p / max) * 100)}%`;
  const ofGoal = goal.cents ? Math.round((O.net_cents / goal.cents) * 100) : 0;
  const diffH = Math.round((O.booked_hours - goal.hours) * 10) / 10;
  const msg = state === 'bad' ? `Nog ${nlNum(Math.round((be.hours - O.booked_hours) * 10) / 10)} u om uit de kosten te geraken`
    : state === 'below' ? `Uit de kosten · nog ${nlNum(-diffH)} u tot je doel`
    : state === 'on' ? 'Precies op koers' : `${nlNum(diffH)} u meer dan je doel`;
  const perDay = O.open_hours / v.days.length;
  const cells = v.kind === 'day' ? '' : `<div class="occ2-days">${v.days.map((d) => {
    const h = Math.round((d.private_hours + d.company_hours) * 10) / 10; const p = perDay ? (h / perDay) * 100 : 0; const s = d.future && !d.private_hours ? 'none' : d.state;
    return `<i class="occ2-c s-${s} ${d.future ? 'fut' : ''}" title="${fmt.day(dateNoon(d.date))} · ${eur(d.net_cents)} excl. btw · ${nlNum(h)} u · ${nlNum(Math.round(p * 10) / 10)}% · ${s === 'none' ? 'nog niets geboekt' : OCC_STATE[s][1]}"><b>${Number(d.date.slice(8))}</b></i>`;
  }).join('')}</div><div class="occ2-legend">${['bad', 'below', 'on', 'over'].map((k) => `<span><i class="occ2-c s-${k}"></i>${OCC_STATE[k][1]}</span>`).join('')}<span class="muted">per dag · lichter = nog te komen, grijs = nog geen privéboeking</span></div>`;
  return `<div class="occ2 s-${state}">
    <div class="occ2-top">
      <div><div class="muted tiny eyebrow">Bezetting</div><div class="display occ2-big">${nlNum(O.pct)}<small>%</small></div><div class="muted tiny">${nlNum(O.booked_hours)} u van ${nlNum(O.open_hours)} u open</div></div>
      <div class="occ2-status"><span class="occ2-pill s-${state}">${OCC_STATE[state][0]} ${OCC_STATE[state][1]}</span><div class="small" style="margin-top:8px">${msg}</div></div>
      <div class="occ2-of"><div class="muted tiny eyebrow">Van je doel</div><div class="display">${ofGoal}<small>%</small></div><div class="muted tiny">doel ${nlNum(goal.pct)}% · ${esc(goal.label)}</div></div>
    </div>
    <div class="occ2-track">
      <i class="occ2-band b-bad" style="left:0;width:${x(be.pct)}"></i>
      <i class="occ2-band b-below" style="left:${x(be.pct)};width:calc(${x(goal.pct)} - ${x(be.pct)})"></i>
      <i class="occ2-band b-good" style="left:${x(goal.pct)};width:calc(${x(top.pct)} - ${x(goal.pct)})"></i>
      <i class="occ2-band b-top" style="left:${x(top.pct)};right:0"></i>
      <i class="occ2-fill s-${state}" style="width:${x(Math.max(O.pct, 0.4))}"></i>
      ${[[be, 'Break-even', 'up'], [goal, 'Doel', 'up goal'], [st('salary'), 'Loon', 'down'], [top, top.label, 'down']].map(([m, l, c]) => `<span class="occ2-m ${c}" style="left:${x(m.pct)}"><em>${esc(l)} ${nlNum(m.pct)}%</em></span>`).join('')}
    </div>
    ${cells}
  </div>`;
}
function drawEarnings(v) {
  const el = $('#earn'); if (!el) return;
  const T = v.totals; const P = T.private; const C = T.company;
  const steps = v.steps; const top = Math.max(steps[steps.length - 1].cents, T.net_cents) * 1.04;
  const pc = (c) => `${Math.min(100, (c / top) * 100)}%`;
  const reached = steps.filter((x) => T.net_cents >= x.cents); const next = steps.find((x) => T.net_cents < x.cents);
  const shift = (d) => { const f = v.kind === 'day' ? addDays(v.from, d) : v.kind === 'week' ? addDays(v.from, 7 * d) : (() => { let y = +v.from.slice(0, 4); let m = +v.from.slice(5, 7) + d; if (m < 1) { m = 12; y--; } if (m > 12) { m = 1; y++; } return `${y}-${String(m).padStart(2, '0')}-01`; })(); return f; };
  const kindTxt = { day: 'vandaag', week: 'deze week', month: 'deze maand' }[v.kind];
  el.innerHTML = `<div class="card-head" style="flex-wrap:wrap;gap:10px"><span class="panel-title">Opbrengst · excl. btw</span>
      <div class="row" style="gap:8px;flex-wrap:wrap"><div class="period-toggle" style="margin:0">${EG_KINDS.map(([k, l]) => `<button data-ek="${k}" class="${k === v.kind ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button class="icon-btn" data-es="-1" aria-label="Vorige">${icon('back', 14)}</button><span class="small" style="min-width:170px;text-align:center">${egLabel(v)}${v.current ? ' <span class="muted">(loopt)</span>' : ''}</span><button class="icon-btn" data-es="1" aria-label="Volgende">${icon('arrow', 14)}</button></div></div>
    <div class="eg-tiles">
      <div class="eg-tile"><div class="muted tiny eyebrow"><i class="eg-dot eg-priv"></i>Privéboekingen</div><div class="display">${eur(P.net_cents, { round: true })}</div><div class="muted tiny">${nlNum(P.hours)} u geboekt · btw ${eur(P.vat_cents)}</div></div>
      <div class="eg-tile"><div class="muted tiny eyebrow"><i class="eg-dot eg-comp"></i>Bedrijven</div><div class="display">${eur(C.net_cents, { round: true })}</div><div class="muted tiny">${C.companies || 0} ${C.companies === 1 ? 'pakket' : 'pakketten'} · ${nlNum(Math.round(C.hours * 10) / 10)} u${C.unplanned_hours ? ` (${nlNum(Math.round(C.unplanned_hours * 10) / 10)} u nog in te plannen)` : ' ingepland'} · btw ${eur(C.vat_cents)}</div></div>
      <div class="eg-tile total"><div class="muted tiny eyebrow">Totaal</div><div class="display gold">${eur(T.net_cents, { round: true })}</div><div class="muted tiny">${nlNum(Math.round((P.hours + C.hours) * 10) / 10)} u geboekt en verkocht · btw apart: ${eur(T.vat_cents)}</div></div>
    </div>
    <div class="eg-goalbox ${(() => { for (let i = 1; i < steps.length; i++) if ((steps[i].cents - steps[i - 1].cents) / top < 0.14) return 'has-low'; return ''; })()}"><div class="row between small" style="margin-bottom:8px;flex-wrap:wrap;gap:6px"><span>${reached.length ? `✓ <b style="font-weight:500">${esc(reached[reached.length - 1].label)}</b> behaald ${kindTxt}` : `Nog geen doel behaald ${kindTxt}`}</span>
      <span class="muted">${next ? `nog ${eur(next.cents - T.net_cents, { round: true })} tot ${esc(next.label)}` : 'alle doelen behaald'}</span></div>
      <div class="eg-track"><i class="eg-fill" style="width:${pc(T.net_cents)}"></i>${(() => { let low = false; return steps.map((x, i) => { low = i > 0 && (x.cents - steps[i - 1].cents) / top < 0.14 ? !low : false; return `<span class="eg-mark ${T.net_cents >= x.cents ? 'hit' : ''} ${low ? 'low' : ''}" style="left:${pc(x.cents)}"><b>${esc(x.label)}</b><em>${eur(x.cents, { round: true })}</em></span>`; }).join(''); })()}</div></div>
    ${occBar(v)}
    ${egChart(v)}
    <div class="wc-legend" style="margin:8px 0 0"><span><i class="lg eg-priv"></i>Privé</span><span><i class="lg eg-comp"></i>Bedrijven (vaste uren)</span>${v.kind !== 'day' ? '<span class="muted">Ga met de muis over een dag voor de bedragen.</span>' : ''}</div>
    <p class="muted tiny" style="margin:10px 0 0">Alles wat geboekt of ingepland is, telt meteen mee op de dag van de sessie, ook als die dag nog moet komen. Een bedrijf met een pakket telt elke maand voor zijn volle pakketprijs excl. btw (per dag: pakketprijs ÷ dagen van de maand), betaald of niet (zie Betalingen bedrijven). Privéboekingen na terugbetalingen; een geannuleerde boeking valt er weer uit.</p>`;
  const load2 = async (kind, date) => { try { drawEarnings(await api('GET', `/api/admin/earnings?kind=${kind}&date=${date}`)); } catch (err) { toastErr(err); } };
  el.querySelectorAll('[data-ek]').forEach((b) => b.onclick = () => load2(b.dataset.ek, v.kind === 'day' && b.dataset.ek !== 'day' ? v.from : (v.current ? todayStr() : v.from)));
  el.querySelectorAll('[data-es]').forEach((b) => b.onclick = () => load2(v.kind, shift(+b.dataset.es)));
}
/** Income & VAT: individual vs company income, each incl. VAT = VAT to pay + income excl. VAT. */
const INC_KINDS = [['days', 'Dag'], ['weeks', 'Week'], ['months', 'Maand'], ['quarters', 'Kwartaal'], ['years', 'Jaar']];
const MONTHS_NL = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
function incLabel(kind, x) {
  if (kind === 'days') { const t = fmt.day(dateNoon(x.label)); return x.label === todayStr() ? `Vandaag · ${t}` : t; }
  if (kind === 'weeks') { const e = addDays(x.label, 6); return `Week ${fmt.dom(dateNoon(x.label))} – ${fmt.dom(dateNoon(e))} ${MONTHS_NL[Number(e.slice(5, 7)) - 1].slice(0, 3)}`; }
  if (kind === 'months') { const n = MONTHS_NL[Number(x.label.slice(5, 7)) - 1]; return `${n[0].toUpperCase()}${n.slice(1)} ${x.label.slice(0, 4)}`; }
  if (kind === 'quarters') return `${x.label.slice(-1)}e kwartaal ${x.label.slice(0, 4)}`;
  return x.label;
}
/** Companies in a period, per company: name + package (a 2nd invoice in the same period is its next period, billed in advance). */
function coLine(c) {
  const L = c.companies || [];
  if (!L.length) return 'geen pakketfacturen';
  const extra = (x) => (x.invoices > 1 ? ` (${x.invoices} facturen: ${x.periods.map((p) => p.split(' – ').map((d) => fmt.dom(dateNoon(d)) + ' ' + MONTHS_NL[Number(d.slice(5, 7)) - 1].slice(0, 3)).join(' – ')).join(' en ')})` : '');
  if (L.length <= 3) return L.map((x) => `${esc(x.name)} · ${esc(x.package)}${extra(x)}`).join(' · ');
  return `${L.length} bedrijven · ${c.packages.map((p) => `${p.n} × ${esc(p.name)}`).join(' · ')}`;
}
/** Copies each column header onto its cells (data-l), so on a phone every row can show as a card with labels. */
const labelCells = (head, rows) => { const L = [...head.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => m[1].replace(/"/g, '&quot;')); return rows.replace(/<tr>(.*?)<\/tr>/gs, (_, tr) => { let k = 0; return `<tr>${tr.replace(/<td/g, () => `<td data-l="${L[k++] || ''}"`)}</tr>`; }); };
/** Goals in the income panel: per step what this day / week / month should bring, measured against the month, with backlog or surplus. */
function incGoals(kind, x) {
  const G = x.goals; if (!G || !['days', 'weeks', 'months'].includes(kind)) return '';
  const hp = G.price_ex_vat_cents || 1; const u = (c) => `${nlNum(Math.round((Math.abs(c) / hp) * 10) / 10)} u`;
  const money = (c, sub = '') => `<span class="gm"><b>${eur(Math.abs(c), { round: true })}</b><small>${u(c)}${sub}</small></span>`;
  const tol = 50; // within 50 cents counts as exactly on schedule
  const back = (c) => (c > tol ? `<span class="g-neg">${money(c)}<em>achter</em></span>` : c < -tol ? `<span class="g-pos">${money(c)}<em>over</em></span>` : '<span class="muted">op schema</span>');
  const left = (c) => (c > tol ? `<span class="g-neg">${money(c)}<em>nog te halen</em></span>` : c < -tol ? `<span class="g-pos">${money(c)}<em>te veel</em></span>` : '<span class="g-pos">precies gehaald</span>');
  const monthName = fmt.month(dateNoon(`${G.month}-01`));
  const cur = x.current; const unitTxt = kind === 'days' ? (cur ? 'vandaag' : 'die dag') : kind === 'weeks' ? (cur ? 'deze week' : 'die week') : (cur ? 'deze maand' : 'die maand');
  const rest = (st) => (G.days_left ? (st.month_left_cents > tol ? `<span class="gm"><span>${eur(st.per_day_cents, { round: true })} <i>per dag</i> <small>${u(st.per_day_cents)}</small></span><span>${eur(st.per_week_cents, { round: true })} <i>per week</i> <small>${u(st.per_week_cents)}</small></span></span>` : '<span class="g-pos">maanddoel al binnen</span>') : '<span class="muted">maand voorbij</span>');
  const head = kind === 'months'
    ? `<th>Doel</th><th class="r">Maand</th><th class="r">Gehaald tot nu</th><th class="r">Zeker nog (pakketten)</th><th class="r">Nog te halen</th><th class="r">Rest van de maand</th>`
    : `<th>Doel</th><th class="r">Per dag</th><th class="r">${kind === 'days' ? 'Vorige dagen' : 'Vorige weken'}</th><th class="r">Doel ${unitTxt}</th><th class="r">Gehaald ${unitTxt}</th><th class="r">${cur ? 'Nog' : 'Resultaat'} ${unitTxt}</th><th class="r">Rest van de maand</th>`;
  const rows = G.steps.map((st) => kind === 'months'
    ? `<tr><td>${esc(st.label)}</td><td class="r">${money(st.month_cents)}</td><td class="r">${money(G.month_so_far_cents)}</td><td class="r">${money(G.packages_to_come_month_cents)}</td><td class="r">${left(st.month_left_cents)}</td><td class="r g-rest">${rest(st)}</td></tr>`
    : `<tr><td>${esc(st.label)}</td><td class="r">${money(st.day_cents)}</td><td class="r">${G.days_before ? back(st.carry_cents) : '<span class="muted">—</span>'}</td><td class="r">${money(Math.max(0, st.target_cents))}</td><td class="r">${money(G.period_cents + G.packages_to_come_cents)}</td><td class="r">${left(st.left_cents)}</td><td class="r g-rest">${rest(st)}</td></tr>`).join('');
  return `<div class="inc-goals"><div class="row between" style="flex-wrap:wrap;gap:8px"><span class="panel-title" style="font-size:12px">Doelen · ten opzichte van ${esc(monthName)}</span>
      <span class="muted tiny">${G.days_left ? `nog ${G.days_left} ${G.days_left === 1 ? 'dag' : 'dagen'} in de maand (incl. vandaag)` : ''}</span></div>
    <div class="table-wrap" style="border:0"><table class="table inc-goal-table"><thead><tr>${head}</tr></thead><tbody>${labelCells(head, rows)}</tbody></table></div>
    <p class="muted tiny" style="margin:8px 0 0">Excl. btw. Het maanddoel wordt verdeeld over de ${G.days_in_month} dagen van de maand. Wat de vorige ${kind === 'weeks' ? 'weken' : 'dagen'} te weinig brachten komt bij het doel ${unitTxt}; wat ze te veel brachten gaat ervan af. Bedrijfspakketten tellen per dag mee (pakketprijs ÷ dagen van de maand), ook de dagen die nog komen: dat geld is zeker. Uren = bedrag ÷ ${eur(hp)} (uurprijs excl. btw).</p></div>`;
}
function drawIncome(I, kind = 'months', i = I[kind].length - 1) {
  const el = $('#income'); if (!el) return;
  const list = I[kind]; const x = list[i];
  const row = (name, sub, v, cls = '') => `<tr class="${cls}"><td>${name}${sub ? `<div class="muted tiny">${sub}</div>` : ''}</td><td class="r num">${eur(v.gross_cents)}</td><td class="r num">${eur(v.vat_cents)}</td><td class="r num gold">${eur(v.net_cents)}</td></tr>`;
  el.innerHTML = `<div class="card-head" style="flex-wrap:wrap;gap:10px"><span class="panel-title">Binnengekomen &amp; btw</span>
      <div class="row" style="gap:8px;flex-wrap:wrap"><div class="period-toggle" style="margin:0">${INC_KINDS.map(([k, l]) => `<button data-ik="${k}" class="${k === kind ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button class="icon-btn" data-step="-1" ${i ? '' : 'disabled'} aria-label="Vorige">${icon('back', 14)}</button><span class="small" style="min-width:150px;text-align:center"><span>${incLabel(kind, x)}</span>${x.current ? ' <span class="muted">(loopt)</span>' : ''}</span><button class="icon-btn" data-step="1" ${i < list.length - 1 ? '' : 'disabled'} aria-label="Volgende">${icon('arrow', 14)}</button></div></div>
    <div class="grid grid-3" style="gap:12px;margin:6px 0 16px">
      <div class="inc-tile"><div class="muted tiny eyebrow">Binnengekomen (incl. btw)</div><div class="display">${eur(x.total.gross_cents, { round: true })}</div><div class="muted tiny">${nlNum(x.individual.hours + x.corporate.hours)} u verhuurd · ${x.individual.bookings} boekingen + ${x.corporate.companies.length} ${x.corporate.companies.length === 1 ? 'bedrijf' : 'bedrijven'}</div></div>
      <div class="inc-tile vat"><div class="muted tiny eyebrow">Naar de btw</div><div class="display">${eur(x.total.vat_cents, { round: true })}</div><div class="muted tiny">zet dit apart voor de btw-aangifte</div></div>
      <div class="inc-tile net"><div class="muted tiny eyebrow">Voor jou (excl. btw)</div><div class="display gold">${eur(x.total.net_cents, { round: true })}</div><div class="muted tiny">telt voor je doelen, vóór kosten</div></div>
    </div>
    <div class="table-wrap inc-table" style="border:0"><table class="table"><thead><tr><th></th><th class="r">Incl. btw</th><th class="r">Btw</th><th class="r">Excl. btw</th></tr></thead><tbody>
      ${row('Individueel', `${x.individual.bookings} ${x.individual.bookings === 1 ? 'boeking' : 'boekingen'} · ${nlNum(x.individual.hours)} u verhuurd${x.individual.bookings ? ` · gemiddeld ${eur(Math.round(x.individual.gross_cents / x.individual.bookings))} per boeking` : ''}`, x.individual)}
      ${row('Bedrijven', `${coLine(x.corporate)} · ${nlNum(Math.round(x.corporate.hours * 10) / 10)} u pakketuren${x.corporate.n ? ` · ${x.corporate.paid_gross_cents >= x.corporate.gross_cents ? 'alles betaald' : `${eur(x.corporate.paid_gross_cents)} al betaald`}` : ''}`, x.corporate)}
      ${row('<b style="font-weight:500">Totaal</b>', '', x.total, 'inc-total')}
    </tbody></table></div>
    ${incGoals(kind, x)}
    <p class="muted tiny" style="margin:10px 0 0">Boekingen op de dag van betaling, terugbetalingen eraf. Een bedrijf telt één keer per maand: met de factuur waarvan de periode vooral in die maand valt (ook als de volgende factuur al vooraf gemaakt is). In Financiën staan facturen op hun factuurdatum, zoals de btw-aangifte vraagt. Opwaarderingen van tegoed tellen pas mee als er mee geboekt wordt. Laat je btw-aangifte nakijken door je boekhouder.</p>`;
  el.querySelectorAll('[data-ik]').forEach((b) => b.onclick = () => drawIncome(I, b.dataset.ik));
  el.querySelectorAll('[data-step]').forEach((b) => b.onclick = () => drawIncome(I, kind, i + Number(b.dataset.step)));
}
/** Company payments: due on the last day of the month before the period; the owner confirms them after checking the bank. */
const payBadge = (i) => ({
  overdue: `<span class="badge badge-err">Te laat · ${i.days_late} d</span>`,
  open: `<span class="badge badge-gold">Open · ${i.days_left ? `nog ${i.days_left} d` : 'vandaag'}</span>`,
  paid_on_time: '<span class="badge badge-ok">Betaald op tijd</span>',
  paid_late: `<span class="badge badge-warn" style="color:#e8b46a;border-color:rgba(232,180,106,.45)">Betaald · ${i.days_late} d te laat</span>`,
  void: '<span class="badge">Vervallen</span>',
}[i.state] || '');
const payLine = (i) => `te betalen uiterlijk <b style="font-weight:500">${fmt.date(i.due_at)}</b>${i.paid_at ? ` · ontvangen ${fmt.date(i.paid_at)}` : ''}`;
function markPaid(inv, onDone) {
  sheet(`<form class="stack" id="mp" style="--gap:14px"><h3 class="h3">Betaling ontvangen</h3>
    <p class="muted small" style="margin:0">${esc(inv.company || '')} · factuur ${esc(inv.number)} · <b>${eur(inv.amount_cents)}</b><br>Te betalen uiterlijk ${fmt.date(inv.due_at)}.</p>
    <label class="field"><span>Datum waarop het geld op je rekening stond</span><input class="input" type="date" name="paid_on" value="${todayStr()}" max="${todayStr()}" required></label>
    <button class="btn btn-gold">Markeren als betaald</button></form>`, {
    onMount: (el, close) => { $('#mp', el).onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { const r = await api('POST', `/api/admin/corporate/invoices/${inv.id}/paid`, { paid_on: e.target.paid_on.value }); close(); toast(r.invoice.state === 'paid_late' ? `Betaald · ${r.invoice.days_late} dag(en) te laat` : 'Betaald op tijd'); onDone(); } catch (err) { toastErr(err); } }); }; },
  });
}
function paymentsPanel(P) {
  const row = (i, act) => `<div class="list-row"><div class="grow"><div><a href="#/corporate/${i.corporate_account_id}">${esc(i.company)}</a> <span class="muted small">· ${esc(i.number)}</span></div>
      <div class="muted tiny">periode ${fmt.date(i.period_start)} – ${fmt.date(i.period_end)} · ${payLine(i)}</div></div>
    <b class="num" style="font-weight:500">${eur(i.amount_cents)}</b>${payBadge(i)}${act && i.status === 'open' ? `<button class="btn btn-ghost btn-sm" data-paid="${i.id}">Betaald</button>` : ''}</div>`;
  return `<div class="card" style="margin-bottom:16px" id="payPanel"><div class="card-head"><span class="panel-title">Betalingen bedrijven</span><span class="small muted">te betalen uiterlijk de laatste dag van de vorige maand</span></div>
    ${P.overdue.length ? `<div class="small" style="color:#e88a8a;margin:4px 0 2px">Te laat (${P.overdue.length}) · ${eur(P.overdue.reduce((t, i) => t + i.amount_cents, 0))}</div><div class="list">${P.overdue.map((i) => row(i, true)).join('')}</div>` : '<div class="small" style="margin:4px 0 8px">✓ Geen achterstallige betalingen.</div>'}
    ${P.upcoming.length ? `<div class="small muted" style="margin:14px 0 2px">Binnenkort te betalen</div><div class="list">${P.upcoming.map((i) => row(i, true)).join('')}</div>` : ''}
    ${P.paid.length ? `<details style="margin-top:12px"><summary class="small muted" style="cursor:pointer">Recent ontvangen (${P.paid.length})</summary><div class="list">${P.paid.map((i) => row(i, false)).join('')}</div></details>` : ''}
    <p class="muted tiny" style="margin:10px 0 0">De factuur voor de volgende periode wordt 14 dagen voor de vervaldag automatisch gemaakt en gemaild. Is ze de dag na de vervaldag nog niet betaald, dan krijgt het bedrijf automatisch één herinnering. Controleer je rekening en klik <b>Betaald</b> met de datum waarop het geld binnenkwam.</p></div>`;
}
function initGoals(G) {
  drawGoalPeriod(G, 'week', G.weeks.length - 1);
  const jump = () => $('#goals').scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.querySelectorAll('#weekList .hist-row').forEach((b) => b.onclick = () => { drawGoalPeriod(G, 'week', +b.dataset.w); jump(); });
  document.querySelectorAll('#monthList .hist-row').forEach((b) => b.onclick = () => { drawGoalPeriod(G, 'month', +b.dataset.m); jump(); });
}
const pctf = (x) => `${Math.round(x * 100)}%`;
const hrs = (m) => `${(m / 60).toLocaleString('en', { maximumFractionDigits: 1 })} h`;

/** Single-series bar chart (SVG) with hover tooltips. Values are cents unless fmtV given. */
function barChart(el, data, { fmtV = (v) => eur(v, { round: true }), label = (d) => d.label, height = 220, refs = [], max: fixedMax, ticks: fixedTicks } = {}) {
  const W = Math.max(el.clientWidth || 600, 300); const H = height; const pad = { l: 56, r: refs.length ? 96 : 8, t: 10, b: 26 };
  const max = Math.max(1, ...data.map((d) => d.value));
  const nice = fixedMax || (() => { const p = 10 ** Math.floor(Math.log10(max)); return Math.ceil(max / p) * p; })();
  const iw = W - pad.l - pad.r; const ih = H - pad.t - pad.b;
  const bw = iw / data.length; const gap = Math.max(2, bw * 0.28);
  const ticks = fixedTicks || [0, 0.5, 1].map((f) => nice * f);
  const every = Math.ceil(data.length / 8);
  const bars = data.map((d, i) => {
    const h = (d.value / nice) * ih; const x = pad.l + i * bw + gap / 2; const w = bw - gap; const y = pad.t + ih - h; const r = Math.min(4, w / 2, h);
    const path = h > 0 ? `M${x},${pad.t + ih}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${pad.t + ih}Z` : '';
    return `<g data-i="${i}"><rect class="bar-hit" x="${pad.l + i * bw}" y="${pad.t}" width="${bw}" height="${ih}"/>${path ? `<path class="bar${d.ghost ? ' ghost' : ''}" d="${path}"/>` : ''}</g>`;
  }).join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Bar chart">
    <g class="grid">${ticks.map((t) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih - (t / nice) * ih}" y2="${pad.t + ih - (t / nice) * ih}"/>`).join('')}</g>
    <g class="axis">${ticks.map((t) => `<text x="${pad.l - 10}" y="${pad.t + ih - (t / nice) * ih + 4}" text-anchor="end">${fmtV(t)}</text>`).join('')}
    ${data.map((d, i) => (i % every === 0 ? `<text x="${pad.l + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(label(d))}</text>` : '')).join('')}</g>
    <line class="base" x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih}" y2="${pad.t + ih}"/>${bars}
    ${refs.map((rf) => { const y = pad.t + ih - (Math.min(rf.value, nice) / nice) * ih; return `<g class="ref ${rf.cls || ''}"><line x1="${pad.l}" x2="${W - pad.r + 6}" y1="${y}" y2="${y}"/><text x="${W - pad.r + 10}" y="${y + 4}">${esc(rf.label)}</text></g>`; }).join('')}</svg><div class="tip hidden"></div>`;
  const tip = el.querySelector('.tip');
  el.querySelectorAll('g[data-i]').forEach((g) => {
    g.onmouseenter = () => { const d = data[+g.dataset.i]; g.classList.add('hl'); tip.classList.remove('hidden'); tip.innerHTML = `<div class="muted">${esc(d.tipLabel || label(d))}</div><b>${fmtV(d.value)}</b>${d.extra ? `<div class="muted">${d.extra}</div>` : ''}`; const box = g.querySelector('.bar-hit').getBBox(); const sc = el.clientWidth / W; tip.style.left = `${(box.x + box.width / 2) * sc}px`; tip.style.top = `${(pad.t + ih - (d.value / nice) * ih) * sc}px`; };
    g.onmouseleave = () => { g.classList.remove('hl'); tip.classList.add('hidden'); };
  });
}

// ------------------------------------------------------------------ login
function loginScreen() {
  side.innerHTML = ''; side.style.display = 'none'; head.innerHTML = '';
  view.innerHTML = `<div style="max-width:400px;margin:12vh auto 0" class="fade-in"><img src="/assets/img/logo-full.webp" alt="PRIVORA" style="width:220px;display:block"><div class="eyebrow" style="margin-top:30px">Administration</div>
    <h1 class="display" style="font-size:46px;margin:12px 0 26px">Secure access.</h1>
    <form id="f" class="stack" style="--gap:14px"><label class="field"><span>Email</span><input class="input" name="email" type="email" required autocomplete="username"></label>
    <label class="field"><span>Password</span><input class="input" name="password" type="password" required autocomplete="current-password"></label><div class="form-error" id="err"></div>
    <button class="btn btn-gold btn-block btn-lg">Log in</button></form><p class="muted tiny" style="margin-top:20px">Only Privora administrators can access this area. All actions are logged.</p></div>`;
  $('#f').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => {
    try { const r = await api('POST', '/api/auth/login', formData(e.target)); if (!r.permissions.includes('admin.access')) { await api('POST', '/api/auth/logout'); throw new Error('This account is not an administrator.'); } location.reload(); }
    catch (err) { $('#err').textContent = err.message; }
  }); };
}

// ------------------------------------------------------------------ overview
async function overview() {
  header('Overview', `<a class="btn btn-gold btn-sm" href="#/bookings/new">${icon('plus', 16)} New booking</a>`);
  load();
  const o = await api('GET', '/api/admin/overview');
  const m = o.month_revenue;
  const warn = [];
  if (o.payments.provider !== 'stripe') warn.push(`Payments run in <b>${o.payments.provider === 'test' ? 'TEST MODE' : 'disabled'}</b> — configure <code>STRIPE_SECRET_KEY</code> and <code>STRIPE_WEBHOOK_SECRET</code> to accept real payments.`);
  else if (o.payments.mode === 'test') warn.push('Stripe is connected with <b>test keys</b>.');
  if (o.email === 'log') warn.push('Email delivery is not configured (SMTP). Emails are stored in Notifications instead of sent.');
  if (!o.access.hardware_connected) warn.push(`Door hardware not connected (${esc(o.access.label)}). Credentials are issued and validated, but no lock is programmed yet.`);
  if (o.company_payments.overdue.length) warn.push(`<b>${o.company_payments.overdue.length} bedrijfsfactuur/-facturen te laat</b> — ${o.company_payments.overdue.map((i) => esc(i.company)).join(', ')}. Zie Betalingen bedrijven hieronder.`);
  if (o.pending_refunds) warn.push(`${o.pending_refunds} refund(s) pending or failed — see Finance.`);
  view.innerHTML = `
    ${warn.length ? `<div class="notice notice-gold" style="margin-bottom:22px">${icon('info', 18)}<div class="stack" style="--gap:4px">${warn.map((w) => `<div>${w}</div>`).join('')}</div></div>` : ''}
    <div class="card" id="income" style="margin-bottom:16px"></div>
    <div class="card" id="earn" style="margin-bottom:16px"></div>
    ${goalsPanel(o.goals)}
    ${paymentsPanel(o.company_payments)}
    <div class="grid grid-4">
      ${stat("Today's bookings", o.todays_bookings.length, `${o.upcoming_count} upcoming in total`)}
      ${stat('Customers', o.customers, `+${o.new_customers_30d} in 30 days · ${o.corporate_clients} corporate clients`)}
      ${stat('Refunds this month', eur(m.refunds_cents, { round: true }), 'cancellations only')}
      ${stat('Open wallet balances', eur(o.wallet.outstanding_cents, { round: true }), `prepaid by customers · top-ups this month ${eur(o.wallet.topups_month.total)}`)}
    </div>
    <div class="grid" style="grid-template-columns:2fr 1fr;margin-top:16px">
      <div class="card"><div class="card-head"><span class="panel-title">Betalingen ontvangen · laatste 14 dagen (incl. btw)</span><a href="#/finance" class="small gold">Financiën</a></div><div class="chart" id="rev"></div></div>
      <div class="card"><div class="card-head"><span class="panel-title">Today</span><a href="#/calendar" class="small gold">Planner</a></div>
        ${o.todays_bookings.length ? `<div class="list">${o.todays_bookings.map((b) => `<a class="list-row" href="#/bookings/${b.id}"><div class="display" style="font-size:24px;width:64px">${fmt.time(b.start_at)}</div><div class="grow"><div class="small">${esc(b.host || '—')}</div><div class="muted tiny">${b.type === 'shared' ? `Open · ${b.participants}/${b.capacity}` : 'Private'}</div></div>${typeB(b.type)}</a>`).join('')}</div>` : '<div class="muted small">No bookings today.</div>'}</div>
    </div>
    <div class="grid grid-2" style="margin-top:16px">
      <div class="card"><div class="card-head"><span class="panel-title">Popular booking times · 90 days</span></div><div class="chart" id="hours"></div></div>
      <div class="card"><div class="card-head"><span class="panel-title">Totals</span></div>
        <div class="kv"><span>Total confirmed bookings</span><span>${o.total_bookings}</span></div>
        <div class="kv"><span>Betaald door klanten (maand, incl. btw)</span><span>${eur(m.individual_cents)}</span></div>
        <div class="kv"><span>Betaalde bedrijfsfacturen (maand, incl. btw)</span><span>${eur(m.corporate_cents)}</span></div>
        <div class="kv"><span>Refunds (month)</span><span>${eur(m.refunds_cents)}</span></div>
        <div class="kv"><span>Wallet top-ups (month)</span><span>${eur(o.wallet.topups_month.total)}</span></div>
        <div class="kv"><span>Open wallet balances (prepaid)</span><span>${eur(o.wallet.outstanding_cents)}</span></div>
        <div class="kv"><span>Unhandled messages</span><span>${o.unread_messages}</span></div></div>
    </div>`;
  drawEarnings(o.earnings);
  drawIncome(o.income);
  const allInv = [...o.company_payments.overdue, ...o.company_payments.upcoming];
  view.querySelectorAll('#payPanel [data-paid]').forEach((b) => b.onclick = () => markPaid(allInv.find((i) => i.id === +b.dataset.paid), overview));
  initGoals(o.goals);
  barChart($('#rev'), o.revenue_14d.map((d) => ({ label: fmt.dom(dateNoon(d.date)), tipLabel: fmt.day(dateNoon(d.date)), value: d.gross_cents, extra: `VAT ${eur(d.vat_cents)}` })));
  const hoursAll = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
  barChart($('#hours'), hoursAll.map((h) => ({ label: h, tipLabel: `${h}:00`, value: o.popular_hours.find((x) => x.hour === h)?.count || 0 })), { fmtV: (v) => String(Math.round(v)), height: 200 });
}

// ------------------------------------------------------------------ day planner
const hmM = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Package prices are stored incl. VAT; companies are shown prices excl. VAT. */
const exVat = (c) => Math.round((c * 10000) / 12100);
const pkgBase = (x) => (x.days_per_week && x.session_hours ? `${x.days_per_week} ${x.days_per_week === 1 ? 'dag' : 'dagen'} × ${nlNum(x.session_hours)} u per week` : `${nlNum(x.hours_per_week)} u per week`);
const pkgShape = (x) => pkgBase(x) + (x.package_discount_bp ? ` · ${nlNum(x.package_discount_bp / 100)}% korting` : '');
const tRange = (t, mins = 60) => { const m = (Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) + mins) % 1440; return `${t} – ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const WD = { mon: 'maandag', tue: 'dinsdag', wed: 'woensdag', thu: 'donderdag', fri: 'vrijdag', sat: 'zaterdag', sun: 'zondag' };
const companySelect = (companies, sel = '') => `<label class="field"><span>Voor wie</span><select class="input" name="corporate_account_id">
  <option value="">Iedereen — tijdslot geblokkeerd</option>${companies.map((c) => `<option value="${c.id}" ${String(sel) === String(c.id) ? 'selected' : ''}>Vaste sessie: ${esc(c.name)}</option>`).join('')}</select></label>
  <p class="muted tiny" style="margin:-4px 0 0">Vaste bedrijfssessie: het uur is voor dat bedrijf vastgelegd en niet boekbaar voor anderen. De werknemers zien hun vaste sessies in de app.</p>`;
/** Sheet: block one slot or a range of one day, for everyone or for one company. */
function blockSheet({ date, start, time, companies, onDone }) {
  sheet(`<h3 class="h3" style="font-size:26px;margin:0 0 6px">Tijdslot blokkeren</h3><p class="muted small" style="margin:0 0 16px">${fmt.day(dateNoon(date))}</p>
    <form class="stack" style="--gap:12px" id="bf">
      <div class="grid grid-2"><label class="field"><span>Van</span><input class="input" type="time" name="from" value="${time}" step="900" required></label>
        <label class="field"><span>Tot</span><input class="input" type="time" name="to" value="${String(Number(time.slice(0, 2)) + 1).padStart(2, '0')}${time.slice(2)}" step="900" required></label></div>
      ${companySelect(companies)}
      <label class="field"><span>Notitie (optioneel)</span><input class="input" name="notes" placeholder="bv. onderhoud, teamtraining…"></label>
      <div class="row" style="gap:10px"><button class="btn btn-gold">Blokkeren</button><button type="button" class="btn btn-ghost" data-close>Annuleren</button></div>
      <p class="muted tiny" style="margin:0">Wil je dit elke week? Gebruik <a class="gold" href="#/blocks">Vaste blokkeringen</a>.</p></form>`, {
    onMount: (el, close) => {
      el.querySelector('#bf').onsubmit = (e) => {
        e.preventDefault(); const d = formData(e.target);
        busy(e.submitter, async () => {
          try {
            const r = await api('POST', '/api/admin/block-range', { date, from: d.from, to: d.to, notes: d.notes, corporate_account_id: d.corporate_account_id || null });
            toast(`${r.blocked} tijdslot(s) geblokkeerd${r.skipped.length ? ` · ${r.skipped.length} overgeslagen (al geboekt: ${r.skipped.join(', ')})` : ''}`);
            close(); onDone();
          } catch (err) { toastErr(err); }
        });
      };
    },
  });
  void start;
}
const viewToggle = (v, date) => `<div class="period-toggle" style="margin:0"><a href="#/calendar?view=week&date=${date}" class="${v === 'week' ? 'on' : ''}">Week</a><a href="#/calendar?view=day&date=${date}" class="${v === 'day' ? 'on' : ''}">Dag</a></div>`;
const calendar = (_, q) => (q.view === 'day' ? dayPlanner(_, q) : weekCalendar(_, q));
/** Week calendar: days × hours. Click or drag over free hours to block them (for everyone or as a company's fixed session); select blocked hours to release them. */
async function weekCalendar(_, q) {
  const date = q.date || todayStr();
  header('Kalender', `${viewToggle('week', date)}<button class="icon-btn" id="prev" aria-label="Vorige week">${icon('back', 16)}</button><input type="date" class="input" id="d" value="${date}" style="height:42px;width:170px"><button class="icon-btn" id="next" aria-label="Volgende week">${icon('arrow', 16)}</button><a class="btn btn-ghost btn-sm" href="#/blocks">${icon('lock', 16)} Vaste blokkeringen</a><a class="btn btn-gold btn-sm" href="#/bookings/new?date=${date}">${icon('plus', 16)} New booking</a>`);
  $('#d').onchange = (e) => go(`/calendar?date=${e.target.value}`);
  $('#prev').onclick = () => go(`/calendar?date=${addDays(date, -7)}`); $('#next').onclick = () => go(`/calendar?date=${addDays(date, 7)}`);
  const r = await api('GET', `/api/admin/week?date=${date}`);
  const times = [...new Set(r.days.flatMap((d) => d.slots.map((s) => s.time)))].sort();
  const today = todayStr();
  const cellOf = (d, t) => d.slots.find((s) => s.time === t);
  const s0 = r.days.flatMap((d) => d.slots)[0]; const dur = s0 ? Math.round((s0.end_at - s0.start_at) / 60000) : 60;
  const cell = (d, t) => {
    if (d.closed) return '<div class="wc wc-closed"></div>';
    const s = cellOf(d, t); if (!s) return '<div class="wc wc-closed"></div>';
    const x = s.reservation;
    if (!x) return s.past ? '<div class="wc wc-past"></div>' : `<div class="wc wc-free" data-free="${s.start_at}" title="Vrij · klik of sleep om te selecteren"></div>`;
    // bookings per half hour: an hour can hold two bookings (e.g. 20:00–21:30 and 21:30–22:30), or a booking for part of it
    const rng = (y) => `${fmt.time(y.start_at)}–${fmt.time(y.end_at)}`;
    const part = (y) => y.start_at > s.start_at || y.end_at < s.end_at;
    if ((s.reservations || []).length > 1 || (x.type !== 'blocked' && part(x))) {
      return `<div class="wc wc-split">${(s.reservations || [x]).map((y) => `<a class="wc-mini wc-${y.type === 'blocked' ? (y.company ? 'company' : 'blocked') : y.type}" href="${y.type === 'blocked' ? (y.company ? `#/corporate/${y.corporate_account_id}/plan` : '#/blocks') : `#/bookings/${y.id}`}" title="${esc(y.host || y.company || y.reference)} · ${rng(y)}"><span>${y.type === 'shared' ? `Open ${y.participants}/${y.capacity}` : esc((y.company || y.host || 'Privé').split(' ')[0])}</span><small>${rng(y)}</small></a>`).join('')}</div>`;
    }
    if (x.type === 'blocked') {
      const lbl = x.company ? esc(x.company) : (x.notes && !['Blocked', 'Reserved for company'].includes(x.notes) ? esc(x.notes) : 'Geblokkeerd');
      if (x.company) return `<a class="wc wc-company ${s.past ? 'wc-pastx' : ''}" href="#/corporate/${x.corporate_account_id}/plan" title="Vaste uren ${esc(x.company)} · staat vast tot het bedrijf opzegt · klik om de vaste uren te wijzigen">${x.recurring_id ? '<i class="wc-rep">↻</i>' : ''}<span>${lbl}</span></a>`;
      return `<div class="wc wc-blocked ${s.past ? 'wc-pastx' : ''}" ${s.past ? '' : `data-blk="${x.id}"`} title="Geblokkeerd${x.notes ? ` · ${esc(x.notes)}` : ''}${x.recurring_id ? ' · vaste blokkering' : ''}">${x.recurring_id ? '<i class="wc-rep">↻</i>' : ''}<span>${lbl}</span></div>`;
    }
    return `<a class="wc wc-${x.type} ${s.past ? 'wc-pastx' : ''}" href="#/bookings/${x.id}" title="${esc(x.host || x.reference)}"><span>${x.type === 'shared' ? `Open ${x.participants}/${x.capacity}` : esc((x.host || 'Privé').split(' ')[0])}</span></a>`;
  };
  view.innerHTML = `<div class="wc-legend"><span><i class="lg wc-free"></i>Vrij</span><span><i class="lg wc-private"></i>Privé</span><span><i class="lg wc-shared"></i>Open sessie</span><span><i class="lg wc-blocked"></i>Geblokkeerd</span><span><i class="lg wc-company"></i>Vaste uren bedrijf (vast tot opzegging)</span><span class="muted">↻ = vaste blokkering · klik of sleep over vrije uren om te blokkeren</span></div>
    <div class="wc-wrap"><div class="wc-grid" style="grid-template-columns:96px repeat(7, minmax(92px, 1fr))">
      <div class="wc-h"></div>${r.days.map((d) => `<a class="wc-h ${d.date === today ? 'today' : ''}" href="#/calendar?view=day&date=${d.date}"><span>${fmt.dayShort(dateNoon(d.date)).split(' ')[0]}</span><b>${fmt.dom(dateNoon(d.date))}</b></a>`).join('')}
      ${times.map((t) => `<div class="wc-t">${tRange(t, dur)}</div>${r.days.map((d) => cell(d, t)).join('')}`).join('')}
    </div></div>
    <div class="wc-bar hidden" id="wcBar">
      <div class="grow"><b id="wcCount"></b><div class="muted tiny" id="wcSub"></div></div>
      <div class="row wrap" style="gap:10px" id="wcBlockCtl"><select class="input" id="wcFor" style="height:42px;min-width:240px"><option value="">Iedereen — geblokkeerd</option>${r.companies.map((c) => `<option value="${c.id}">Vaste sessie: ${esc(c.name)}</option>`).join('')}</select>
        <input class="input" id="wcNote" placeholder="Notitie (optioneel)" style="height:42px;width:200px"><button class="btn btn-gold btn-sm" id="wcBlock">${icon('lock', 14)} Blokkeren</button></div>
      <button class="btn btn-ghost btn-sm hidden" id="wcFree">Vrijgeven</button>
      <button class="btn btn-text small" id="wcClear">Wissen</button></div>`;
  const sel = new Set(); const selB = new Set();
  const bar = $('#wcBar');
  const refreshBar = () => {
    view.querySelectorAll('[data-free]').forEach((c) => c.classList.toggle('sel', sel.has(c.dataset.free)));
    view.querySelectorAll('[data-blk]').forEach((c) => c.classList.toggle('sel', selB.has(c.dataset.blk)));
    bar.classList.toggle('hidden', !sel.size && !selB.size);
    $('#wcBlockCtl').classList.toggle('hidden', !sel.size); $('#wcFree').classList.toggle('hidden', !selB.size);
    $('#wcCount').textContent = sel.size ? `${sel.size} vrij${sel.size === 1 ? ' uur' : 'e uren'} geselecteerd` : `${selB.size} geblokkeerd${selB.size === 1 ? ' uur' : 'e uren'} geselecteerd`;
    $('#wcSub').textContent = sel.size ? 'Kies voor wie en klik Blokkeren.' : 'Vrijgeven maakt ze weer boekbaar.';
    if (sel.size && selB.size) $('#wcSub').textContent += ` (${selB.size} geblokkeerd geselecteerd — eerst blokkeren of wissen)`;
  };
  // click / drag selection
  let drag = null;
  const toggle = (c, mode) => {
    const set = c.dataset.free ? sel : selB; const k = c.dataset.free || c.dataset.blk;
    if (mode === 'add') set.add(k); else set.delete(k);
  };
  view.querySelectorAll('[data-free],[data-blk]').forEach((c) => {
    c.addEventListener('pointerdown', (e) => { e.preventDefault(); const set = c.dataset.free ? sel : selB; drag = set.has(c.dataset.free || c.dataset.blk) ? 'remove' : 'add'; toggle(c, drag); refreshBar(); });
    c.addEventListener('pointerenter', () => { if (drag) { toggle(c, drag); refreshBar(); } });
  });
  const stop = () => { drag = null; };
  window.addEventListener('pointerup', stop, { once: false });
  $('#wcClear').onclick = () => { sel.clear(); selB.clear(); refreshBar(); };
  $('#wcBlock').onclick = (e) => busy(e.currentTarget, async () => {
    try {
      const res = await api('POST', '/api/admin/block-many', { start_ats: [...sel].map(Number), corporate_account_id: $('#wcFor').value || null, notes: $('#wcNote').value });
      toast(`${res.blocked} uur geblokkeerd${res.skipped.length ? ` · ${res.skipped.length} overgeslagen (intussen geboekt)` : ''}`); weekCalendar(_, q);
    } catch (err) { toastErr(err); }
  });
  $('#wcFree').onclick = (e) => busy(e.currentTarget, async () => {
    try { const res = await api('POST', '/api/admin/unblock-many', { ids: [...selB].map(Number) }); toast(`${res.freed} uur vrijgegeven`); weekCalendar(_, q); } catch (err) { toastErr(err); }
  });
}
async function dayPlanner(_, q) {
  const date = q.date || todayStr();
  header('Day planner', `${viewToggle('day', date)}<button class="icon-btn" id="prev">${icon('back', 16)}</button><input type="date" class="input" id="d" value="${date}" style="height:42px;width:170px"><button class="icon-btn" id="next">${icon('arrow', 16)}</button><a class="btn btn-ghost btn-sm" href="#/blocks">${icon('lock', 16)} Vaste blokkeringen</a><a class="btn btn-gold btn-sm" href="#/bookings/new?date=${date}">${icon('plus', 16)} New booking</a>`);
  $('#d').onchange = (e) => go(`/calendar?view=day&date=${e.target.value}`);
  $('#prev').onclick = () => go(`/calendar?view=day&date=${addDays(date, -1)}`); $('#next').onclick = () => go(`/calendar?view=day&date=${addDays(date, 1)}`);
  const r = await api('GET', `/api/admin/day?date=${date}`);
  const reload = () => dayPlanner(_, q);
  const free = r.slots.filter((s) => !s.reservation && !s.past);
  view.innerHTML = `<div class="row between" style="margin-bottom:16px"><div class="eyebrow">${fmt.day(dateNoon(date))}</div>${free.length ? `<button class="btn btn-ghost btn-sm" id="blockMany">${icon('lock', 14)} Meerdere uren blokkeren</button>` : ''}</div>${r.closed ? '<div class="empty">Closed on this day.</div>' : `<div class="day-grid">${r.slots.map((s) => {
    const x = s.reservation;
    if (x && x.type === 'blocked') {
      const label = x.company ? `Vaste sessie <b style="font-weight:500">${esc(x.company)}</b>` : '<b style="font-weight:500">Geblokkeerd</b>';
      const note = x.notes && !['Blocked', 'Reserved for company'].includes(x.notes) ? ` <span class="muted small">· ${esc(x.notes)}</span>` : '';
      return `<div class="day-slot blocked ${x.company ? 'company' : ''} ${s.past ? 'past' : ''}"><div class="display" style="font-size:22px;white-space:nowrap">${tRange(s.time, Math.round((s.end_at - s.start_at) / 60000))}</div>
        <div>${icon('lock', 14)} ${label}${note}</div>
        <div class="row" style="gap:8px">${x.recurring_id ? '<span class="badge" title="Komt uit een vaste blokkering">Vast</span>' : ''}${s.past ? '' : x.company ? `<a class="btn btn-text small" href="#/corporate/${x.corporate_account_id}/plan">Vaste uren wijzigen</a>` : `<button class="btn btn-text small" data-unblock="${x.id}">Vrijgeven</button>`}</div></div>`;
    }
    return `<div class="day-slot ${x ? x.type : 'free'} ${s.past ? 'past' : ''}"><div class="display" style="font-size:22px;white-space:nowrap">${tRange(s.time, Math.round((s.end_at - s.start_at) / 60000))}</div>
      <div>${x ? `<a href="#/bookings/${x.id}"><b style="font-weight:500">${esc(x.host || x.reference)}</b> <span class="muted small">· ${x.reference}${x.type === 'shared' ? ` · ${x.participants}/${x.capacity}` : ''}</span></a>` : '<span class="small">Available</span>'}</div>
      <div class="row" style="gap:8px">${x ? `${typeB(x.type)}${statusB(x.status)}` : (s.past ? '' : `<a class="btn btn-ghost btn-sm" href="#/bookings/new?date=${date}&start=${s.start_at}">Book</a><button class="btn btn-text small" data-block="${s.time}">Blokkeren</button>`)}</div></div>`;
  }).join('')}</div>`}`;
  view.querySelectorAll('[data-block]').forEach((b) => b.onclick = () => blockSheet({ date, time: b.dataset.block, companies: r.companies, onDone: reload }));
  const many = $('#blockMany'); if (many) many.onclick = () => blockSheet({ date, time: free[0].time, companies: r.companies, onDone: reload });
  view.querySelectorAll('[data-unblock]').forEach((b) => b.onclick = async () => {
    if (!(await confirmSheet({ title: 'Tijdslot vrijgeven?', body: 'Het tijdslot wordt weer boekbaar voor klanten. Komt het uit een vaste blokkering, dan wordt alleen deze ene keer vrijgegeven.', confirm: 'Vrijgeven' }))) return;
    try { await api('DELETE', `/api/admin/block/${b.dataset.unblock}`); toast('Tijdslot vrijgegeven'); reload(); } catch (err) { toastErr(err); }
  });
}

/** Recurring blocks: every week on the chosen days, for everyone or for one company. */
async function blocksPage() {
  header('Vaste blokkeringen', `<a class="btn btn-ghost btn-sm" href="#/calendar">${icon('calendar', 16)} Kalender</a>`);
  const r = await api('GET', '/api/admin/recurring-blocks');
  const days = Object.keys(WD);
  view.innerHTML = `<div class="grid" style="grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:16px;align-items:start" id="blkGrid">
    <div>
    ${r.companies.length ? `<div class="card"><div class="card-head"><span class="panel-title">Vaste uren per bedrijf</span></div><p class="muted tiny" style="margin:0 0 6px">Kies per bedrijf de vaste uren in een weekrooster (maximaal het pakket). Ze staan vast tot het bedrijf opzegt.</p>
      <div class="list">${r.companies.map((c) => { const pl = c.planned_minutes_per_week / 60; const ok = pl >= c.hours_per_week; return `<div class="list-row"><div class="grow"><div>${esc(c.name)}</div><div class="muted tiny">${esc(c.package_name)} · ${c.hours_per_week} u per week in het pakket${r.rules.filter((x) => x.corporate_account_id === c.id).length ? ` · ${r.rules.filter((x) => x.corporate_account_id === c.id).map((x) => `${WD[x.weekday].slice(0, 2)} ${x.start_time}–${x.end_time}`).join(', ')}` : ''}</div></div><span class="${ok ? 'gold' : ''}">${nlNum(pl)} u / ${c.hours_per_week} u gepland</span>${ok ? '' : ' <span class="badge badge-gold">nog in te plannen</span>'}<a class="btn ${ok ? 'btn-text' : 'btn-gold'} btn-sm" href="#/corporate/${c.id}/plan">${ok ? 'Wijzigen' : 'Inplannen'}</a></div>`; }).join('')}</div></div>` : ''}
    </div>
    <div><form class="card stack" style="--gap:12px" id="rf"><span class="panel-title">Elke week blokkeren voor iedereen</span>
      <p class="muted tiny" style="margin:0">Voor vaste momenten waarop niemand kan boeken, bv. schoonmaak of onderhoud. Uren voor een bedrijf plan je via <b>Inplannen</b> links.</p>
      <div class="field"><span>Elke</span><div class="day-picks">${days.map((d) => `<label><input type="checkbox" name="wd" value="${d}"><span>${WD[d].slice(0, 2)}</span></label>`).join('')}</div></div>
      <div class="grid grid-2"><label class="field"><span>Van</span><input class="input" type="time" name="start_time" value="12:00" step="900" required></label>
        <label class="field"><span>Tot</span><input class="input" type="time" name="end_time" value="13:00" step="900" required></label></div>
      <div class="grid grid-2"><label class="field"><span>Vanaf</span><input class="input" type="date" name="valid_from" value="${todayStr()}"></label>
        <label class="field"><span>Tot en met (optioneel)</span><input class="input" type="date" name="valid_until"></label></div>
      <label class="field"><span>Notitie (optioneel)</span><input class="input" name="note" placeholder="bv. schoonmaak, onderhoud"></label>
      <button class="btn btn-gold">Vaste blokkering opslaan</button>
      <p class="muted tiny" style="margin:0">Wordt elke week automatisch in de planning gezet, zo ver als klanten kunnen boeken. Uren die al geboekt zijn worden niet aangeraakt en gemeld. Eén keer vrijgeven kan in de kalender.</p></form>
    ${r.rules.some((x) => !x.corporate_account_id) ? `<div class="card" style="margin-top:16px"><div class="card-head"><span class="panel-title">Geblokkeerd voor iedereen</span></div><div class="list">${r.rules.filter((x) => !x.corporate_account_id).map((x) => `<div class="list-row"><span class="grow" style="text-transform:capitalize">elke ${WD[x.weekday]}${x.note ? ` <span class="muted small" style="text-transform:none">· ${esc(x.note)}</span>` : ''}</span><span class="num">${x.start_time}–${x.end_time}</span><button class="btn btn-text small" data-del="${x.id}">Stoppen</button></div>`).join('')}</div></div>` : ''}
    </div></div>`;
  $('#rf').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target; const d = formData(f);
    const weekdays = [...f.querySelectorAll('[name=wd]:checked')].map((x) => x.value);
    busy(e.submitter, async () => {
      try {
        const res = await api('POST', '/api/admin/recurring-blocks', { weekdays, start_time: d.start_time, end_time: d.end_time, corporate_account_id: null, valid_from: d.valid_from, valid_until: d.valid_until || null, note: d.note });
        if (res.conflicts.length) {
          sheet(`<h3 class="h3" style="font-size:24px;margin:0 0 8px">Opgeslagen — ${res.conflicts.length} uur al geboekt</h3><p class="muted small">${res.created} tijdslot(s) geblokkeerd. Deze uren waren al geboekt en zijn niet geblokkeerd:</p>
            <div class="list">${res.conflicts.map((c) => `<a class="list-row" href="#/calendar?date=${c.date}" data-close><span class="grow" style="text-transform:capitalize">${fmt.day(dateNoon(c.date))}</span><span>${c.time}</span></a>`).join('')}</div>
            <button class="btn btn-gold btn-block" data-close style="margin-top:14px">OK</button>`);
        } else toast(`Opgeslagen · ${res.created} tijdslot(s) geblokkeerd`);
        blocksPage();
      } catch (err) { toastErr(err); }
    });
  };
  view.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    if (!(await confirmSheet({ title: 'Vaste blokkering stoppen?', body: 'Alle komende keren worden vrijgegeven en weer boekbaar. Boekingen die werknemers al maakten blijven staan.', confirm: 'Stoppen', danger: true }))) return;
    try { const x = await api('DELETE', `/api/admin/recurring-blocks/${b.dataset.del}`); toast(`Gestopt · ${x.freed} tijdslot(s) vrijgegeven`); blocksPage(); } catch (err) { toastErr(err); }
  });
}

// ------------------------------------------------------------------ bookings
async function bookings(_, q) {
  header('Bookings', `<a class="btn btn-gold btn-sm" href="#/bookings/new">${icon('plus', 16)} New booking</a>`);
  const from = q.from ?? addDays(todayStr(), -7); const to = q.to ?? addDays(todayStr(), 30);
  view.innerHTML = `<form class="filters" id="f">
    <input class="input" name="q" placeholder="Search reference, name or email" value="${esc(q.q || '')}" style="min-width:260px">
    <input class="input" type="date" name="from" value="${from}"><input class="input" type="date" name="to" value="${to}">
    <select class="input" name="type"><option value="">All types</option>${['private', 'shared', 'blocked'].map((t) => `<option ${q.type === t ? 'selected' : ''} value="${t}">${t}</option>`).join('')}</select>
    <select class="input" name="status"><option value="">Active &amp; cancelled</option>${['confirmed', 'pending', 'cancelled', 'expired', 'all'].map((t) => `<option ${q.status === t ? 'selected' : ''} value="${t}">${t}</option>`).join('')}</select>
    ${q.customer ? `<input type="hidden" name="customer" value="${esc(q.customer)}"><span class="badge badge-gold">Customer #${esc(q.customer)}</span>` : ''}
    <button class="btn btn-ghost btn-sm">Filter</button></form><div id="t"><div class="skeleton" style="height:300px"></div></div>`;
  $('#f').onsubmit = (e) => { e.preventDefault(); const d = formData(e.target); go('/bookings?' + new URLSearchParams(Object.entries(d).filter(([, v]) => v !== ''))); };
  const params = new URLSearchParams({ from, to, ...(q.q ? { q: q.q } : {}), ...(q.type ? { type: q.type } : {}), ...(q.status ? { status: q.status } : {}), ...(q.customer ? { customer: q.customer } : {}) });
  const r = await api('GET', `/api/admin/bookings?${params}`);
  $('#t').innerHTML = r.bookings.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Date</th><th>Time</th><th>Reference</th><th>Customer</th><th>Type</th><th>Participants</th><th class="r">Collected</th><th>Status</th></tr></thead><tbody>
    ${r.bookings.map((b) => `<tr class="clickable" data-href="#/bookings/${b.id}"><td>${fmt.dayShort(b.start_at)}</td><td class="num">${b.time}</td><td>${esc(b.reference)} ${sampleBadge(b.is_sample)}</td><td>${esc(b.host || '—')}</td><td>${typeB(b.type)}</td>
      <td>${b.type === 'shared' ? `${b.participants}/${b.capacity}` : b.type === 'private' ? '1' : '—'}</td><td class="r num">${b.corporate_minutes ? `<span class="muted">${hrs(b.corporate_minutes)} corp.</span>` : eur(b.collected_cents)}</td><td>${statusB(b.status)}${b.pending_payments ? ' <span class="badge badge-gold">awaiting payment</span>' : ''}</td></tr>`).join('')}</tbody></table></div><p class="muted tiny" style="margin-top:10px">${r.bookings.length} bookings</p>`
    : '<div class="empty">No bookings match these filters.</div>';
  view.querySelectorAll('[data-href]').forEach((tr) => tr.onclick = () => { location.hash = tr.dataset.href; });
}

async function bookingDetail({ id }) {
  header('Booking', `<a class="btn btn-ghost btn-sm" href="#/bookings">${icon('back', 16)} All bookings</a>`);
  load();
  const r = await api('GET', `/api/admin/bookings/${id}`);
  const b = r.booking;
  const active = ['pending', 'confirmed'].includes(b.status) && b.phase === 'upcoming';
  view.innerHTML = `<div class="row wrap" style="gap:8px">${typeB(b.type)}${statusB(b.status)}<span class="badge">${esc(b.phase.replace('_', ' '))}</span><span class="badge">Source: ${esc(b.source)}</span></div>
    <h2 class="display" style="font-size:48px;margin:14px 0 4px">${fmt.day(b.start_at)} · ${b.time} – ${b.end_time}</h2><div class="muted">${esc(b.reference)} · slot price ${eur(b.price_cents)} · VAT ${pct(b.vat_rate_bp)}</div>
    ${b.cancel_reason ? `<div class="notice notice-err" style="margin-top:14px">${esc(b.cancel_reason)}</div>` : ''}
    <div class="grid" style="grid-template-columns:1.4fr 1fr;margin-top:24px;align-items:start">
      <div class="stack">
        <div class="card"><div class="card-head"><span class="panel-title">Participants${b.type === 'shared' ? ` · ${b.participants_count}/${b.capacity}` : ''}</span></div>
          <div class="table-wrap" style="border:0"><table class="table"><thead><tr><th>Name</th><th>Status</th><th class="r">Share</th><th class="r">Discount</th><th class="r">Net paid</th><th></th></tr></thead><tbody>
          ${b.participants.map((p) => `<tr><td><a href="#/customers/${p.user_id}">${esc(p.name)}</a>${p.is_host ? ' <span class="badge badge-gold">host</span>' : ''}<div class="muted tiny">${esc(p.email)}</div></td><td>${statusB(p.status)}</td>
            <td class="r num">${eur(p.share_cents)}</td><td class="r num">${p.discount_cents ? '−' + eur(p.discount_cents) : '—'}</td><td class="r num">${p.corporate_minutes ? hrs(p.corporate_minutes) + ' corp.' : eur(p.paid_cents)}</td>
            <td class="r">${['confirmed', 'pending'].includes(p.status) ? `<button class="btn btn-text small" data-cancelp="${p.id}">Cancel</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>
        <div class="card"><div class="card-head"><span class="panel-title">Payments</span></div>${r.payments.length ? `<div class="table-wrap" style="border:0"><table class="table"><thead><tr><th>Reference</th><th>Payer</th><th>Status</th><th class="r">Gross</th><th class="r">VAT</th><th class="r">Refunded</th></tr></thead><tbody>
          ${r.payments.map((p) => `<tr><td>${esc(p.reference)} ${p.mode === 'test' ? '<span class="badge badge-test">test</span>' : ''}<div class="muted tiny">${esc(p.provider)} · ${fmt.dateTime(p.paid_at || p.created_at)}</div></td><td>${esc(p.first_name || '')}</td><td>${statusB(p.status)}</td><td class="r num">${eur(p.amount_cents)}</td><td class="r num">${eur(p.vat_cents)}</td><td class="r num">${p.refunded_cents ? eur(p.refunded_cents) : '—'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="muted small">No payments (company hours, complimentary or blocked).</div>'}
          ${r.refunds.length ? `<hr class="hr"><div class="panel-title" style="margin-bottom:8px">Refunds</div>${r.refunds.map((f) => `<div class="kv small"><span>${esc(f.reason.replace('_', ' '))} · ${fmt.dateTime(f.created_at)} ${f.error ? `<span class="badge badge-err">${esc(f.error)}</span>` : ''}</span><span>${eur(f.amount_cents)} ${statusB(f.status)}</span></div>`).join('')}` : ''}</div>
      </div>
      <div class="stack">
        ${active ? `<div class="card stack" style="--gap:12px"><span class="panel-title">Modify</span>
          <label class="field"><span>Move to (date)</span><input class="input" type="date" id="mvDate" value="${b.date}"></label>
          <label class="field"><span>Start time</span><select class="input" id="mvTime"></select></label><button class="btn btn-ghost btn-sm" id="mv">Move reservation</button>
          ${b.type === 'shared' ? `<label class="field"><span>Capacity</span><input class="input" type="number" id="cap" min="${b.participants_count}" max="50" value="${b.capacity}"></label>` : ''}
          <label class="field"><span>Internal notes</span><textarea class="input" id="notes" style="min-height:80px">${esc(b.notes || '')}</textarea></label><button class="btn btn-ghost btn-sm" id="save">Save</button>
          <hr class="hr" style="margin:6px 0"><button class="btn btn-danger btn-sm" id="cancelAll">Cancel reservation (full refund)</button></div>` : `<div class="card"><div class="muted small">Notes</div><p>${esc(b.notes || '—')}</p></div>`}
        <div class="card"><span class="panel-title">Access credentials</span>${r.credentials.length ? r.credentials.map((c) => `<div class="kv small"><span>${esc(c.first_name || '')} · PIN ${esc(c.pin)}<div class="muted tiny">${fmt.time(c.valid_from)}–${fmt.time(c.valid_until)}</div></span><span>${statusB(c.state)}</span></div>`).join('') : '<div class="muted small" style="margin-top:8px">None issued.</div>'}</div>
      </div></div>`;
  view.querySelectorAll('[data-cancelp]').forEach((btn) => btn.onclick = async () => {
    const pctv = prompt('Terugbetalingspercentage voor deze deelnemer (0–100):', '100'); if (pctv === null) return;
    try { await api('POST', `/api/admin/participants/${btn.dataset.cancelp}/cancel`, { refund_percent: Number(pctv), reason: 'Cancelled by Privora' }); toast('Participant cancelled'); bookingDetail({ id }); } catch (err) { toastErr(err); }
  });
  if (!active) return;
  const fillTimes = async () => {
    const d = $('#mvDate').value; const a = await api('GET', `/api/availability?date=${d}`);
    $('#mvTime').innerHTML = a.slots.filter((s) => s.status === 'available' || s.start_at === b.start_at).map((s) => `<option value="${s.start_at}" ${s.start_at === b.start_at ? 'selected' : ''}>${s.time}</option>`).join('') || '<option value="">No free slots</option>';
  };
  $('#mvDate').onchange = fillTimes; fillTimes();
  $('#mv').onclick = (e) => busy(e.target, async () => { try { await api('POST', `/api/admin/bookings/${id}/move`, { start_at: Number($('#mvTime').value) }); toast('Reservation moved; access windows updated'); bookingDetail({ id }); } catch (err) { toastErr(err); } });
  $('#save').onclick = (e) => busy(e.target, async () => { try { await api('PATCH', `/api/admin/bookings/${id}`, { notes: $('#notes').value, ...($('#cap') ? { capacity: Number($('#cap').value) } : {}) }); toast('Saved'); } catch (err) { toastErr(err); } });
  $('#cancelAll').onclick = async () => {
    if (!(await confirmSheet({ title: 'Cancel this reservation?', body: 'All participants receive a full refund, access credentials are revoked and customers are notified.', confirm: 'Cancel reservation', danger: true }))) return;
    try { await api('POST', `/api/admin/bookings/${id}/cancel`, { reason: 'Cancelled by Privora' }); toast('Reservation cancelled'); bookingDetail({ id }); } catch (err) { toastErr(err); }
  };
}

async function newBooking(_, q) {
  header('New booking', `<a class="btn btn-ghost btn-sm" href="#/bookings">${icon('back', 16)} Back</a>`);
  const date = q.date || todayStr();
  view.innerHTML = `<form class="card stack" id="f" style="max-width:620px;--gap:16px">
    <label class="field"><span>Customer</span><input class="input" id="cs" placeholder="Search name or email…" autocomplete="off"><input type="hidden" name="user_id" id="uid"></label><div id="csr" class="stack" style="--gap:4px"></div>
    <div class="grid grid-2"><label class="field"><span>Date</span><input class="input" type="date" id="date" value="${date}"></label><label class="field"><span>Time</span><select class="input" name="start_at" id="time"></select></label></div>
    <label class="field"><span>Type</span><select class="input" name="type"><option value="private">Private training</option><option value="shared">Open training</option></select></label>
    <label class="field"><span>Payment</span><select class="input" name="payment"><option value="wallet">Pay from the customer's wallet balance</option><option value="manual">Paid offline (cash / bank transfer) — record payment</option><option value="complimentary">Complimentary (no charge)</option></select></label>
    <label class="field"><span>Discount code (optional)</span><input class="input" name="code"></label>
    <label class="field"><span>Internal notes</span><input class="input" name="notes"></label>
    <button class="btn btn-gold">Create booking</button></form>`;
  const fill = async () => { const a = await api('GET', `/api/availability?date=${$('#date').value}`); $('#time').innerHTML = a.slots.filter((s) => s.status === 'available').map((s) => `<option value="${s.start_at}" ${String(s.start_at) === q.start ? 'selected' : ''}>${s.time}</option>`).join('') || '<option value="">No free slots</option>'; };
  $('#date').onchange = fill; fill();
  let t; $('#cs').oninput = (e) => { clearTimeout(t); t = setTimeout(async () => {
    const r = await api('GET', `/api/admin/customers?q=${encodeURIComponent(e.target.value)}`);
    $('#csr').innerHTML = r.customers.slice(0, 6).map((c) => `<button type="button" class="btn btn-ghost btn-sm" style="justify-content:flex-start" data-u="${c.id}" data-n="${esc(c.first_name)} ${esc(c.last_name)}">${esc(c.first_name)} ${esc(c.last_name)} · <span class="muted">${esc(c.email)}</span></button>`).join('');
    $('#csr').querySelectorAll('[data-u]').forEach((b) => b.onclick = () => { $('#uid').value = b.dataset.u; $('#cs').value = b.dataset.n; $('#csr').innerHTML = ''; });
  }, 200); };
  $('#f').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => {
    try { const d = formData(e.target); if (!d.user_id) throw new Error('Choose a customer'); const r = await api('POST', '/api/admin/bookings', { ...d, start_at: Number(d.start_at) }); toast('Booking confirmed'); go(`/bookings/${r.reservation.id}`); } catch (err) { toastErr(err); }
  }); };
}

// ------------------------------------------------------------------ customers
async function customers(_, q) {
  header('Customers');
  view.innerHTML = `<form class="filters" id="f"><input class="input" name="q" value="${esc(q.q || '')}" placeholder="Search name, email or phone" style="min-width:300px"><select class="input" name="role"><option value="">All roles</option>${['customer', 'corporate_employee', 'corporate_admin', 'admin'].map((r) => `<option ${q.role === r ? 'selected' : ''} value="${r}">${r.replace('_', ' ')}</option>`).join('')}</select><button class="btn btn-ghost btn-sm">Search</button></form><div id="t"></div>`;
  $('#f').onsubmit = (e) => { e.preventDefault(); go('/customers?' + new URLSearchParams(formData(e.target))); };
  const r = await api('GET', `/api/admin/customers?q=${encodeURIComponent(q.q || '')}${q.role ? `&role=${q.role}` : ''}`);
  $('#t').innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Role</th><th>Company</th><th class="r">Bookings</th><th class="r">Spent</th><th>Status</th><th>Joined</th></tr></thead><tbody>
    ${r.customers.map((c) => `<tr class="clickable" data-href="#/customers/${c.id}"><td>${esc(c.first_name)} ${esc(c.last_name)} ${sampleBadge(c.is_sample)}</td><td>${esc(c.email)}${c.email_verified_at ? '' : ' <span class="badge badge-gold">unverified</span>'}</td><td>${esc(c.phone || '—')}</td><td class="muted">${esc(c.role.replace('_', ' '))}</td><td>${esc(c.company || '—')}</td><td class="r num">${c.bookings}</td><td class="r num">${eur(c.spent_cents)}</td><td>${statusB(c.status)}</td><td class="muted">${fmt.date(c.created_at)}</td></tr>`).join('')}</tbody></table></div>`;
  view.querySelectorAll('[data-href]').forEach((tr) => tr.onclick = () => { location.hash = tr.dataset.href; });
}
async function customerDetail({ id }) {
  header('Customer', `<a class="btn btn-ghost btn-sm" href="#/customers">${icon('back', 16)} All customers</a>`);
  load();
  const r = await api('GET', `/api/admin/customers/${id}`);
  const c = r.customer;
  view.innerHTML = `<div class="row wrap" style="gap:18px"><div class="avatar avatar-lg">${c.avatar_url ? `<img src="${esc(c.avatar_url)}" alt="">` : esc((c.first_name[0] + c.last_name[0]).toUpperCase())}</div>
    <div class="grow"><h2 class="display" style="font-size:42px">${esc(c.first_name)} ${esc(c.last_name)}</h2><div class="muted">${esc(c.email)} · ${esc(c.phone || 'no phone')} · since ${fmt.date(c.created_at)}</div>
    <div class="row" style="gap:6px;margin-top:8px">${statusB(c.status)}<span class="badge">${esc(c.role.replace('_', ' '))}</span>${c.email_verified ? '<span class="badge badge-ok">verified</span>' : '<span class="badge badge-gold">unverified</span>'}${r.corporate ? `<span class="badge">${esc(r.corporate.name)}</span>` : ''}</div></div>
    <div class="row wrap" style="gap:8px"><a class="btn btn-gold btn-sm" href="#/bookings/new">New booking</a>${c.status === 'active' ? '<button class="btn btn-danger btn-sm" id="susp">Suspend</button>' : '<button class="btn btn-ghost btn-sm" id="unsusp">Reactivate</button>'}${c.email_verified ? '' : '<button class="btn btn-ghost btn-sm" id="ver">Mark email verified</button>'}</div></div>
    <div class="grid" style="grid-template-columns:1.5fr 1fr;margin-top:24px;align-items:start">
      <div class="stack">
        <div class="card"><div class="card-head"><span class="panel-title">Booking history</span><a class="small gold" href="#/bookings?customer=${id}&from=2000-01-01&to=2100-01-01&status=all">Filter in bookings</a></div>
          <div class="table-wrap" style="border:0"><table class="table"><tbody>${r.bookings.map((b) => `<tr class="clickable" data-href="#/bookings/${b.id}"><td>${fmt.dayShort(b.start_at)} ${b.time}</td><td>${typeB(b.type)}</td><td>${esc(b.reference)}</td><td>${statusB(b.my?.status || b.status)}</td><td class="r num">${b.my?.corporate_minutes ? 'corp.' : eur(b.my?.paid_cents || 0)}</td></tr>`).join('') || '<tr><td class="muted">No bookings.</td></tr>'}</tbody></table></div></div>
        <div class="card"><span class="panel-title">Payment history</span><div class="table-wrap" style="border:0;margin-top:10px"><table class="table"><tbody>${r.payments.map((p) => `<tr><td>${esc(p.reference)} ${p.mode === 'test' ? '<span class="badge badge-test">test</span>' : ''}</td><td class="muted small">${p.kind === 'wallet_topup' ? 'Top-up' : p.provider === 'wallet' ? 'Booking · wallet' : esc(p.provider)}</td><td class="muted">${fmt.dateTime(p.paid_at || p.created_at)}</td><td>${statusB(p.status)}</td><td class="r num">${eur(p.amount_cents)}</td><td class="r num muted">${p.refunded_cents ? '−' + eur(p.refunded_cents) : ''}</td></tr>`).join('') || '<tr><td class="muted">No payments.</td></tr>'}</tbody></table></div></div>
      </div>
      <div class="stack">
        <div class="card card-gold stack" style="--gap:12px"><div class="row between"><span class="panel-title">Wallet</span><span class="display" style="font-size:32px">${eur(r.wallet.balance_cents)}</span></div>
          <form class="stack" id="wadj" style="--gap:8px"><div class="input-group"><input class="input" type="number" step="0.01" name="amount" placeholder="± €" required style="max-width:110px"><input class="input" name="note" placeholder="Reason (required, e.g. cash received)" required><button class="btn btn-ghost btn-sm">Adjust</button></div>
            <div class="muted tiny">Positive = credit, negative = debit. Logged in the audit trail.</div></form>
          ${r.wallet.card_refundable_cents ? `<form class="input-group" id="wcash"><input class="input" type="number" step="0.01" name="amount" placeholder="€" max="${Math.min(r.wallet.balance_cents, r.wallet.card_refundable_cents) / 100}" required><button class="btn btn-ghost btn-sm">Pay back to card</button></form>
            <div class="muted tiny" style="margin-top:-4px">Refunds top-ups through Stripe (max ${eur(Math.min(r.wallet.balance_cents, r.wallet.card_refundable_cents))}). Only for exceptions: card refunds may cost a fee.</div>` : ''}
          <details><summary class="small gold" style="cursor:pointer">History (${r.wallet.transactions.length})</summary><div style="margin-top:8px">${r.wallet.transactions.map((t) => `<div class="kv small"><span>${esc(t.type)} · ${esc(t.description || '')}<br><span class="muted tiny">${fmt.dateTime(t.created_at)}</span></span><span class="num">${t.amount_cents > 0 ? '+' : '−'}${eur(Math.abs(t.amount_cents))}<br><span class="muted tiny">${eur(t.balance_after_cents)}</span></span></div>`).join('') || '<div class="muted small">No activity.</div>'}</div></details></div>
        <div class="card stack" style="--gap:12px"><span class="panel-title">Discounts</span>
          <label class="row between" style="cursor:pointer"><span>Eligible for discount codes &amp; loyalty</span><span class="switch"><input type="checkbox" id="elig" ${c.discount_eligible ? 'checked' : ''}><i></i></span></label>
          ${r.discounts.map((d) => `<div class="kv small"><span>${esc(d.code)} · ${d.kind === 'percent' ? d.value / 100 + '%' : eur(d.value)} · ${esc(d.source)}</span><span>${d.used} used${d.valid_until ? ` · until ${fmt.date(d.valid_until)}` : ''}</span></div>`).join('')}
          <form class="input-group" id="pd"><input class="input" type="number" name="percent" min="1" max="100" placeholder="% off" required><input class="input" type="number" name="days" min="1" value="30" title="valid days"><button class="btn btn-ghost btn-sm">Issue code</button></form></div>
        <div class="card"><span class="panel-title">Notifications</span>${r.notifications.map((n) => `<div class="kv small"><span>${esc(n.subject)}</span><span>${statusB(n.status)}</span></div>`).join('') || '<div class="muted small">None</div>'}</div>
      </div></div>`;
  view.querySelectorAll('[data-href]').forEach((tr) => tr.onclick = () => { location.hash = tr.dataset.href; });
  const patch = async (body, msg) => { try { await api('PATCH', `/api/admin/customers/${id}`, body); toast(msg); customerDetail({ id }); } catch (err) { toastErr(err); } };
  $('#susp') && ($('#susp').onclick = async () => { if (await confirmSheet({ title: 'Suspend this account?', body: 'The customer is logged out and cannot log in or book until reactivated. Existing bookings are not cancelled automatically.', confirm: 'Suspend', danger: true })) patch({ status: 'suspended' }, 'Account suspended'); });
  $('#unsusp') && ($('#unsusp').onclick = () => patch({ status: 'active' }, 'Account reactivated'));
  $('#ver') && ($('#ver').onclick = () => patch({ verify_email: true }, 'Email marked verified'));
  $('#elig').onchange = (e) => patch({ discount_eligible: e.target.checked }, 'Discount eligibility updated');
  $('#wadj').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { const x = await api('POST', `/api/admin/customers/${id}/wallet/adjust`, formData(e.target)); toast(`Wallet updated · ${eur(x.balance_cents)}`); customerDetail({ id }); } catch (err) { toastErr(err); } }); };
  $('#wcash') && ($('#wcash').onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target);
    if (!(await confirmSheet({ title: `Pay €${Number(d.amount).toFixed(2)} back to the card?`, body: 'This refunds wallet top-ups through Stripe and lowers the wallet balance. Stripe may not return its original fee.', confirm: 'Pay back' }))) return;
    try { const x = await api('POST', `/api/admin/customers/${id}/wallet/cashout`, d); toast(`Paid back · wallet ${eur(x.balance_cents)}`); customerDetail({ id }); } catch (err) { toastErr(err); }
  });
  $('#pd').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { const x = await api('POST', `/api/admin/customers/${id}/discount`, formData(e.target)); toast(`Code ${x.code} issued and emailed`); customerDetail({ id }); } catch (err) { toastErr(err); } }); };
}

// ------------------------------------------------------------------ finance
const FIN_KINDS = [['month', 'Maand'], ['quarter', 'Kwartaal'], ['year', 'Jaar']];
async function finance(_, q) {
  const kind = FIN_KINDS.some(([k]) => k === q.kind) ? q.kind : 'month';
  const date = q.date || todayStr();
  const csv = `/api/admin/accounting?kind=${kind}&date=${date}&format=csv`;
  header('Financiën', `<a class="btn btn-ghost btn-sm" href="${csv}">${icon('download', 16)} Verkoopdagboek (CSV)</a>`);
  load();
  const [A, tx] = await Promise.all([api('GET', `/api/admin/accounting?kind=${kind}&date=${date}`), api('GET', '/api/admin/transactions')]);
  const P = A.period;
  const label = kind === 'month' ? (() => { const n = MONTHS_NL[Number(P.from.slice(5, 7)) - 1]; return `${n[0].toUpperCase()}${n.slice(1)} ${P.from.slice(0, 4)}`; })() : P.label;
  const isNow = P.from <= todayStr() && todayStr() < P.to;
  const tile = (t, v, sub, cls = '') => `<div class="fin-tile ${cls}"><div class="muted tiny eyebrow">${t}</div><div class="display">${v}</div><div class="muted tiny">${sub}</div></div>`;
  const kv = (k, v, cls = '', hint = '') => `<div class="fin-kv ${cls}"><span>${k}${hint ? `<em>${hint}</em>` : ''}</span><b class="num">${v}</b></div>`;
  const W = A.wallet; const M = A.money; const G = A.vat_grid; const B = A.by;
  const failed = tx.refunds.filter((r) => r.status === 'failed');
  const KIND = { private: ['Privé', 'fin-k-priv'], company: ['Bedrijf', 'fin-k-comp'], credit: ['Credit', 'fin-k-cred'] };
  view.innerHTML = `
    <div class="row wrap between" style="gap:12px;margin-bottom:18px">
      <div class="row" style="gap:8px;flex-wrap:wrap"><div class="period-toggle" style="margin:0">${FIN_KINDS.map(([k, l]) => `<a class="${k === kind ? 'on' : ''}" href="#/finance?kind=${k}&date=${date}" style="display:inline-flex;align-items:center">${l}</a>`).join('')}</div>
        <a class="icon-btn" href="#/finance?kind=${kind}&date=${P.prev}" aria-label="Vorige">${icon('back', 14)}</a><span class="fin-period">${label}${isNow ? ' <span class="muted">(loopt)</span>' : ''}</span><a class="icon-btn" href="#/finance?kind=${kind}&date=${P.next}" aria-label="Volgende">${icon('arrow', 14)}</a></div>
      <span class="muted small">Alles op factuur- of betaaldatum, zoals je boekhouder het nodig heeft</span></div>
    ${A.has_test ? `<div class="notice notice-test" style="margin-bottom:16px">${icon('info', 18)}<div class="small">In deze periode zitten test- of voorbeeldbetalingen (geen echt geld). Ze staan gemarkeerd met <b>test</b> en verdwijnen zodra de voorbeelddata weg is en Stripe live staat.</div></div>` : ''}
    ${failed.length ? `<div class="notice" style="margin-bottom:16px">${icon('info', 18)}<div class="grow small"><b>${failed.length} terugbetaling(en) mislukt.</b> ${failed.map((r) => `${esc(r.payment_reference)} · ${eur(r.amount_cents)} <button class="btn btn-text small" data-retry="${r.id}">Opnieuw proberen</button>`).join(' · ')}</div></div>` : ''}
    <div class="fin-tiles">
      ${tile('Omzet excl. btw', eur(A.total.net_cents), `privé ${eur(B.private.net_cents)} · bedrijven ${eur(B.company.net_cents)}${B.credit.n ? ` · credit ${eur(B.credit.net_cents)}` : ''}`, 'gold')}
      ${tile('Btw te betalen', eur(A.vat_payable_cents), 'rooster 54 min rooster 64', 'vat')}
      ${tile('Ontvangen op je rekening', eur(M.net_cents), `kaart ${eur(M.card_in_cents)} · bank ${eur(M.bank_in_cents)}${M.other_in_cents ? ` · manueel ${eur(M.other_in_cents)}` : ''}${M.card_out_cents ? ` · terug ${eur(-M.card_out_cents)}` : ''}`)}
      ${tile('Klantentegoed', eur(W.closing_cents), `vooruitbetaald door klanten, nog niet besteed (op ${fmt.date(dateNoon(addDays(P.to, -1)))})`)}
    </div>
    <div class="fin-grid">
      <div class="card"><div class="card-head"><span class="panel-title">Btw-aangifte</span><span class="muted tiny">indicatief</span></div>
        ${G['01'] ? kv('Rooster 01', eur(G['01']), '', 'maatstaf 6%') : ''}${G['02'] ? kv('Rooster 02', eur(G['02']), '', 'maatstaf 12%') : ''}
        ${kv('Rooster 03', eur(G['03']), '', 'maatstaf 21% · omzet excl. btw')}
        ${kv('Rooster 54', eur(G[54]), '', 'btw op die omzet')}
        ${kv('Rooster 49', eur(G[49]), '', "creditnota's · maatstaf")}
        ${kv('Rooster 64', eur(G[64]), '', "btw op creditnota's")}
        ${kv('Te betalen', eur(A.vat_payable_cents), 'total gold', '54 − 64')}
        <p class="muted tiny" style="margin:12px 0 0">Privéboekingen tellen op de dag van betaling, bedrijfspakketten op de factuurdatum, terugbetalingen als creditnota op de dag van terugbetaling. Laat de aangifte nakijken door je boekhouder.</p></div>
      <div class="card"><div class="card-head"><span class="panel-title">Omzet per soort</span></div>
        <div class="table-wrap" style="border:0"><table class="table fin-table"><thead><tr><th>Soort</th><th class="r">Aantal</th><th class="r">Excl. btw</th><th class="r">Btw</th><th class="r">Incl. btw</th></tr></thead><tbody>
          ${[['Privéboekingen', B.private], ['Bedrijfsfacturen', B.company], ["Creditnota's", B.credit]].map(([n, v]) => `<tr><td>${n}</td><td class="r num">${v.n}</td><td class="r num">${eur(v.net_cents)}</td><td class="r num">${eur(v.vat_cents)}</td><td class="r num">${eur(v.gross_cents)}</td></tr>`).join('')}
          <tr class="fin-sum"><td>Totaal</td><td class="r num">${A.total.n}</td><td class="r num gold">${eur(A.total.net_cents)}</td><td class="r num">${eur(A.total.vat_cents)}</td><td class="r num">${eur(A.total.gross_cents)}</td></tr></tbody></table></div></div>
      <div class="card"><div class="card-head"><span class="panel-title">Geld binnen en buiten</span></div>
        ${kv('Kaart en Bancontact (Stripe)', eur(M.card_in_cents), '', `${M.card_in_n} betalingen, ook opwaarderingen van tegoed`)}
        ${kv('Bedrijfsfacturen betaald (bank)', eur(M.bank_in_cents), '', `${M.bank_in_n} facturen`)}
        ${M.other_in_n ? kv('Manueel geregistreerd', eur(M.other_in_cents), '', `${M.other_in_n} betalingen buiten Stripe (contant, overschrijving)`) : ''}
        ${kv('Terugbetaald naar kaart', eur(-M.card_out_cents), '', `${M.card_out_n} terugbetalingen`)}
        ${kv('Netto ontvangen', eur(M.net_cents), 'total')}
        <p class="muted tiny" style="margin:12px 0 0">Wat er echt op je rekening kwam (incl. btw). Vergelijk dit met je Stripe-uitbetalingen en je bankafschriften.</p></div>
      <div class="card"><div class="card-head"><span class="panel-title">Klantentegoed</span></div>
        ${kv('Beginsaldo', eur(W.opening_cents))}
        ${kv('+ Opwaarderingen', eur(W.topup_cents))}
        ${kv('− Besteed aan boekingen', eur(W.booking_cents))}
        ${kv('+ Terugbetaald naar tegoed', eur(W.refund_cents))}
        ${W.adjustment_cents ? kv('± Correcties', eur(W.adjustment_cents)) : ''}${W.cashout_cents ? kv('− Uitbetaald naar kaart', eur(W.cashout_cents)) : ''}
        ${kv('Eindsaldo', eur(W.closing_cents), 'total')}
        <p class="muted tiny" style="margin:12px 0 0">Een opwaardering is een vooruitbetaling: het is pas omzet als de klant er een sessie mee boekt. Het eindsaldo is geld dat je klanten nog tegoed hebben.</p></div>
    </div>
    ${A.open_invoices.length ? `<div class="card" style="margin-top:16px"><div class="card-head"><span class="panel-title">Openstaande bedrijfsfacturen</span><span class="muted small">${eur(A.open_invoices.reduce((t, i) => t + i.amount_cents, 0))} nog te ontvangen</span></div>
      <div class="list">${A.open_invoices.map((i) => `<a class="list-row" href="#/corporate/${i.corporate_account_id}"><div class="grow"><div>${esc(i.company)} <span class="muted tiny">${esc(i.number)}</span></div><div class="muted tiny">uiterlijk ${fmt.date(i.due_at)}</div></div><b class="num" style="font-weight:500">${eur(i.amount_cents)}</b>${payBadge(i)}</a>`).join('')}</div></div>` : ''}
    <div class="card" style="margin-top:16px"><div class="card-head" style="flex-wrap:wrap;gap:10px"><span class="panel-title">Verkoopdagboek</span>
      <div class="row" style="gap:6px;flex-wrap:wrap">${[['all', 'Alles'], ['private', 'Privé'], ['company', 'Bedrijven'], ['credit', "Creditnota's"]].map(([k, l], n) => `<button class="chip ${n ? '' : 'active'}" data-fk="${k}">${l}</button>`).join('')}<a class="btn btn-ghost btn-sm" href="${csv}">${icon('download', 14)} CSV</a></div></div>
      ${A.lines.length ? `<div class="table-wrap" style="border:0;max-height:560px;overflow:auto"><table class="table fin-table" id="journal"><thead><tr><th>Datum</th><th>Document</th><th>Klant</th><th>Omschrijving</th><th class="r">Excl. btw</th><th class="r">Btw</th><th class="r">Incl. btw</th></tr></thead><tbody>
        ${A.lines.slice().reverse().map((x) => `<tr data-k="${x.kind}"><td class="muted nowrap">${fmt.date(x.date)}</td><td class="nowrap"><span class="fin-k ${KIND[x.kind][1]}">${KIND[x.kind][0]}</span> ${esc(x.doc)}${x.test ? ' <span class="badge badge-test">test</span>' : ''}</td><td>${esc(x.customer)}${x.vat_number ? `<div class="muted tiny">${esc(x.vat_number)}</div>` : ''}</td><td class="muted small">${esc(x.text)}${x.kind === 'company' ? ` · ${x.paid ? `<span class="gold">betaald ${fmt.date(x.paid_at)}</span>` : 'nog open'}` : x.paid_via ? ` · via ${x.paid_via}` : ''}</td><td class="r num">${eur(x.net_cents)}</td><td class="r num">${eur(x.vat_cents)}</td><td class="r num">${eur(x.gross_cents)}</td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">Geen verkopen in deze periode.</div>'}</div>
    <div class="card fin-export" style="margin-top:16px"><div class="card-head"><span class="panel-title">Voor je boekhouder</span></div>
      <div class="fin-exp-row"><div><b style="font-weight:500">Verkoopdagboek ${esc(label)}</b><div class="muted tiny">elke verkoop en creditnota met excl. btw, btw en incl. btw · opent in Excel</div></div><a class="btn btn-ghost btn-sm" href="${csv}">${icon('download', 14)} Download</a></div>
      <div class="fin-exp-row"><div><b style="font-weight:500">Alle betalingen</b><div class="muted tiny">elke kaartbetaling, opwaardering en betaling met tegoed, met Stripe-referentie</div></div><a class="btn btn-ghost btn-sm" href="/api/admin/transactions?format=csv">${icon('download', 14)} Download</a></div>
    </div>`;
  view.querySelectorAll('[data-fk]').forEach((b) => b.onclick = () => {
    view.querySelectorAll('[data-fk]').forEach((x) => x.classList.toggle('active', x === b));
    view.querySelectorAll('#journal tbody tr').forEach((tr) => { tr.style.display = b.dataset.fk === 'all' || tr.dataset.k === b.dataset.fk ? '' : 'none'; });
  });
  view.querySelectorAll('[data-retry]').forEach((b) => b.onclick = () => busy(b, async () => { await api('POST', `/api/admin/refunds/${b.dataset.retry}/retry`, {}); finance(_, q); }));
}

// ------------------------------------------------------------------ discounts
async function discounts() {
  header('Discounts', `<button class="btn btn-gold btn-sm" id="new">${icon('plus', 16)} New code</button>`);
  const r = await api('GET', '/api/admin/discounts');
  const L = r.loyalty;
  view.innerHTML = `<div class="card card-gold" style="margin-bottom:16px"><div class="card-head"><span class="panel-title">Loyalty rule</span>${L.enabled ? '<span class="badge badge-ok">Active</span>' : '<span class="badge">Off</span>'}</div>
    <form class="row wrap" id="loy" style="gap:12px;align-items:flex-end">
      <label class="row" style="gap:8px"><span class="switch"><input type="checkbox" name="enabled" ${L.enabled ? 'checked' : ''}><i></i></span>Enabled</label>
      <label class="field"><span>Bookings required</span><input class="input" type="number" name="bookings_required" value="${L.bookings_required}" style="width:120px"></label>
      <label class="field"><span>Within (days)</span><input class="input" type="number" name="window_days" value="${L.window_days}" style="width:110px"></label>
      <label class="field"><span>Discount %</span><input class="input" type="number" name="discount_percent" value="${L.discount_percent}" style="width:110px"></label>
      <label class="field"><span>Valid (days)</span><input class="input" type="number" name="validity_days" value="${L.validity_days}" style="width:110px"></label>
      <label class="field"><span>Max uses</span><input class="input" type="number" name="max_uses" value="${L.max_uses}" style="width:100px"></label>
      <label class="field"><span>Min. account age (days)</span><input class="input" type="number" name="min_account_age_days" value="${L.min_account_age_days}" style="width:150px"></label>
      <button class="btn btn-ghost btn-sm">Save rule</button></form>
    <p class="muted tiny" style="margin-bottom:0">When a customer reaches the threshold, a personal code (only valid on their account) is generated and emailed automatically. Customers can be excluded via their profile.</p></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>Code</th><th>Value</th><th>Type</th><th>For</th><th>Applies to</th><th>Valid until</th><th class="r">Used</th><th class="r">Given</th><th>Status</th><th></th></tr></thead><tbody>
    ${r.discounts.map((d) => `<tr><td><b style="font-weight:500;letter-spacing:.08em">${esc(d.code)}</b><div class="muted tiny">${esc(d.description || '')}</div></td><td>${d.kind === 'percent' ? d.value / 100 + '%' : eur(d.value)}</td><td><span class="badge">${esc(d.visibility)}</span> <span class="muted tiny">${esc(d.source)}</span></td>
      <td>${d.visibility === 'personal' ? esc(`${d.first_name || ''} ${d.last_name || ''}`) : d.visibility === 'corporate' ? esc(d.company || '') : 'Everyone'}</td><td>${esc(d.applies_to)}</td><td class="muted">${d.valid_until ? fmt.date(d.valid_until) : '—'}</td>
      <td class="r num">${d.used}${d.max_uses ? ` / ${d.max_uses}` : ''}</td><td class="r num">${eur(d.discounted_cents)}</td><td>${d.active ? statusB('active') : '<span class="badge">inactive</span>'}</td>
      <td>${d.source !== 'corporate' ? `<button class="btn btn-text small" data-toggle="${d.id}" data-a="${d.active ? 0 : 1}">${d.active ? 'Deactivate' : 'Activate'}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  $('#loy').onsubmit = (e) => { e.preventDefault(); const d = formData(e.target); for (const k of Object.keys(d)) if (k !== 'enabled') d[k] = Number(d[k]); busy(e.submitter, async () => { try { await api('PUT', '/api/admin/settings/loyalty', d); toast('Loyalty rule saved'); } catch (err) { toastErr(err); } }); };
  view.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = async () => { await api('PATCH', `/api/admin/discounts/${b.dataset.toggle}`, { active: b.dataset.a === '1' }).catch(toastErr); discounts(); });
  $('#new').onclick = () => sheet(`<form class="stack" id="nf" style="--gap:14px"><h3 class="h3">New discount code</h3>
    <label class="field"><span>Code</span><input class="input" name="code" required style="text-transform:uppercase" placeholder="SUMMER25"></label>
    <div class="grid grid-2"><label class="field"><span>Kind</span><select class="input" name="kind"><option value="percent">Percentage</option><option value="fixed">Fixed amount (€)</option></select></label><label class="field"><span>Value</span><input class="input" type="number" step="0.01" name="value" required></label></div>
    <div class="grid grid-2"><label class="field"><span>Visibility</span><select class="input" name="visibility" id="vis"><option value="public">Public</option><option value="personal">Personal (one customer)</option></select></label><label class="field"><span>Applies to</span><select class="input" name="applies_to"><option value="all">All sessions</option><option value="private">Private only</option><option value="shared">Open only</option></select></label></div>
    <div id="custBox" class="hidden"><label class="field"><span>Customer (search)</span><input class="input" id="cq" placeholder="Name or email"></label><input type="hidden" name="assigned_user_id" id="cu"><div id="cr" class="stack" style="--gap:4px;margin-top:6px"></div></div>
    <div class="grid grid-2"><label class="field"><span>Valid from</span><input class="input" type="date" name="valid_from"></label><label class="field"><span>Valid until</span><input class="input" type="date" name="valid_until"></label></div>
    <div class="grid grid-2"><label class="field"><span>Max total uses</span><input class="input" type="number" name="max_uses"></label><label class="field"><span>Max uses per customer</span><input class="input" type="number" name="max_uses_per_user" value="1"></label></div>
    <label class="field"><span>Description</span><input class="input" name="description"></label><button class="btn btn-gold">Create code</button></form>`, {
    onMount: (el, close) => {
      $('#vis', el).onchange = (e) => $('#custBox', el).classList.toggle('hidden', e.target.value !== 'personal');
      $('#cq', el).oninput = async (e) => { const r2 = await api('GET', `/api/admin/customers?q=${encodeURIComponent(e.target.value)}`); $('#cr', el).innerHTML = r2.customers.slice(0, 5).map((c) => `<button type="button" class="btn btn-ghost btn-sm" data-u="${c.id}">${esc(c.first_name)} ${esc(c.last_name)} · ${esc(c.email)}</button>`).join(''); $('#cr', el).querySelectorAll('[data-u]').forEach((b) => b.onclick = () => { $('#cu', el).value = b.dataset.u; $('#cq', el).value = b.textContent; $('#cr', el).innerHTML = ''; }); };
      $('#nf', el).onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { await api('POST', '/api/admin/discounts', formData(e.target)); close(); toast('Code created'); discounts(); } catch (err) { toastErr(err); } }); };
    },
  });
}

// ------------------------------------------------------------------ corporate
/** Planned fixed hours vs. package hours, with a button to the planner. */
const plannedCell = (id, minutes, goal) => { const h = minutes / 60; return `<span style="white-space:nowrap"><span class="${h >= goal ? 'gold' : ''}">${nlNum(h)} / ${nlNum(goal)} u</span> <a class="btn ${h ? 'btn-text' : 'btn-gold'} btn-sm" href="#/corporate/${id}/plan" data-stop>${h ? 'Wijzigen' : 'Inplannen'}</a></span>`; };
async function corporate() {
  header('Corporate', `<button class="btn btn-gold btn-sm" id="newAcc">${icon('plus', 16)} New corporate account</button>`);
  load();
  const [p, a] = await Promise.all([api('GET', '/api/admin/corporate/packages'), api('GET', '/api/admin/corporate/accounts')]);
  view.innerHTML = `<div class="panel-title" style="margin-bottom:12px">Packages</div>
    <div class="grid grid-3">${p.packages.map((x) => `<form class="card stack" data-pkg="${x.id}" style="--gap:10px"><div class="row between"><b style="letter-spacing:.3em;font-weight:500" class="gold">${esc(x.name.toUpperCase())}</b>${x.active ? statusB('active') : '<span class="badge">inactive</span>'}</div>
      <div class="grid grid-2" style="gap:8px"><label class="field"><span>Dagen per week</span><input class="input" name="days_per_week" type="number" min="1" max="7" step="1" value="${x.days_per_week || ''}"></label><label class="field"><span>Uren per sessie</span><input class="input" name="session_hours" type="number" min="0.5" step="0.5" value="${x.session_hours || ''}"></label>
      <label class="field"><span>€ per uur excl. btw</span><input class="input" name="reference_hourly" type="number" step="0.01" value="${x.reference_hourly_cents / 100}"></label><label class="field"><span>Pakketkorting %</span><input class="input" name="package_discount_percent" type="number" min="0" max="99" step="0.5" value="${(x.package_discount_bp || 0) / 100}"></label>
      <label class="field"><span>Werknemerscode %</span><input class="input" name="employee_discount_percent" type="number" value="${x.employee_discount_bp / 100}"></label></div>
      <div class="pkg-sum"><div><span class="muted tiny eyebrow">Per maand (4 weken)</span><b class="gold">${eur(exVat(x.monthly_price_cents))}</b><span class="muted tiny">excl. btw · ${eur(x.monthly_price_cents)} incl. btw</span></div><div class="muted tiny">${pkgBase(x)} = ${nlNum(x.hours_per_week)} u/week${x.package_discount_bp ? ` · ${nlNum(x.package_discount_bp / 100)}% pakketkorting = ${eur(Math.round(x.reference_hourly_cents * (1 - x.package_discount_bp / 10000)))} per uur excl. btw` : ''}</div></div>
      <label class="field"><span>Description</span><input class="input" name="description" value="${esc(x.description || '')}"></label>
      <div class="row between"><label class="row small" style="gap:8px"><span class="switch"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}><i></i></span>Active</label><button class="btn btn-ghost btn-sm">Save</button></div></form>`).join('')}</div>
    <div class="panel-title" style="margin:30px 0 12px">Accounts</div>
    <div class="table-wrap"><table class="table"><thead><tr><th>Company</th><th>Package</th><th>Employees</th><th>Vaste uren</th><th>Betaling</th><th>Period ends</th><th>Renewal</th><th>Status</th></tr></thead><tbody>
    ${a.accounts.map((x) => `<tr class="clickable" data-href="#/corporate/${x.id}"><td>${esc(x.name)} ${sampleBadge(x.is_sample)}<div class="muted tiny">${esc(x.billing_email)}</div></td><td>${esc(x.package_name)}<div class="muted tiny">${eur(exVat(x.monthly_price_cents))}/maand excl. btw</div></td><td>${x.employees}${x.invited ? ` <span class="muted">(+${x.invited} invited)</span>` : ''}</td><td>${plannedCell(x.id, x.planned_minutes_per_week, x.hours_per_week)}</td><td>${x.payment ? `${payBadge(x.payment)}<div class="muted tiny" style="margin-top:4px">${x.payment.state.startsWith('paid') ? `laatste: ${fmt.date(x.payment.due_at)}` : `uiterlijk ${fmt.date(x.payment.due_at)}`}</div>` : '—'}</td><td class="muted">${fmt.date(x.current_period_end)}</td><td>${x.auto_renew ? 'Auto' : 'Manual'}</td><td>${statusB(x.status)}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No corporate accounts yet.</td></tr>'}</tbody></table></div>`;
  view.querySelectorAll('[data-href]').forEach((tr) => tr.onclick = (e) => { if (e.target.closest('[data-stop]')) return; location.hash = tr.dataset.href; });
  view.querySelectorAll('[data-pkg]').forEach((f) => f.onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { await api('PATCH', `/api/admin/corporate/packages/${f.dataset.pkg}`, formData(f)); toast('Package saved'); } catch (err) { toastErr(err); } }); });
  $('#newAcc').onclick = () => sheet(`<form class="stack" id="nf" style="--gap:14px"><h3 class="h3">New corporate account</h3>
    <label class="field"><span>Company name</span><input class="input" name="name" required></label><div class="grid grid-2"><label class="field"><span>VAT number</span><input class="input" name="vat_number"></label><label class="field"><span>Contact name</span><input class="input" name="contact_name"></label></div>
    <label class="field"><span>Billing email</span><input class="input" type="email" name="billing_email" required></label>
    <label class="field"><span>Package</span><select class="input" name="package_id">${p.packages.filter((x) => x.active).map((x) => `<option value="${x.id}">${esc(x.name)} — ${pkgShape(x)} · ${eur(exVat(x.monthly_price_cents))}/maand excl. btw</option>`).join('')}</select></label>
    <label class="field"><span>Company administrator email (receives an invitation)</span><input class="input" type="email" name="admin_email"></label>
    <label class="field"><span>Deurcode van het bedrijf (4–10 cijfers, leeg = willekeurige code)</span><input class="input" name="access_pin" inputmode="numeric" pattern="\\d{4,10}" maxlength="10" autocomplete="off" placeholder="bv. 482915"></label>
    <p class="muted tiny" style="margin:0">The first monthly period starts today and its invoice is generated automatically. Daarna kies je meteen de vaste uren in het weekrooster.</p><button class="btn btn-gold">Aanmaken &amp; vaste uren kiezen</button></form>`, {
    onMount: (el, close) => { $('#nf', el).onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { const r = await api('POST', '/api/admin/corporate/accounts', formData(e.target)); close(); go(`/corporate/${r.id}/plan?new=1`); } catch (err) { toastErr(err); } }); }; },
  });
}
async function corporateDetail({ id }) {
  header('Corporate account', `<a class="btn btn-ghost btn-sm" href="#/corporate">${icon('back', 16)} All accounts</a>`);
  load();
  const [s, p, plan] = await Promise.all([api('GET', `/api/admin/corporate/accounts/${id}`), api('GET', '/api/admin/corporate/packages'), api('GET', `/api/admin/corporate/accounts/${id}/plan`)]);
  const a = s.account;
  view.innerHTML = `<div class="row wrap between"><div><h2 class="display" style="font-size:44px">${esc(a.name)}</h2><div class="muted">${esc(a.package_name)} · ${pkgShape(a)} · ${eur(exVat(a.monthly_price_cents))}/maand excl. btw${a.employee_code ? ` · employee code <b class="gold">${esc(a.employee_code)}</b>` : ''}</div></div>
    <div class="row" style="gap:8px">${statusB(a.status)}<button class="btn btn-ghost btn-sm" id="renew">Renew period &amp; invoice</button></div></div>
    <div class="grid grid-4" style="margin-top:20px">${stat('Vaste uren per week', `${nlNum(plan.rules.reduce((t, x) => t + (hmM(x.end_time) - hmM(x.start_time)), 0) / 60)} u`, `van ${nlNum(a.hours_per_week)} u in het pakket`)}${stat('Employees', s.employees.filter((e) => e.status === 'active').length, `${s.employees.filter((e) => e.status === 'invited').length} invited`)}${stat('Period ends', fmt.date(a.current_period_end), a.auto_renew ? 'auto-renews' : 'manual renewal')}${stat('Betaling', s.invoices.some((i) => i.state === 'overdue') ? `<span style="color:#e88a8a">Te laat</span>` : s.invoices.some((i) => i.state === 'open') ? 'Open' : 'In orde', s.invoices.filter((i) => i.state === 'overdue').length ? `${s.invoices.filter((i) => i.state === 'overdue').length} factuur te laat` : (() => { const n = s.invoices.filter((i) => i.state === 'open').sort((x, y) => x.due_at - y.due_at)[0]; return n ? `volgende uiterlijk ${fmt.date(n.due_at)}` : 'alles betaald'; })())}</div>
    <div class="grid grid-2" style="margin-top:16px;align-items:start">
      <div class="stack">
        <form class="card stack" id="ed" style="--gap:12px"><span class="panel-title">Account</span>
          <div class="grid grid-2"><label class="field"><span>Name</span><input class="input" name="name" value="${esc(a.name)}"></label><label class="field"><span>Billing email</span><input class="input" name="billing_email" value="${esc(a.billing_email)}"></label>
          <label class="field"><span>VAT number</span><input class="input" name="vat_number" value="${esc(a.vat_number || '')}"></label><label class="field"><span>Contact</span><input class="input" name="contact_name" value="${esc(a.contact_name || '')}"></label>
          <label class="field"><span>Package</span><select class="input" name="package_id">${p.packages.map((x) => `<option value="${x.id}" ${x.id === a.package_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
          <label class="field"><span>Status</span><select class="input" name="status">${['active', 'paused', 'cancelled'].map((x) => `<option ${x === a.status ? 'selected' : ''}>${x}</option>`).join('')}</select></label></div>
          <label class="row small" style="gap:8px"><span class="switch"><input type="checkbox" name="auto_renew" ${a.auto_renew ? 'checked' : ''}><i></i></span>Auto-renew monthly</label><button class="btn btn-ghost btn-sm">Save</button></form>
        <div class="card"><div class="card-head"><span class="panel-title">Employees</span></div>
          <form class="input-group" id="inv"><input class="input" type="email" name="email" placeholder="employee@company.com" required><select class="input" name="role" style="max-width:150px"><option value="employee">Employee</option><option value="admin">Company admin</option></select><button class="btn btn-gold btn-sm">Invite</button></form>
          <div class="list" style="margin-top:10px">${s.employees.map((e) => `<div class="list-row"><div class="grow"><div>${e.first_name ? esc(`${e.first_name} ${e.last_name}`) : esc(e.email)}</div><div class="muted tiny">${esc(e.email)} · ${e.role}</div></div>${statusB(e.status)}<button class="btn btn-text small" data-rm="${e.id}">Remove</button></div>`).join('') || '<div class="muted small">No employees.</div>'}</div></div>
      </div>
      <div class="stack">
        <div class="card"><div class="card-head"><span class="panel-title">Deurcode bedrijf</span><button class="btn btn-text small" id="newPin">Code wijzigen</button></div>
          <div class="row" style="gap:18px;align-items:center"><div class="display gold" style="font-size:44px;letter-spacing:.18em">${esc(s.access.pin)}</div>
            <div class="grow small">${a.status !== 'active' ? '<span class="badge badge-err">Werkt niet: bedrijf niet actief</span>' : s.access.current ? '<span class="badge badge-ok">Nu geldig</span>' : s.access.next ? `Volgende keer geldig: <b style="font-weight:500">${fmt.dayShort(s.access.next.start_at)} ${fmt.time(s.access.next.start_at - s.access.early_entry_minutes * 60000)}</b>` : '<span class="muted">Nog geen vaste uren ingepland</span>'}</div></div>
          <p class="muted tiny" style="margin:10px 0 0">Eén code voor het hele bedrijf, die de werknemers onderling delen. Ze opent de deur alleen tijdens de vaste uren van dit bedrijf (${s.access.early_entry_minutes} min vooraf tot ${s.access.grace_minutes} min na afloop) en zolang het bedrijf actief is. De werknemers zien de code in de app onder Bedrijf.</p></div>
        <div class="card"><div class="card-head"><span class="panel-title">Facturen &amp; betalingen</span><span class="muted tiny">uiterlijk de laatste dag van de vorige maand</span></div><div class="list" style="margin-top:8px">${s.invoices.map((i) => `<div class="list-row" style="display:block">
          <div class="row between" style="gap:10px"><div><b style="font-weight:500">${esc(i.number)}</b> <span class="muted small">· ${fmt.date(i.period_start)} – ${fmt.date(i.period_end)}</span></div><div class="row" style="gap:10px"><b style="font-weight:500" class="num">${eur(i.amount_cents)}</b>${payBadge(i)}</div></div>
          <div class="muted tiny" style="margin-top:4px">${eur(i.net_cents)} + btw ${eur(i.vat_cents)}${i.due_at ? ` · ${payLine(i)}` : ''}${i.reminder_sent_at && i.status === 'open' ? ' · herinnering verstuurd' : ''}</div>
          ${i.status === 'open' ? `<div class="row" style="gap:6px;margin-top:8px"><button class="btn btn-gold btn-sm" data-paid="${i.id}">Betaald</button><button class="btn btn-text small" data-inv="${i.id}" data-act="send">${i.state === 'overdue' ? 'Herinnering mailen' : 'Mailen'}</button><button class="btn btn-text small" data-inv="${i.id}" data-act="void">Vervallen</button></div>` : i.status === 'paid' ? `<div style="margin-top:6px"><button class="btn btn-text small" data-inv="${i.id}" data-act="unpaid">Toch niet betaald</button></div>` : ''}</div>`).join('') || '<div class="muted small">No invoices.</div>'}</div></div>
        <div class="card"><div class="card-head"><span class="panel-title">Vaste uren</span><a class="btn btn-gold btn-sm" href="#/corporate/${id}/plan">${icon('calendar', 14)} ${plan.rules.length ? 'Vaste uren wijzigen' : 'Vaste uren inplannen'}</a></div>
          <p class="muted tiny" style="margin:0 0 6px">Staan elke week vast in de kalender tot het bedrijf opzegt (status ‘cancelled’).</p><div class="list">${plan.rules.length ? plan.rules.sort((x, y) => Object.keys(WD).indexOf(x.weekday) - Object.keys(WD).indexOf(y.weekday) || x.start_time.localeCompare(y.start_time)).map((x) => `<div class="list-row"><span class="grow" style="text-transform:capitalize">elke ${WD[x.weekday]}</span><span class="num">${x.start_time}–${x.end_time}</span></div>`).join('') : '<div class="muted small">Nog geen vaste uren ingepland. Klik op <b>Vaste uren inplannen</b> en duid de afgesproken uren aan in het weekrooster.</div>'}</div></div>
      </div></div>`;
  $('#ed').onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target); const btn = e.submitter;
    if (d.status === 'cancelled' && a.status !== 'cancelled' && !(await confirmSheet({ title: 'Bedrijf opzeggen?', body: 'De vaste uren van dit bedrijf verdwijnen uit de kalender en alle komende uren worden weer vrij voor klanten.', confirm: 'Opzeggen', danger: true }))) return;
    busy(btn, async () => { try { const r = await api('PATCH', `/api/admin/corporate/accounts/${id}`, d); toast(r.freed ? `Opgezegd · ${r.freed} uur vrijgegeven` : 'Saved'); corporateDetail({ id }); } catch (err) { toastErr(err); } });
  };
  $('#inv').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { try { await api('POST', `/api/admin/corporate/accounts/${id}/invite`, formData(e.target)); toast('Invitation sent'); corporateDetail({ id }); } catch (err) { toastErr(err); } }); };
  $('#newPin').onclick = () => sheet(`<form class="stack" id="pf" style="--gap:14px"><h3 class="h3">Deurcode wijzigen</h3>
      <label class="field"><span>Nieuwe deurcode (4 tot 10 cijfers)</span><input class="input display" name="pin" inputmode="numeric" pattern="\\d{4,10}" maxlength="10" value="${esc(s.access.pin)}" style="font-size:28px;letter-spacing:.2em" required autocomplete="off"></label>
      <p class="muted tiny" style="margin:0">De huidige code werkt meteen niet meer. Laat de nieuwe code aan het bedrijf weten; werknemers zien ze ook in de app.</p>
      <div class="row" style="gap:10px"><button class="btn btn-gold">Opslaan</button><button type="button" class="btn btn-ghost" id="rnd">Willekeurige code maken</button></div></form>`, {
    onMount: (el, close) => {
      const save = (body, btn) => busy(btn, async () => { try { const x = await api('POST', `/api/admin/corporate/accounts/${id}/access-pin`, body); close(); toast(`Deurcode opgeslagen: ${x.pin}`); corporateDetail({ id }); } catch (err) { toastErr(err); } });
      $('#pf', el).onsubmit = (e) => { e.preventDefault(); save({ pin: e.target.pin.value.trim() }, e.submitter); };
      $('#rnd', el).onclick = (e) => save({}, e.currentTarget);
    },
  });
  $('#renew').onclick = async () => { if (await confirmSheet({ title: 'Renew this account?', body: 'Extends the period by one month and generates a new invoice.', confirm: 'Renew' })) { await api('POST', `/api/admin/corporate/accounts/${id}/renew`, {}).catch(toastErr); corporateDetail({ id }); } };
  view.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () => { if (await confirmSheet({ title: 'Remove employee?', body: 'They lose access to company hours.', confirm: 'Remove', danger: true })) { await api('POST', `/api/admin/corporate/accounts/${id}/employees/${b.dataset.rm}/remove`, {}).catch(toastErr); corporateDetail({ id }); } });
  view.querySelectorAll('[data-inv]').forEach((b) => b.onclick = () => busy(b, async () => { await api('POST', `/api/admin/corporate/invoices/${b.dataset.inv}/${b.dataset.act}`, {}).catch(toastErr); toast(b.dataset.act === 'send' ? 'Gemaild' : 'Done'); corporateDetail({ id }); }));
  view.querySelectorAll('[data-paid]').forEach((b) => b.onclick = () => markPaid({ ...s.invoices.find((i) => i.id === +b.dataset.paid), company: a.name }, () => corporateDetail({ id })));
}

/** Weekly fixed hours of one company: click or drag hours in a Mon–Sun grid; saving blocks them every week. */
async function corporatePlan({ id }, q = {}) {
  header('Vaste uren inplannen', `<a class="btn btn-ghost btn-sm" href="#/corporate/${id}">${icon('back', 16)} Naar het bedrijf</a>`);
  load();
  const P = await api('GET', `/api/admin/corporate/accounts/${id}/plan`);
  const a = P.account; const per = P.duration_minutes / 60;
  const sel = new Set(P.days.flatMap((d) => d.slots.filter((s) => s.mine).map((s) => `${d.weekday} ${s.time}`)));
  const initial = new Set(sel);
  const times = [...new Set(P.days.flatMap((d) => d.slots.map((s) => s.time)))].sort();
  const cell = (d, t) => {
    const s = d.slots.find((x) => x.time === t);
    if (!s) return '<div class="wc wc-closed"></div>';
    if (s.taken) return `<div class="wc wc-blocked" style="cursor:not-allowed" title="Al vast voor ${esc(s.taken)}"><span>${esc(s.taken)}</span></div>`;
    return `<div class="wc wc-free" data-k="${d.weekday} ${t}" title="${WD[d.weekday]} ${tRange(t, P.duration_minutes)}"></div>`;
  };
  view.innerHTML = `${q.new ? `<div class="notice" style="margin-bottom:16px">${icon('check', 18)}<div class="grow small"><b>${esc(a.name)} is aangemaakt.</b> Kies nu de vaste uren die jullie samen hebben afgesproken. Ze worden elke week automatisch geblokkeerd en blijven vast staan tot het bedrijf opzegt. <a class="gold" href="#/corporate/${id}">Later inplannen</a></div></div>` : ''}
    <div class="row wrap between" style="gap:14px;margin-bottom:16px"><div><h2 class="display" style="font-size:38px">${esc(a.name)}</h2><div class="muted">${esc(a.package_name)} · ${pkgShape(a)} · ${a.hours_per_week} u per week in het pakket</div></div>
      <div class="plan-count"><div class="display" id="pc"></div><div class="mini-track"><i id="pbar"></i></div><div class="muted tiny" id="pmsg"></div></div></div>
    <div class="wc-legend"><span><i class="lg wc-free"></i>Vrij</span><span><i class="lg wc-free sel" style="border:1px solid var(--gold);background:rgba(197,164,90,.22)"></i>Vaste uren ${esc(a.name)}</span><span><i class="lg wc-blocked"></i>Al vast voor iemand anders</span><span class="muted">Klik of sleep over de uren, maximaal ${nlNum(a.hours_per_week)} u (het pakket). Dit vaste weekrooster geldt elke week, tot het bedrijf opzegt.</span></div>
    <div class="wc-wrap"><div class="wc-grid" style="grid-template-columns:96px repeat(7, minmax(92px, 1fr))">
      <div class="wc-h"></div>${P.days.map((d) => `<div class="wc-h"><b style="text-transform:capitalize">${WD[d.weekday]}</b></div>`).join('')}
      ${times.map((t) => `<div class="wc-t">${tRange(t, P.duration_minutes)}</div>${P.days.map((d) => cell(d, t)).join('')}`).join('')}
    </div></div>
    <div class="wc-bar"><div class="row wrap grow" style="gap:10px">
      <label class="field" style="width:170px"><span>Vanaf</span><input class="input" type="date" id="pFrom" value="${todayStr()}"></label>
      <label class="field grow" style="min-width:180px"><span>Notitie (optioneel)</span><input class="input" id="pNote" value="Teamtraining"></label></div>
      <button class="btn btn-text small" id="pReset">Ongedaan maken</button><button class="btn btn-gold" id="pSave">${icon('lock', 14)} Opslaan &amp; blokkeren</button></div>`;
  const refresh = () => {
    view.querySelectorAll('[data-k]').forEach((c) => c.classList.toggle('sel', sel.has(c.dataset.k)));
    const h = sel.size * per; const goal = a.hours_per_week;
    $('#pc').textContent = `${nlNum(h)} u / ${nlNum(goal)} u`;
    $('#pbar').style.width = `${Math.min(100, goal ? (h / goal) * 100 : 0)}%`;
    $('#pmsg').textContent = h < goal ? `Nog ${nlNum(goal - h)} u in te plannen` : h > goal ? `${nlNum(h - goal)} u te veel — haal uren weg (maximum ${nlNum(goal)} u)` : 'Maximum bereikt · pakket volledig ingepland';
    $('#pmsg').style.color = h > goal ? '#e88a8a' : '';
    view.querySelector('.wc-grid').classList.toggle('plan-full', h >= goal);
    const changed = sel.size !== initial.size || [...sel].some((k) => !initial.has(k));
    $('#pSave').disabled = !changed || h > goal;
  };
  // never more hours than the package: adding stops at the limit
  const maxSlots = Math.floor((a.hours_per_week * 60) / P.duration_minutes + 1e-9);
  let drag = null; let warned = false;
  const apply = (c) => {
    const k = c.dataset.k;
    if (drag === 'remove') { sel.delete(k); return; }
    if (sel.has(k)) return;
    const deny = (msg) => { if (!warned) { warned = true; toast(msg); c.classList.add('wc-deny'); setTimeout(() => c.classList.remove('wc-deny'), 400); } };
    if (a.days_per_week && a.session_hours) {
      const [wd, t] = k.split(' '); const mins = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
      const same = [...sel].filter((x) => x.startsWith(`${wd} `)).map((x) => mins(x.split(' ')[1]));
      const days = new Set([...sel].map((x) => x.split(' ')[0]));
      if (!same.length && days.size >= a.days_per_week) return deny(`Het ${a.package_name}-pakket is ${a.days_per_week} ${a.days_per_week === 1 ? 'dag' : 'dagen'} per week. Haal eerst een dag weg.`);
      if (same.length * P.duration_minutes >= a.session_hours * 60) return deny(`Per dag is het één sessie van ${nlNum(a.session_hours)} u.`);
      if (same.length && !same.some((m) => Math.abs(m - mins(t)) === P.duration_minutes)) return deny(`Per dag is het één aaneengesloten sessie van ${nlNum(a.session_hours)} u: kies een uur net voor of na het gekozen uur.`);
    }
    if (sel.size >= maxSlots) { if (!warned) { warned = true; toast(`Maximum bereikt: het ${a.package_name}-pakket heeft ${nlNum(a.hours_per_week)} u per week. Haal eerst een uur weg om een ander te kiezen.`); c.classList.add('wc-deny'); setTimeout(() => c.classList.remove('wc-deny'), 400); } return; }
    sel.add(k);
  };
  view.querySelectorAll('[data-k]').forEach((c) => {
    c.addEventListener('pointerdown', (e) => { e.preventDefault(); warned = false; drag = sel.has(c.dataset.k) ? 'remove' : 'add'; apply(c); refresh(); });
    c.addEventListener('pointerenter', () => { if (drag) { apply(c); refresh(); } });
  });
  window.addEventListener('pointerup', () => { drag = null; });
  $('#pReset').onclick = () => { sel.clear(); initial.forEach((k) => sel.add(k)); refresh(); };
  $('#pSave').onclick = (e) => busy(e.currentTarget, async () => {
    try {
      const hours = [...sel].map((k) => { const [weekday, time] = k.split(' '); return { weekday, time }; });
      const r = await api('PUT', `/api/admin/corporate/accounts/${id}/plan`, { hours, valid_from: $('#pFrom').value, note: $('#pNote').value });
      const msg = `${r.created} tijdslot(s) geblokkeerd${r.freed ? ` · ${r.freed} vrijgegeven` : ''}`;
      if (r.conflicts.length) {
        sheet(`<h3 class="h3" style="font-size:24px;margin:0 0 8px">Opgeslagen — ${r.conflicts.length} uur al geboekt</h3><p class="muted small">${msg}. Deze uren waren al door klanten geboekt en zijn niet geblokkeerd. Spreek een ander uur af of verplaats de boeking:</p>
          <div class="list">${r.conflicts.map((c) => `<a class="list-row" href="#/calendar?date=${c.date}" data-close><span class="grow" style="text-transform:capitalize">${fmt.day(dateNoon(c.date))}</span><span>${c.time}</span></a>`).join('')}</div>
          <button class="btn btn-gold btn-block" data-close style="margin-top:14px">OK</button>`);
      } else toast(`Vaste uren opgeslagen · ${msg}`);
      go(`/corporate/${id}`);
    } catch (err) { toastErr(err); }
  });
  refresh();
}

// ------------------------------------------------------------------ access
async function accessPage() {
  header('Access control');
  const r = await api('GET', '/api/admin/access');
  const pv = r.provider;
  view.innerHTML = `<div class="grid grid-3">
      ${stat('Lock provider', `<span style="font-size:26px">${esc(pv.label)}</span>`, pv.hardware_connected ? 'Connected' : 'Not connected — integration-ready')}
      ${stat('Device endpoint', pv.verify_endpoint_ready ? 'Ready' : 'Off', pv.verify_endpoint_ready ? 'POST /api/access/verify with X-Device-Key' : 'Set ACCESS_DEVICE_KEY to enable')}
      ${stat('Active & scheduled credentials', r.credentials.filter((c) => ['active', 'scheduled'].includes(c.state)).length, `entry ${r.settings.early_entry_minutes} min early · ${r.settings.grace_minutes} min grace`)}</div>
    ${!pv.hardware_connected ? `<div class="notice" style="margin-top:16px">${icon('door', 18)}<div class="small">No physical door is controlled yet. Every confirmed booking already receives a unique, time-limited PIN and QR credential that is invalidated on cancellation. To connect hardware, choose a provider in Settings → Access and supply: ${pv.needs.length ? pv.needs.map((n) => `<code>${esc(n)}</code>`).join(', ') : 'a supported lock'} (see docs/INTEGRATIONS.md).</div></div>` : ''}
    <div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,2fr);margin-top:16px;align-items:start">
      <form class="card stack" id="val" style="--gap:12px"><span class="panel-title">Validate a credential</span><p class="muted small" style="margin:0">Runs the exact door-side check (time window, revocation, booking status). Logged as an admin test — it does not open any door.</p>
        <label class="field"><span>PIN</span><input class="input" name="pin" inputmode="numeric"></label><button class="btn btn-ghost btn-sm">Validate</button><div id="vr"></div></form>
      <div class="card"><span class="panel-title">Credentials (upcoming &amp; last 24 h)</span><div class="table-wrap" style="border:0;margin-top:8px"><table class="table"><thead><tr><th>Customer</th><th>Booking</th><th>PIN</th><th>Window</th><th>State</th><th></th></tr></thead><tbody>
        ${r.credentials.map((c) => `<tr><td>${esc(`${c.first_name || ''} ${c.last_name || ''}`)}</td><td><a href="#/bookings/${c.reservation_id}">${esc(c.reference)}</a></td><td class="num">${esc(c.pin)}</td><td class="muted">${fmt.dayShort(c.valid_from)} ${fmt.time(c.valid_from)}–${fmt.time(c.valid_until)}</td><td>${statusB(c.state)}</td><td>${["active","scheduled"].includes(c.state) ? `<button class="btn btn-text small" data-rev="${c.id}">Revoke</button>` : ''}</td></tr>`).join('') || '<tr><td class="muted">None</td></tr>'}</tbody></table></div></div></div>
    <div class="card" style="margin-top:16px"><span class="panel-title">Access log</span><div class="table-wrap" style="border:0;margin-top:8px"><table class="table"><thead><tr><th>Time</th><th>Source</th><th>Method</th><th>Customer</th><th>Result</th><th>Reason</th></tr></thead><tbody>
      ${r.events.map((e) => `<tr><td class="muted">${fmt.dateTime(e.at)}</td><td>${esc(e.source)}</td><td>${esc(e.method === 'company_pin' ? 'bedrijfscode' : e.method || '')}</td><td>${e.company ? `${icon('building', 13)} ${esc(e.company)}` : esc(`${e.first_name || ''} ${e.last_name || ''}`)}</td><td>${statusB(e.result)}</td><td class="muted">${esc(e.reason)}</td></tr>`).join('') || '<tr><td class="muted">No events.</td></tr>'}</tbody></table></div></div>`;
  $('#val').onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { const x = await api('POST', '/api/admin/access/validate', formData(e.target)); $('#vr').innerHTML = `${statusB(x.result)} <span class="muted small">${esc(x.reason)}</span>`; }); };
  view.querySelectorAll('[data-rev]').forEach((b) => b.onclick = async () => { await api('POST', `/api/admin/access/${b.dataset.rev}/revoke`, {}); toast('Revoked'); accessPage(); });
}

// ------------------------------------------------------------------ notifications & messages
async function notifications() {
  header('Notifications', '<button class="btn btn-ghost btn-sm" id="rem">Run reminders now</button>');
  const r = await api('GET', '/api/admin/notifications');
  view.innerHTML = `${r.email_mode === 'log' ? `<div class="notice notice-gold" style="margin-bottom:16px">${icon('mail', 18)}<div>SMTP is not configured: emails are <b>stored, not sent</b> (status "logged"). Set <code>SMTP_HOST</code>, <code>SMTP_USER</code>, <code>SMTP_PASS</code> and <code>MAIL_FROM</code> to deliver them.</div></div>` : ''}
    <div class="table-wrap"><table class="table"><thead><tr><th>Date</th><th>To</th><th>Template</th><th>Subject</th><th>Status</th></tr></thead><tbody>
    ${r.notifications.map((n) => `<tr class="clickable" data-n="${n.id}"><td class="muted">${fmt.dateTime(n.created_at)}</td><td>${esc(n.to_address || '')}</td><td><span class="badge">${esc(n.template)}</span></td><td>${esc(n.subject)}</td><td>${statusB(n.status)}</td></tr>`).join('')}</tbody></table></div>`;
  $('#rem').onclick = async () => { const x = await api('POST', '/api/admin/notifications/run-reminders', {}); toast(`${x.sent} reminder(s) queued`); };
  view.querySelectorAll('[data-n]').forEach((tr) => tr.onclick = async () => {
    const { notification: n } = await api('GET', `/api/admin/notifications/${tr.dataset.n}`);
    const ov = document.createElement('div'); ov.className = 'overlay'; ov.innerHTML = `<div class="sheet" style="width:min(680px,100%)"><div class="row between"><b>${esc(n.subject)}</b><button class="icon-btn" data-x>${icon('close', 14)}</button></div><iframe sandbox="" style="width:100%;height:60vh;border:0;margin-top:14px;border-radius:12px;background:#080808"></iframe></div>`;
    document.body.append(ov); ov.querySelector('iframe').srcdoc = n.body_html || esc(n.body_text);
    ov.onclick = (e) => { if (e.target === ov || e.target.closest('[data-x]')) ov.remove(); };
  });
}
async function messages() {
  header('Messages');
  const r = await api('GET', '/api/admin/messages');
  view.innerHTML = r.messages.length ? `<div class="stack">${r.messages.map((m) => `<div class="card"><div class="row between"><div><b style="font-weight:500">${esc(m.name)}</b> <a class="muted small" href="mailto:${esc(m.email)}">${esc(m.email)}</a></div><div class="row" style="gap:8px"><span class="muted small">${fmt.dateTime(m.created_at)}</span>${m.handled ? '<span class="badge badge-ok">handled</span>' : `<button class="btn btn-ghost btn-sm" data-h="${m.id}">Mark handled</button>`}</div></div>${m.subject ? `<div class="gold small" style="margin-top:8px">${esc(m.subject)}</div>` : ''}<p style="white-space:pre-wrap;margin-bottom:0">${esc(m.message)}</p></div>`).join('')}</div>` : '<div class="empty">No messages from the contact form yet.</div>';
  view.querySelectorAll('[data-h]').forEach((b) => b.onclick = async () => { await api('POST', `/api/admin/messages/${b.dataset.h}/handled`, {}); messages(); });
}

// ------------------------------------------------------------------ settings
async function settings() {
  header('Settings');
  const { settings: S, system: sys } = await api('GET', '/api/admin/settings');
  const num = (g, k, label, extra = '') => `<label class="field"><span>${label}</span><input class="input" type="number" name="${k}" value="${S[g][k]}" ${extra}></label>`;
  const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  view.innerHTML = `<div class="card" style="margin-bottom:16px"><span class="panel-title">System status</span><div class="grid grid-4" style="margin-top:12px">
      <div><div class="muted tiny">Payments</div><div>${sys.payment_provider === 'stripe' ? `Stripe (${sys.payment_mode})` : sys.payment_provider === 'test' ? '<span class="badge badge-test">Test mode</span>' : 'Disabled'}</div><div class="muted tiny">Webhook: ${sys.stripe_webhook_configured ? 'configured' : 'not configured'}</div></div>
      <div><div class="muted tiny">Email</div><div>${sys.email_mode === 'smtp' ? 'SMTP delivery' : 'Stored only (SMTP not set)'}</div></div>
      <div><div class="muted tiny">Door access</div><div>${esc(sys.access.label)}</div></div><div><div class="muted tiny">App URL · timezone</div><div class="small">${esc(sys.app_url)} · ${esc(sys.timezone)}</div></div></div></div>
    <div class="settings-grid">
      <form class="card stack" data-g="pricing" style="--gap:12px"><span class="panel-title">Pricing &amp; VAT</span>
        <label class="field"><span>Hourly price incl. VAT (€)</span><input class="input" type="number" step="0.01" data-cents="hourly_price_cents" value="${S.pricing.hourly_price_cents / 100}"></label>
        <label class="field"><span>VAT rate (%)</span><input class="input" type="number" step="0.01" data-bp="vat_rate_bp" value="${S.pricing.vat_rate_bp / 100}"></label>
        <p class="muted tiny" style="margin:0">Changes apply to new bookings. Existing reservations keep the price and VAT rate they were booked with.</p><button class="btn btn-gold btn-sm">Save pricing</button></form>
      <form class="card stack" data-g="booking" style="--gap:12px"><span class="panel-title">Booking rules</span><div class="grid grid-2">
        ${num('booking', 'duration_minutes', 'Session duration (min)')}${num('booking', 'slot_interval_minutes', 'Slot interval (min)')}${num('booking', 'max_participants', 'Max participants (open)')}${num('booking', 'horizon_days', 'Book ahead (days)')}${num('booking', 'min_notice_minutes', 'Minimum notice (min)')}${num('booking', 'shared_join_cutoff_minutes', 'Join cut-off before start (min)')}</div><button class="btn btn-gold btn-sm">Save rules</button></form>
      <form class="card stack" data-g="opening_hours" style="--gap:6px"><div class="row between"><span class="panel-title">Opening hours</span><button type="button" class="btn btn-text small" id="open247">24/7 open</button></div><p class="muted tiny" style="margin:0">Sluiting 00:00 = middernacht (einde van de dag). 00:00 – 00:00 = de hele dag open.</p>${days.map((d) => `<div class="hours-row"><span class="small" style="text-transform:capitalize">${d}</span><input class="input" type="time" name="${d}.open" value="${S.opening_hours[d].open}"><input class="input" type="time" name="${d}.close" value="${S.opening_hours[d].close === '24:00' ? '00:00' : S.opening_hours[d].close}"><label class="row tiny" style="gap:6px"><input type="checkbox" name="${d}.closed" ${S.opening_hours[d].closed ? 'checked' : ''}>Closed</label></div>`).join('')}<button class="btn btn-gold btn-sm">Save hours</button></form>
      <form class="card stack" data-g="cancellation" style="--gap:12px"><span class="panel-title">Cancellation &amp; refunds</span><div class="grid grid-2">
        ${num('cancellation', 'full_refund_hours', 'Full refund if ≥ hours before')}${num('cancellation', 'partial_refund_hours', 'Partial refund if ≥ hours before')}${num('cancellation', 'partial_refund_percent', 'Partial refund %')}${num('cancellation', 'corporate_restore_hours', 'Company hours restored if ≥ hours')}</div><button class="btn btn-gold btn-sm">Save policy</button></form>
      <form class="card stack" data-g="goals" style="--gap:12px"><span class="panel-title">Doelen &amp; kosten (excl. btw)</span><div class="grid grid-2">
        <label class="field"><span>1. Werkingskosten per maand (€)</span><input class="input" type="number" step="1" data-cents="costs_base_cents" value="${S.goals.costs_base_cents / 100}"></label>
        <label class="field"><span>2. Lening: afbetaling per maand (€) — 1 + 2 = break-even</span><input class="input" type="number" step="1" data-cents="loan_cents" value="${(S.goals.loan_cents || 0) / 100}"></label>
        <label class="field"><span>3. Jouw loon per maand, kost voor de BV (€)</span><input class="input" type="number" step="1" data-cents="own_salary_cents" value="${S.goals.own_salary_cents / 100}"></label>
        <div class="field"><span>Break-even (1 + 2) · met loon (1 + 2 + 3)</span><div class="input" style="display:flex;align-items:center">${e0(S.goals.costs_base_cents + (S.goals.loan_cents || 0))} · ${e0(S.goals.costs_base_cents + (S.goals.loan_cents || 0) + S.goals.own_salary_cents)}</div></div>
        <label class="field"><span>Slechte maand onder (€)</span><input class="input" type="number" step="1" data-cents="bad_month_cents" value="${S.goals.bad_month_cents / 100}"></label>
        ${num('goals', 'target_hours_per_day', 'Doel: verhuurde uren per dag')}${num('goals', 'ultimate_hours_per_day', 'Ultiem doel: uren per dag')}${num('goals', 'open_days_per_month', 'Verhuurdagen per maand')}${num('goals', 'open_days_per_week', 'Verhuurdagen per week')}</div>
        <p class="muted tiny" style="margin:0">Alles wordt vergeleken met de omzet excl. btw. Te zien bovenaan het Overzicht.</p><button class="btn btn-gold btn-sm">Doelen opslaan</button></form>
      <form class="card stack" data-g="wallet" style="--gap:12px"><span class="panel-title">Wallet</span><div class="grid grid-2">
        <label class="field"><span>Minimum top-up (€)</span><input class="input" type="number" step="1" data-cents="min_topup_cents" value="${S.wallet.min_topup_cents / 100}"></label>
        <label class="field"><span>Maximum top-up (€)</span><input class="input" type="number" step="1" data-cents="max_topup_cents" value="${S.wallet.max_topup_cents / 100}"></label>
        <label class="field"><span>Maximum balance (€)</span><input class="input" type="number" step="1" data-cents="max_balance_cents" value="${S.wallet.max_balance_cents / 100}"></label>
        <label class="field"><span>Quick amounts (€, comma-separated)</span><input class="input" data-eurlist="presets_cents" value="${S.wallet.presets_cents.map((c) => c / 100).join(', ')}"></label></div>
        <p class="muted tiny" style="margin:0">Card fees are charged per top-up, so a higher minimum keeps fees low. Refunds go back to the wallet without card fees.</p><button class="btn btn-gold btn-sm">Save wallet</button></form>
      <form class="card stack" data-g="access" style="--gap:12px"><span class="panel-title">Access</span><div class="grid grid-2">
        ${num('access', 'early_entry_minutes', 'QR/PIN visible & door open (min before start)')}${num('access', 'grace_minutes', 'Grace after end (min)')}${num('access', 'pin_length', 'PIN length')}<label class="field"><span>Door ID</span><input class="input" name="door_id" value="${esc(S.access.door_id)}"></label></div>
        <label class="field"><span>Lock provider</span><select class="input" name="provider">${['none', 'nuki', 'salto_ks', 'igloohome', 'custom_webhook'].map((p) => `<option ${S.access.provider === p ? 'selected' : ''} value="${p}">${p}</option>`).join('')}</select></label><button class="btn btn-gold btn-sm">Save access</button></form>
      <form class="card stack" data-g="notifications" style="--gap:12px"><span class="panel-title">Notifications</span>${num('notifications', 'reminder_hours_before', 'Reminder (hours before)')}
        <label class="row small" style="gap:8px"><span class="switch"><input type="checkbox" name="email_enabled" ${S.notifications.email_enabled ? 'checked' : ''}><i></i></span>Email notifications</label>
        <label class="row small" style="gap:8px"><span class="switch"><input type="checkbox" name="push_enabled" ${S.notifications.push_enabled ? 'checked' : ''}><i></i></span>Push notifications (requires VAPID setup)</label><button class="btn btn-gold btn-sm">Save</button></form>
      <form class="card stack" data-g="business" style="--gap:12px"><span class="panel-title">Business details</span>${Object.keys(S.business).map((k) => `<label class="field"><span>${k.replace('_', ' ')}</span><input class="input" name="${k}" value="${esc(S.business[k])}"></label>`).join('')}<button class="btn btn-gold btn-sm">Save</button></form>
      <div class="card stack" style="--gap:12px"><span class="panel-title">Sample data</span><p class="muted small" style="margin:0">Sample customers, bookings and payments are flagged "sample". Remove them before going live.</p><button class="btn btn-danger btn-sm" id="clr">Remove all sample data</button></div>
    </div>
    <p class="muted small" style="margin-top:16px">Corporate packages are managed under <a class="gold" href="#/corporate">Corporate</a>; discount and loyalty rules under <a class="gold" href="#/discounts">Discounts</a>.</p>`;
  const o247 = $('#open247');
  if (o247) o247.onclick = () => { const f = o247.closest('form'); f.querySelectorAll('input[type=time]').forEach((i) => { i.value = '00:00'; }); f.querySelectorAll('input[type=checkbox]').forEach((c) => { c.checked = false; }); toast('Alle dagen op 00:00 – 00:00 gezet. Klik Save hours.'); };
  view.querySelectorAll('form[data-g]').forEach((f) => f.onsubmit = (e) => {
    e.preventDefault();
    const g = f.dataset.g; const body = {};
    for (const el of f.elements) {
      if (el.dataset.cents) body[el.dataset.cents] = Math.round(Number(el.value) * 100);
      else if (el.dataset.bp) body[el.dataset.bp] = Math.round(Number(el.value) * 100);
      else if (el.dataset.eurlist) body[el.dataset.eurlist] = el.value.split(',').map((x) => Math.round(Number(x.trim()) * 100)).filter((x) => x > 0);
      else if (el.name) {
        const val = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
        if (el.name.includes('.')) { const [a, b] = el.name.split('.'); (body[a] ||= {})[b] = val; } else body[el.name] = val;
      }
    }
    busy(e.submitter, async () => { try { await api('PUT', `/api/admin/settings/${g}`, body); toast('Settings saved'); } catch (err) { toastErr(err); } });
  });
  $('#clr').onclick = async () => { if (await confirmSheet({ title: 'Remove sample data?', body: 'Deletes all sample customers, their bookings, payments and the sample corporate account. Real data is untouched.', confirm: 'Remove', danger: true })) { await api('POST', '/api/admin-tools/clear-sample', {}); toast('Sample data removed'); } };
}

// ------------------------------------------------------------------ boot
const r = await api('GET', '/api/auth/me').catch(() => ({}));
me = r.user;
if (!me || !(r.permissions || []).includes('admin.access')) loginScreen();
else {
  cfg = await api('GET', '/api/public/config');
  void cfg;
  const routes = [
    ['/', overview], ['/calendar', calendar], ['/blocks', blocksPage], ['/bookings', bookings], ['/bookings/new', newBooking], ['/bookings/:id', bookingDetail],
    ['/customers', customers], ['/customers/:id', customerDetail], ['/finance', finance], ['/discounts', discounts],
    ['/corporate', corporate], ['/corporate/:id', corporateDetail], ['/corporate/:id/plan', corporatePlan], ['/access', accessPage], ['/notifications', notifications], ['/messages', messages], ['/settings', settings],
  ].map(([p, h]) => [p, async (...a) => { try { await h(...a); } catch (err) { view.innerHTML = `<div class="notice notice-err">${esc(err.message)}</div>`; } }]);
  router(routes, renderSide)();
}
