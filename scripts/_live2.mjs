// 手机视口 + 触屏模拟复现（主人在手机上看到的是触屏路径）
import { chromium, devices } from 'playwright';
const b = await chromium.launch();
const ctx = await b.newContext({ ...devices['Pixel 7'], locale: 'zh-CN' });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push('PAGEERROR: ' + String(e.error || e.message).slice(0, 400)));
page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 400)); });
await page.goto('https://mengyuruxing.github.io/spatial-reverb/', { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(1500);
// 手机上进的是竖屏提示/进入按钮链路
const btns = await page.locator('button').allTextContents();
let clicked = false;
for (const bt of await page.locator('button').all()) {
  const t = await bt.textContent();
  if (t && (t.trim() === '进 入' || t.includes('继续'))) { await bt.click(); clicked = t.trim(); break; }
}
await page.waitForTimeout(4500);
const state = await page.evaluate(() => ({
  bodyClass: document.body.className,
  canvasExists: !!document.querySelector('#scene'),
  hasAcoustic: !!window.__acousticSpace,
  introVisible: (() => { const i = document.querySelector('.hud-intro'); return i ? !i.classList.contains('hidden') : null; })(),
  hudClass: document.querySelector('.hud')?.className?.slice(0, 80),
}));
console.log('clicked:', clicked, JSON.stringify(state), 'errors:', errs.length);
errs.slice(0, 5).forEach(e => console.log(e));
await b.close();
