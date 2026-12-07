// Renders PWA icons, iOS splash screens and the OG image from the vector monogram (no font dependency for the mark).
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', 'public', 'icons');
const svg = fs.readFileSync(path.join(out, 'favicon.svg'), 'utf8');
const mark = (size, rounded = true) => svg.replace('rx="112"', rounded ? 'rx="112"' : 'rx="0"').replace('<svg ', `<svg width="${size}" height="${size}" `);
const page = (w, h, body) => `<html><body style="margin:0;width:${w}px;height:${h}px;background:#080808;display:flex;align-items:center;justify-content:center;flex-direction:column;font-family:Helvetica,Arial,sans-serif">${body}</body></html>`;
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  async function shot(file, w, h, html) { await p.setViewportSize({ width: w, height: h }); await p.setContent(html); await p.screenshot({ path: path.join(out, file), omitBackground: false }); }
  for (const s of [192, 512]) await shot(`icon-${s}.png`, s, s, page(s, s, mark(s, false)));
  await shot('apple-touch-icon.png', 180, 180, page(180, 180, mark(180, false)));
  // maskable: keep the mark inside the 80% safe zone
  await shot('icon-maskable-512.png', 512, 512, page(512, 512, `<div style="transform:scale(.8)">${mark(512, false)}</div>`));
  const splash = [[1290, 2796], [1179, 2556], [1170, 2532], [1125, 2436], [750, 1334]];
  for (const [w, h] of splash) {
    const m = Math.round(w * 0.26);
    await shot(`splash-${w}x${h}.png`, w, h, page(w, h, `<div style="background:radial-gradient(60% 40% at 50% 45%,rgba(197,164,90,.14),transparent 70%);position:absolute;inset:0"></div>${svg.replace(/<rect[^>]*\/>/, '').replace('<svg ', `<svg width="${m}" height="${m}" `)}<div style="margin-top:${Math.round(w * .05)}px;letter-spacing:.42em;color:#fff;font-size:${Math.round(w * .032)}px;font-weight:600;padding-left:.42em">PRIV<span style="color:#C5A45A">O</span>RA</div><div style="margin-top:${Math.round(w * .02)}px;letter-spacing:.3em;color:#929292;font-size:${Math.round(w * .014)}px">YOUR SPACE. YOUR SESSION. YOUR PERFORMANCE.</div>`));
  }
  await shot('og-image.png', 1200, 630, page(1200, 630, `${svg.replace(/<rect[^>]*\/>/, '').replace('<svg ', '<svg width="170" height="170" ')}<div style="margin-top:30px;letter-spacing:.5em;color:#fff;font-size:44px;font-weight:600;padding-left:.5em">PRIV<span style="color:#C5A45A">O</span>RA</div><div style="margin-top:18px;letter-spacing:.32em;color:#C5A45A;font-size:16px">YOUR SPACE. YOUR SESSION. YOUR PERFORMANCE.</div>`));
  await b.close();
  console.log('icons generated');
})();
