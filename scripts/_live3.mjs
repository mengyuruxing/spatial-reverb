// 手机路径：先过竖屏提示，再点「进 入」，等音频加载完看状态
import { chromium, devices } from 'playwright';
const b = await chromium.launch();
const ctx = await b.newContext({ ...devices['Pixel 7'], locale: 'zh-CN' });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push('PAGEERROR: ' + String(e.error || e.message).slice(0, 400)));
page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE: ' + m.text().slice(0, 400)); });
await page.goto('https://mengyuruxing.github.io/spatial-reverb/', { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(1500);
for (const bt of await page.locator('button').all()) {
  const t = await bt.textContent();
  if (t && t.includes('竖屏')) { await bt.click(); break; }
}
await page.waitForTimeout(600);
for (const bt of await page.locator('button').all()) {
  const t = await bt.textContent();
  if (t && t.trim() === '进 入') { await bt.click(); break; }
}
await page.waitForTimeout(6000);
const state = await page.evaluate(() => ({
  bodyClass: document.body.className,
  hasAcoustic: !!window.__acousticSpace,
  started: window.__acousticSpace ? !!window.__acousticSpace.controller : undefined,
  avatar: window.__acousticSpace?.sceneData?.group?.children?.length,
  status: document.querySelector('.hud-status')?.textContent,
  playing: window.__acousticSpace?.audio?.getState?.().playing,
  ready: window.__acousticSpace?.audio?.getState?.().ready,
}));
console.log(JSON.stringify(state), 'errors:', errs.length);
errs.slice(0, 5).forEach(e => console.log(e));
await b.close();
