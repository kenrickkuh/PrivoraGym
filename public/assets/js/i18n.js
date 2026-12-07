// PRIVORA translations.
// The interface is written in English; when Dutch is active every visible text is translated
// through the dictionary in i18n-nl.js (exact phrases, and phrases with numbers / amounts / times,
// which are matched with {0}, {1}… placeholders). The administrator dashboard is always Dutch.
import NL from './i18n-nl.js';

const forced = document.documentElement.dataset.forceLang;
const stored = (() => { try { return localStorage.getItem('privora_lang'); } catch { return null; } })();
export const lang = forced || (stored === 'nl' || stored === 'en' ? stored : (navigator.language || '').toLowerCase().startsWith('nl') ? 'nl' : 'en');
export const locale = lang === 'nl' ? 'nl-BE' : 'en-GB';
document.documentElement.lang = lang;

/** Switch language (customer site only). Reloads so every view renders in the new language. */
export function setLang(l, { reload = true } = {}) {
  try { localStorage.setItem('privora_lang', l); } catch { /* private mode */ }
  if (reload) location.reload();
}

const TOKEN = /€\s?-?\d[\d.,]*|−?\d{1,2}:\d{2}|[+−-]?\d+(?:[.,]\d+)?/g;
const WORDS = {
  Monday: 'maandag', Tuesday: 'dinsdag', Wednesday: 'woensdag', Thursday: 'donderdag', Friday: 'vrijdag', Saturday: 'zaterdag', Sunday: 'zondag',
  January: 'januari', February: 'februari', March: 'maart', April: 'april', May: 'mei', June: 'juni', July: 'juli', August: 'augustus',
  September: 'september', October: 'oktober', November: 'november', December: 'december',
};
const DATE_WORDS = new RegExp(`\\b(${Object.keys(WORDS).join('|')})\\b`, 'g');
const missing = new Set();
// Dutch output already on screen (re-seen by the observer) must not be translated or reported again.
const DONE = new Set(Object.values(NL).map((v) => v.replace(/\{\d\}/g, '{#}')));
if (lang === 'nl') window.__i18nMissing = missing;

function lookup(s) {
  if (NL[s] !== undefined) return NL[s];
  const vals = [];
  const key = s.replace(TOKEN, (m) => `{${vals.push(m) - 1}}`);
  if (vals.length && NL[key] !== undefined) return NL[key].replace(/\{(\d)\}/g, (_, i) => vals[i]);
  return null;
}
/** Translate one English UI string (returns it unchanged when not Dutch or unknown). */
export function t(str) {
  if (lang !== 'nl' || str == null) return str;
  const s = String(str);
  const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const core = m[2];
  if (!core || !/[A-Za-z]/.test(core)) return s;
  if (DONE.has(core.replace(TOKEN, '{#}'))) return s;
  let out = lookup(core);
  if (out === null && core.includes(' · ')) {
    const parts = core.split(' · ').map((p) => lookup(p) ?? p.replace(DATE_WORDS, (w) => WORDS[w]).replace(/ at (\d{2}:\d{2})/, ' om $1'));
    out = parts.join(' · ');
  }
  if (out === null) {
    const dated = core.replace(DATE_WORDS, (w) => WORDS[w]).replace(/ at (\d{2}:\d{2})/, ' om $1');
    if (dated !== core) out = lookup(dated) ?? dated;
  }
  if (out === null) { missing.add(core.replace(TOKEN, (x, i) => '{#}')); return s; }
  return m[1] + out + m[3];
}

const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'NOSCRIPT']);
const ATTRS = ['placeholder', 'title', 'aria-label'];
function translateNode(node) {
  if (node.nodeType === 3) {
    const p = node.parentNode;
    if (!p || SKIP.has(p.nodeName) || p.closest?.('[data-no-i18n]')) return;
    const v = node.nodeValue; const out = t(v);
    if (out !== v) node.nodeValue = out;
    return;
  }
  if (node.nodeType !== 1 || SKIP.has(node.nodeName) || node.hasAttribute('data-no-i18n')) return;
  for (const a of ATTRS) if (node.hasAttribute(a)) { const v = node.getAttribute(a); const out = t(v); if (out !== v) node.setAttribute(a, out); }
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let n = walker.nextNode();
  while (n) {
    if (n.nodeType === 3) translateNode(n);
    else if (!SKIP.has(n.nodeName)) for (const a of ATTRS) if (n.hasAttribute(a)) { const v = n.getAttribute(a); const out = t(v); if (out !== v) n.setAttribute(a, out); }
    n = walker.nextNode();
  }
}

if (lang === 'nl') {
  const run = () => {
    translateNode(document.documentElement);
    document.title = t(document.title);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'childList') m.addedNodes.forEach(translateNode);
        else if (m.type === 'characterData') translateNode(m.target);
        else if (m.type === 'attributes') translateNode(m.target.nodeType === 1 ? m.target : m.target.parentNode);
      }
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run); else run();
}
