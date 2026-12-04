// 直接对线上页面跑同样的检测
import { chromium } from 'playwright';
const b = await chromium.launch();
const page = await b.newPage();
const errs = [];
page.on('pageerror', e => errs.push('PAGEERROR: ' + String(e.error || e.message).slice(0, 400)));
page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 400)); });
await page.goto('https://mengyuruxing.github.io/spatial-reverb/', { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(1500);
const all = await page.locator('button').all();
let clicked = false;
for (const bt of all) { const t = await bt.textContent(); if (t && t.trim() === '进 入') { await bt.click(); clicked = true; break; } }
await page.waitForTimeout(4000);
const state = await page.evaluate(() => ({
  bodyClass: document.body.className,
  canvasExists: !!document.querySelector('#scene'),
  hasAcoustic: !!window.__acousticSpace,
  started: window.__acousticSpace ? true : undefined,
}));
console.log('clicked:', clicked, JSON.stringify(state), 'errors:', errs.length);
errs.slice(0, 5).forEach(e => console.log(e));
await b.close();
