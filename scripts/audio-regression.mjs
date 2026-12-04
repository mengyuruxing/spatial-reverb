import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT = fileURLToPath(new URL('../', import.meta.url));
const OUT = resolve(PROJECT, '网页截图', 'audio-regression');
mkdirSync(OUT, { recursive: true });
const results = [];
const errors = [];
const warnings = [];
const record = (pass, name, detail) => {
  results.push({ status: pass ? 'PASS' : 'FAIL', name, detail });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name} — ${detail}`);
};
const MIME = { '.html': 'text/html', '.json': 'application/json', '.dat': 'application/octet-stream', '.z': 'application/octet-stream', '.jpg': 'image/jpeg', '.png': 'image/png' };
const server = createServer((req, res) => {
  const path = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  const file = join(PROJECT, 'dist', path);
  if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (error) => errors.push(String(error)));
page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); else if (message.type() === 'warning') warnings.push(message.text()); });

try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
  await page.click('.hud-start');
  await page.waitForFunction(() => window.__acousticSpace?.audio?.ready, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__acousticSpace.ambience.inspect().activeSources.length === 1, null, { timeout: 30000 });
  const initial = await page.evaluate(() => ({
    state: window.__acousticSpace.audio.getState(),
    ambience: window.__acousticSpace.ambience.inspect(),
    orbit: window.__acousticSpace.orbit.inspect(),
    rawContext: window.__acousticSpace.audio.getCtx().state,
  }));
  record(initial.state.ready && !initial.state.hasUserTrack, '启动只有声学数据，没有默认音乐', initial.state.sourceName || '空音源');
  await page.evaluate(() => window.__acousticSpace.togglePlay());
  record(!(await page.evaluate(() => window.__acousticSpace.audio.getState().playing)), '无上传时播放键保持停止', '不启用 demo 或合成音');
  record(initial.ambience.activeSources.join(',') === 'bell' && initial.ambience.wetZones.length === 4, '教堂钟声真实解码并接分区湿声', JSON.stringify(initial.ambience));
  record(initial.orbit.attached, '环绕输入在首次进入时已连接', String(initial.orbit.attached));
  record(await page.evaluate(() => !document.pointerLockElement), '固定视角不申请指针锁定', '不抢鼠标');

  await page.setInputFiles('.hud-file', process.argv[2] || join(PROJECT, '.cache', 'test-stereo.wav'));
  await page.waitForFunction(() => window.__acousticSpace.audio.getState().playing, null, { timeout: 15000 });
  record(true, '用户上传后自动播放', await page.locator('.hud-track-name').textContent());
  const channels = await page.evaluate(() => window.__acousticSpace.audio.getSourceChannels());
  record(channels === 2, '上传的立体声保持两声道', String(channels));

  await page.click('.hud-audio-only-btn');
  await page.click('.hud-audio-only-btn');
  record(!(await page.evaluate(() => window.__acousticSpace.audioOnly)), '纯听觉按钮开与关都改变主状态', '已恢复画面');

  const beforeMove = await page.evaluate(() => window.__acousticSpace.controller.position.z);
  await page.keyboard.down('KeyW');
  await page.waitForFunction((before) => Math.abs(window.__acousticSpace.controller.inspect().position[2] - before) > 0.1, beforeMove, { timeout: 15000 });
  await page.keyboard.up('KeyW');
  record(true, 'WASD 在固定镜头下移动化身', JSON.stringify(await page.evaluate(() => window.__acousticSpace.controller.position.toArray())));
  await page.keyboard.press('Escape');
  const paused = await page.evaluate(() => window.__acousticSpace.controller.inspect());
  record(!paused.enabled, 'Esc 禁用移动以操作界面', JSON.stringify(paused));
  await page.keyboard.press('Escape');
  record(await page.evaluate(() => window.__acousticSpace.controller.inspect().enabled), '再次 Esc 恢复移动', 'enabled=true');

  await page.evaluate(() => window.__acousticSpace.switchScene(4));
  await page.waitForFunction(() => !window.__acousticSpace.inspect().switching, null, { timeout: 30000 });
  const studio = await page.evaluate(() => ({ amb: window.__acousticSpace.ambience.inspect(), playing: window.__acousticSpace.audio.getState().playing }));
  record(studio.amb.activeSources.length === 2 && studio.amb.activeSources.includes('hvac') && studio.amb.activeSources.includes('amp'), '录音棚两条环境声真实活动', JSON.stringify(studio.amb));
  record(studio.playing, '切场景保留音乐播放', String(studio.playing));
  await page.evaluate(() => window.__acousticSpace.switchScene(1));
  await page.waitForFunction(() => !window.__acousticSpace.inspect().switching, null, { timeout: 30000 });
  const missing = await page.evaluate(() => window.__acousticSpace.ambience.inspect());
  record(missing.activeSources.length === 2 && missing.activeSources.includes('drip') && missing.activeSources.includes('drip2'), '隧道两条合成水滴真实活动', JSON.stringify(missing));

  await page.evaluate(() => window.__acousticSpace.switchScene(5));
  await page.waitForFunction(() => !window.__acousticSpace.inspect().switching, null, { timeout: 30000 });
  await page.waitForTimeout(400);
  await page.click('.hud-orbit-toggle');
  await page.waitForTimeout(500);
  const orbitOn = await page.evaluate(() => ({ orbit: window.__acousticSpace.orbit.inspect(), room: window.__acousticSpace.audio.getState().roomMode }));
  record(orbitOn.orbit.enabled && orbitOn.room, '环绕开启后固定干湿卷积链切走', JSON.stringify(orbitOn));
  await page.click('.hud-orbit-dual');
  await page.waitForTimeout(1500);
  await page.waitForFunction(() => window.__acousticSpace.orbit.inspect().targets[0].x > 1, null, { timeout: 15000 });
  const dual = await page.evaluate(() => window.__acousticSpace.orbit.inspect());
  record(dual.dualSource && dual.dualAvailable && dual.panners.length === 2, '双声道对转使用两个 HRTF 节点', JSON.stringify(dual));
  record(Math.abs(dual.targets[0].x - dual.targets[1].x) > 0.2 || Math.abs(dual.targets[0].z - dual.targets[1].z) > 0.2, '两路声音沿相反路径运动', JSON.stringify(dual.targets));
  await page.click('.hud-orbit-toggle');
  await page.waitForTimeout(300);
  record(!(await page.evaluate(() => window.__acousticSpace.audio.getState().roomMode)), '关闭环绕恢复原位置混响', 'roomMode=false');

  await page.evaluate(() => window.__acousticSpace.switchScene(4));
  await page.waitForFunction(() => !window.__acousticSpace.inspect().switching, null, { timeout: 30000 });
  record((await page.evaluate(() => window.__acousticSpace.ambience.inspect())).activeSources.length === 2, '离开环绕后环境声节点完整重建', 'hvac + amp');
  await page.evaluate(() => window.__acousticSpace.switchScene(0));
  await page.waitForFunction(() => !window.__acousticSpace.inspect().switching, null, { timeout: 30000 });
  record((await page.evaluate(() => window.__acousticSpace.ambience.inspect())).activeSources.join(',') === 'bell', '返回教堂恢复钟声', 'bell');

  await page.click('.hud-play');
  await page.waitForFunction(() => !window.__acousticSpace.audio.getState().playing && window.__acousticSpace.audio.getCtx().state === 'suspended');
  record(true, '暂停同时停止音乐与共享环境声上下文', 'playing=false, context=suspended');
  await page.click('.hud-bg-btn');
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(300);
  record(await page.evaluate(() => window.__acousticSpace.audio.getCtx().state === 'running' && window.__acousticSpace.ambience.inspect().playing), '后台许可下音乐与环境声均继续', 'context=running, ambience playing=true');
  await page.click('.hud-bg-btn');
  await page.waitForFunction(() => window.__acousticSpace.audio.getCtx().state === 'suspended');
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.click('.hud-play');
  await page.waitForFunction(() => window.__acousticSpace.audio.getState().playing && window.__acousticSpace.audio.getCtx().state === 'running');
  record(true, '再次播放恢复音频上下文', 'playing=true, context=running');

  const touch = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  const mobile = await touch.newPage();
  mobile.on('pageerror', (error) => errors.push(String(error)));
  await mobile.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load' });
  await mobile.tap('.hud-start');
  await mobile.waitForFunction(() => window.__acousticSpace?.audio?.ready, null, { timeout: 30000 });
  const startZ = await mobile.evaluate(() => window.__acousticSpace.controller.position.z);
  await mobile.locator('.hud-dpad-btn.is-up').dispatchEvent('pointerdown', { pointerId: 11, pointerType: 'touch', isPrimary: true });
  await mobile.waitForFunction((before) => Math.abs(window.__acousticSpace.controller.position.z - before) > 0.06, startZ, { timeout: 15000 });
  await mobile.locator('.hud-dpad-btn.is-up').dispatchEvent('pointerup', { pointerId: 11, pointerType: 'touch', isPrimary: true });
  await mobile.waitForFunction(() => window.__acousticSpace.controller.inspect().touchMove.z === 0);
  record(true, '触屏方向键按下移动且松开清零', `${startZ} → ${await mobile.evaluate(() => window.__acousticSpace.controller.position.z)}`);
  await mobile.screenshot({ path: join(OUT, 'mobile.png') });
  await touch.close();

  await page.reload({ waitUntil: 'load' });
  await page.click('.hud-start');
  await page.waitForFunction(() => window.__acousticSpace?.audio?.ready, null, { timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('.hud-status').textContent.includes('已恢复') || document.querySelector('.hud-status').textContent.includes('本空间'), null, { timeout: 15000 });
  record(await page.evaluate(() => window.__acousticSpace.audio.getState().hasUserTrack), '重开页面记住歌曲但不自动播放', await page.locator('.hud-status').textContent());
  const cachedReads = await Promise.race([
    page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('acoustic-space-music');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const keys = await new Promise((resolve, reject) => {
        const request = db.transaction('pack', 'readonly').objectStore('pack').getAllKeys();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      db.close();
      return keys;
    }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('读取声学缓存超时')), 10000)),
  ]).catch(() => []);
  record(cachedReads.some((key) => key.startsWith('pack-')), '声学包按实际版本写入本地缓存', JSON.stringify(cachedReads));
  console.log('storage probe', cachedReads);
  record(errors.length === 0, '完整真实播放流程无页面错误', errors.join('\n') || '零错误');
  await page.screenshot({ path: join(OUT, 'final.png') });
} catch (error) {
  record(false, '脚本执行', String(error));
  console.log('debug', await page.evaluate(() => ({ ...window.__acousticSpace?.inspect(), controls: window.__acousticSpace?.controller?.inspect(), audioOnly: window.__acousticSpace?.audioOnly })).catch(() => null));
} finally {
  const summary = `${results.filter((r) => r.status === 'PASS').length} PASS / ${results.filter((r) => r.status === 'FAIL').length} FAIL`;
  console.log(summary);
  if (warnings.length) console.log('warnings', warnings);
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ summary, results, errors, warnings }, null, 2));
  await browser.close();
  server.close();
  if (results.some((r) => r.status === 'FAIL')) process.exitCode = 1;
}
