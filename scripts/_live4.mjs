// 关键问题：手机上 pack.dat 8.9MB 加载慢/失败会卡在黑屏。测完整加载等待
import { chromium, devices } from 'playwright';
const b = await chromium.launch();
const ctx = await b.newContext({ ...devices['Pixel 7'], locale: 'zh-CN' });
const page = await ctx.newPage();
const fails = [];
page.on('requestfailed', r => fails.push(r.url().slice(-40) + ' ' + (r.failure()?.errorText || '')));
await page.goto('https://mengyuruxing.github.io/spatial-reverb/', { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(1000);
for (const bt of await page.locator('button').all()) {
  const t = await bt.textContent();
  if (t && t.includes('竖屏')) { await bt.click(); break; }
}
await page.waitForTimeout(500);
for (const bt of await page.locator('button').all()) {
  const t = await bt.textContent();
  if (t && t.trim() === '进 入') { await bt.click(); break; }
}
await page.waitForTimeout(30000);   // 给足 30 秒加载
const state = await page.evaluate(() => ({
  status: document.querySelector('.hud-status')?.textContent,
  playing: window.__acousticSpace?.audio?.getState?.().playing,
  ready: window.__acousticSpace?.audio?.getState?.().ready,
  sceneId: window.__acousticSpace?.audio?.getState?.().sceneId,
}));
console.log(JSON.stringify(state));
console.log('failed requests:', fails.length, fails.slice(0, 3));
await b.close();
