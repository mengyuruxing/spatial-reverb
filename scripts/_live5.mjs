// 黑屏复现重点：页面加载后立刻点进入（不等），或慢网络下 pack 下载中的视觉状态
// 检查 intro 消失后到音频就绪之间的画面：canvas 是否真的在渲染
import { chromium, devices } from 'playwright';
const b = await chromium.launch();
const ctx = await b.newContext({ ...devices['Pixel 7'], locale: 'zh-CN' });
const page = await ctx.newPage();
await page.goto('https://mengyuruxing.github.io/spatial-reverb/', { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(1200);
for (const bt of await page.locator('button').all()) {
  const t = await bt.textContent();
  if (t && t.includes('竖屏')) { await bt.click(); break; }
}
await page.waitForTimeout(500);
for (const bt of await page.locator('button').all()) {
  const t = await bt.textContent();
  if (t && t.trim() === '进 入') { await bt.click(); break; }
}
await page.waitForTimeout(2500);
// 截图看是不是黑屏 + 读渲染器状态
const state = await page.evaluate(() => {
  const S = window.__acousticSpace;
  const cv = document.querySelector('#scene');
  return {
    canvasSize: cv ? [cv.width, cv.height] : null,
    quality: S?.engine ? 'ok' : null,
    audioReady: S?.audio?.getState?.().ready,
    playing: S?.audio?.getState?.().playing,
    fps: undefined,
  };
});
console.log(JSON.stringify(state));
await page.screenshot({ path: '网页截图/手机黑屏复现.png' });
await page.waitForTimeout(15000);
const state2 = await page.evaluate(() => ({
  status: document.querySelector('.hud-status')?.textContent,
  ready: window.__acousticSpace?.audio?.getState?.().ready,
}));
console.log(JSON.stringify(state2));
await page.screenshot({ path: '网页截图/手机黑屏复现-15s后.png' });
await b.close();
