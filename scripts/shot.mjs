/**
 * 无头截图脚本：起 preview 服务 → headless 打开 → 依次进 4 个场景截图。
 *
 * 规矩（主人定的）：绝不跑有窗口的浏览器测试，只用 headless；
 * 不碰主人正在用的鼠标。playwright 已在 devDependencies。
 *
 * 用法：node scripts/shot.mjs [输出目录]
 *   默认输出 网页截图/headless-<日期时间>/
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const OUT = process.argv[2]
  || resolve('网页截图', `headless-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}`);
mkdirSync(OUT, { recursive: true });

// dist 是单文件 index.html + audio/ + tex/，直接用静态服务器伺服 dist/
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.dat': 'application/octet-stream', '.jpg': 'image/jpeg', '.png': 'image/png', '.wav': 'audio/wav' };
const server = createServer((req, res) => {
  let p = req.url.split('?')[0];
  if (p === '/') p = '/index.html';
  const file = join(resolve('dist'), p);
  if (!existsSync(file)) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
console.log(`[shot] serving dist/ on http://127.0.0.1:${port}`);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
await page.waitForSelector('.hud-intro-card', { timeout: 15000 });

// 点「进入」。start() 同步请求指针锁——headless 里拿不到锁，
// 350ms 后页面会自动切 freelook，属预期路径，不算错误。
await page.click('.hud-start');
// 等音频就绪 + 相机稳定
await page.waitForFunction(() => window.__acousticSpace?.audio?.getState?.().ready === true, { timeout: 20000 });
await page.waitForTimeout(2500);

const SCENES = ['cathedral', 'tunnel', 'bathroom', 'bedroom'];

for (let i = 0; i < SCENES.length; i++) {
  // 用调试口切场景（走和按钮一样的 switchScene，保证走完整链路）
  await page.evaluate((idx) => window.__acousticSpace.switchScene(idx), i);
  // 等切场景完成：subtitle 变化 + 权重非空
  await page.waitForFunction(() => {
    const d = window.__acousticSpace;
    return d && !d.inspect().switching;
  }, { timeout: 15000 });
  await page.waitForTimeout(2200); // 等揭幕 + 灯光稳定
  const info = await page.evaluate(() => window.__acousticSpace.inspect());
  const file = join(OUT, `${String(i + 1).padStart(2, '0')}-${info.sceneId}.png`);
  await page.screenshot({ path: file });
  console.log(`[shot] ${info.sceneId}  meshes=${info.meshes} tris=${info.triangles} fps=${info.fps?.toFixed?.(0)} errors=${info.runtimeErrors.length}`);
  writeFileSync(join(OUT, `${info.sceneId}.json`), JSON.stringify(info, null, 2));
}

writeFileSync(join(OUT, 'page-errors.json'), JSON.stringify(errors, null, 2));
console.log(`[shot] done → ${OUT}  (page errors: ${errors.length})`);

await browser.close();
server.close();
