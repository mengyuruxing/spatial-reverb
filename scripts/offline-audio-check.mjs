import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const project = fileURLToPath(new URL('../', import.meta.url));
const server = createServer((req, res) => {
  const path = join(project, 'dist', req.url.split('?')[0] === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!existsSync(path)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': extname(path) === '.json' ? 'application/json' : 'text/html' });
  res.end(readFileSync(path));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.click('.hud-start');
  await page.waitForFunction(() => window.__acousticSpace?.audio?.ready);
  const result = await page.evaluate(async () => {
    const app = window.__acousticSpace;
    const ir = app.audio.getRoomIRs()[0];
    const outputs = {};
    for (const [name, dryValue, wetValue] of [
      ['dry-only', 0.8, 0],
      ['room', Math.cos(0.4 * Math.PI / 2), Math.sin(0.4 * Math.PI / 2) * ir.wetGain],
      ['wet-only', 0, ir.wetGain],
    ]) {
      const context = new OfflineAudioContext(2, 48000 * 2, 48000);
      const input = context.createBuffer(2, 48000 * 2, 48000);
      for (let ch = 0; ch < 2; ch++) {
        const samples = input.getChannelData(ch);
        for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i / 48000 * Math.PI * 2 * (ch ? 660 : 220)) * 0.1;
      }
      const source = context.createBufferSource();
      source.buffer = input;
      const dry = context.createGain(); dry.gain.value = dryValue;
      const wet = context.createGain(); wet.gain.value = wetValue;
      const conv = context.createConvolver(); conv.normalize = false; conv.buffer = ir.buffer;
      const master = context.createGain(); master.connect(context.destination);
      dry.connect(master); wet.connect(conv); conv.connect(master);
      source.connect(dry); source.connect(wet); source.start();
      const rendered = await context.startRendering();
      const samples = rendered.getChannelData(0);
      let energy = 0, peak = 0;
      for (const sample of samples) { energy += sample * sample; peak = Math.max(peak, Math.abs(sample)); }
      outputs[name] = { rms: Math.sqrt(energy / samples.length), peak };
    }
    return { irDuration: ir.buffer.duration, irChannels: ir.buffer.numberOfChannels, outputs };
  });
  console.log(JSON.stringify(result, null, 2));
  mkdirSync(join(project, '网页截图', 'audio-regression'), { recursive: true });
  writeFileSync(join(project, '网页截图', 'audio-regression', 'offline-levels.json'), JSON.stringify(result, null, 2));
  if (!(result.outputs['wet-only'].rms > 0 && result.outputs.room.peak < 1)) process.exitCode = 1;
} finally { await browser.close(); server.close(); }
