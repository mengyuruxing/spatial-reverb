/**
 * 全量无头验证脚本：起 preview 服务 → headless 打开 → 逐项检查 → PASS/SKIP/FAIL 清单。
 *
 * 规矩（主人定的）：绝不跑有窗口的浏览器测试，只用 headless；
 * 不碰主人正在用的鼠标。playwright 已在 devDependencies，不装新依赖。
 *
 * 脚本不负责构建：调用方先 `npm run build`，本脚本直接伺服 dist/。
 *
 * 用法：node scripts/verify.mjs [输出目录]
 *   默认输出 网页截图/verify-<日期时间>/
 *   有任何 FAIL 时退出码 1。
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));

const OUT = process.argv[2]
  || resolve('网页截图', `verify-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}`);
mkdirSync(OUT, { recursive: true });

// 各场景的分区数预期（任务验收标准）
const ZONE_EXPECT = { cathedral: 4, tunnel: 3, bathroom: 2, bedroom: 3, studio: 2, ring: 3 };
const SCENES = ['cathedral', 'tunnel', 'bathroom', 'bedroom', 'studio', 'ring'];

// ---------- 结果记录 ----------
const results = []; // { status: 'PASS'|'SKIP'|'FAIL', name, msg }
function record(status, name, msg) {
  results.push({ status, name, msg });
  console.log(`[${status}] ${name} — ${msg}`);
}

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
console.log(`[verify] serving dist/ on http://127.0.0.1:${port}`);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

try {
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page.waitForSelector('.hud-intro-card', { timeout: 15000 });

  // 点「进入」。start() 同步请求指针锁——headless 里拿不到锁，
  // 350ms 后页面会自动切 freelook，属预期路径，不算错误。
  await page.click('.hud-start');
  // 等音频就绪
  await page.waitForFunction(() => window.__acousticSpace?.audio?.getState?.().ready === true, { timeout: 20000 });
  await page.waitForTimeout(2500);

  // 逐场景验证
  for (let i = 0; i < SCENES.length; i++) {
    const expectId = SCENES[i];
    // 用调试口切场景（走和按钮一样的 switchScene，保证走完整链路）
    await page.evaluate((idx) => window.__acousticSpace.switchScene(idx), i);
    // 等切场景完成：switching 结束
    await page.waitForFunction(() => {
      const d = window.__acousticSpace;
      return d && !d.inspect().switching;
    }, { timeout: 15000 });
    await page.waitForTimeout(2200); // 等揭幕 + 灯光稳定

    const info = await page.evaluate(() => window.__acousticSpace.inspect());

    // 1. 场景对上 + runtimeErrors 为空
    if (info.sceneId !== expectId) {
      record('FAIL', `${expectId}/场景`, `切到的是 ${info.sceneId}，预期 ${expectId}`);
    } else {
      record('PASS', `${expectId}/场景`, `sceneId=${info.sceneId}`);
    }

    if (info.runtimeErrors.length === 0) {
      record('PASS', `${expectId}/运行时错误`, 'runtimeErrors 为空');
    } else {
      record('FAIL', `${expectId}/运行时错误`, `${info.runtimeErrors.length} 条：${info.runtimeErrors[0]}`);
    }

    // 2. 音频就绪
    if (info.audio?.ready === true) {
      record('PASS', `${expectId}/音频就绪`, 'audio.getState().ready === true');
    } else {
      record('FAIL', `${expectId}/音频就绪`, `ready=${info.audio?.ready}`);
    }

    // 3. 分区数符合预期
    const expectZones = ZONE_EXPECT[expectId];
    const gotZones = Object.keys(info.audio?.weights || {}).length;
    if (gotZones === expectZones) {
      record('PASS', `${expectId}/分区数`, `${gotZones} 个分区`);
    } else {
      record('FAIL', `${expectId}/分区数`, `${gotZones} 个，预期 ${expectZones}`);
    }

    // 4. 权重和 ≈1（±0.05）
    const weights = Object.values(info.audio?.weights || {});
    const sum = weights.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 1) <= 0.05) {
      record('PASS', `${expectId}/权重和`, `sum=${sum.toFixed(3)}`);
    } else {
      record('FAIL', `${expectId}/权重和`, `sum=${sum.toFixed(3)}，超出 ±0.05`);
    }

    // 5. 主导权重 ≥0.5
    const top = weights.length ? Math.max(...weights) : 0;
    if (top >= 0.5) {
      record('PASS', `${expectId}/主导权重`, `max=${top.toFixed(3)}`);
    } else {
      record('FAIL', `${expectId}/主导权重`, `max=${top.toFixed(3)}，低于 0.5`);
    }

    // 6. HUD 物理量：.hud-physics 存在且 rt60 > 0；HUD 未实现则 SKIP
    const physics = await page.evaluate(() => {
      const el = document.querySelector('.hud-physics');
      if (!el) return null;
      return { text: el.textContent, rt60: Number(el.dataset.rt60 ?? NaN) };
    });
    if (!physics) {
      record('SKIP', `${expectId}/HUD物理量`, '.hud-physics 尚未实现');
    } else {
      // rt60 优先取 data-rt60，取不到再从文本里抽数字
      let rt60 = physics.rt60;
      if (!Number.isFinite(rt60)) {
        const m = physics.text.match(/([\d.]+)/);
        rt60 = m ? Number(m[1]) : NaN;
      }
      if (Number.isFinite(rt60) && rt60 > 0) {
        record('PASS', `${expectId}/HUD物理量`, `rt60=${rt60}`);
      } else {
        record('FAIL', `${expectId}/HUD物理量`, `rt60 非正数：${rt60}`);
      }
    }

    // 7. 每场景截图 + inspect() JSON 落盘
    const file = join(OUT, `${String(i + 1).padStart(2, '0')}-${info.sceneId}.png`);
    await page.screenshot({ path: file });
    writeFileSync(join(OUT, `${info.sceneId}.json`), JSON.stringify(info, null, 2));
  }

  // ---------- 8. 帮助弹窗：点 ? → dialog[open] 出现 → 关掉 ----------
  const helpDialog = await page.evaluate(() => {
    const btn = document.querySelector('.hud-icon-btn[aria-label="帮助"], .hud-icon-btn');
    if (!btn) return { btn: false };
    btn.click();
    return { btn: true };
  });
  if (!helpDialog.btn) {
    record('FAIL', '帮助弹窗', '找不到 .hud-icon-btn（? 按钮）');
  } else {
    let opened = false;
    try {
      await page.waitForSelector('dialog[open]', { timeout: 3000 });
      opened = true;
    } catch { /* 没弹出来 */ }
    if (!opened) {
      record('FAIL', '帮助弹窗', '点击 ? 后 dialog[open] 未出现');
    } else {
      // 关掉：优先点关闭按钮，兜底 Escape
      const closed = await page.evaluate(() => {
        const d = document.querySelector('dialog[open]');
        const closer = d.querySelector('[data-close], .hud-dialog-close, button');
        if (closer) { closer.click(); return !d.open; }
        return false;
      }) || await page.keyboard.press('Escape').then(() =>
        page.evaluate(() => !document.querySelector('dialog[open]')?.open ?? true));
      record(closed ? 'PASS' : 'FAIL', '帮助弹窗', closed ? 'dialog[open] 出现并已关闭' : 'dialog[open] 出现但关不掉');
    }
  }

  // ---------- 9. 纯听觉按钮 .hud-audio-only-btn ----------
  const audioOnly = await page.evaluate(() => {
    const btn = document.querySelector('.hud-audio-only-btn');
    if (!btn) return null;
    btn.click();
    return true;
  });
  if (!audioOnly) {
    record('SKIP', '纯听觉按钮', '.hud-audio-only-btn 不存在');
  } else {
    await page.waitForTimeout(600);
    const state = await page.evaluate(() => {
      const inspect = window.__acousticSpace?.inspect?.() || {};
      return document.body.className
        + '|' + (document.querySelector('#hud .hud')?.className || '')
        + '|' + String(inspect.audioOnly ?? '');
    });
    // 约定：body 或 hud 容器出现 audio-only 类名即算接线成功
    const hit = /audio-only|audioOnly/i.test(state);
    record(hit ? 'PASS' : 'FAIL', '纯听觉按钮', hit ? 'body 出现 audio-only 状态' : `点击后 body 无对应状态（${state}）`);
  }

  // ---------- 10. ambience：调试口存在且可用 ----------
  const ambience = await page.evaluate(() => {
    const amb = window.__acousticSpace?.ambience;
    // 调试口暴露了 ambience 对象，且具备工作接口即算接线
    return !!amb
      && typeof amb.loadScene === 'function'
      && typeof amb.setListener === 'function';
  });
  if (!ambience) {
    record('SKIP', 'ambience', '调试口未暴露 ambience');
  } else {
    record('PASS', 'ambience', 'ambience 已接线（loadScene/setListener 可用）');
  }

  // ---------- 页面级错误汇总 ----------
  if (errors.length === 0) {
    record('PASS', '控制台错误', '全程无 pageerror / console.error');
  } else {
    record('FAIL', '控制台错误', `${errors.length} 条：${errors[0]}`);
  }
} catch (e) {
  record('FAIL', '脚本执行', `异常中断：${e}`);
} finally {
  // 结果落盘 + 汇总
  const nPass = results.filter((r) => r.status === 'PASS').length;
  const nSkip = results.filter((r) => r.status === 'SKIP').length;
  const nFail = results.filter((r) => r.status === 'FAIL').length;
  const summary = `${nPass} PASS / ${nSkip} SKIP / ${nFail} FAIL`;
  console.log(`[verify] ${summary} → ${OUT}`);
  writeFileSync(join(OUT, 'verify-results.json'), JSON.stringify({ summary, results, pageErrors: errors }, null, 2));
  if (nFail > 0) process.exitCode = 1;

  await browser.close();
  server.close();
}
