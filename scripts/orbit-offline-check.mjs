import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
const project=fileURLToPath(new URL('../',import.meta.url));
const server=createServer((req,res)=>{const p=join(project,req.url==='/'?'index.html':req.url.slice(1));if(!existsSync(p)){res.writeHead(404);res.end();return;}res.writeHead(200,{'content-type':extname(p)==='.js'?'text/javascript':'text/html'});res.end(readFileSync(p));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const result = await page.evaluate(async (port) => {
    const { createOrbitAudio } = await import(`http://127.0.0.1:${port}/src/audio/orbit.js`);
    const results = [];
    const test = async (stereo, dual) => {
      const ctx = new OfflineAudioContext(2, 48000, 48000);
      const orbit = createOrbitAudio({ getCtx: () => ctx, getMasterGain: () => ctx.destination });
      const buffer = ctx.createBuffer(stereo ? 2 : 1, 48000, 48000);
      for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const data = buffer.getChannelData(ch);
        for (let i = 0; i < data.length; i++) data[i] = Math.sin(2 * Math.PI * (ch ? 660 : 220) * i / 48000) * 0.1;
      }
      const source = ctx.createBufferSource(); source.buffer = buffer;
      orbit.attach(source); orbit.setSourceChannels(stereo ? 2 : 1); orbit.setParams({ newDual: dual }); orbit.setEnabled(true);
      orbit.update(0.01, { x: 0, y: 1.5, z: 0 });
      source.start();
      const rendered = await ctx.startRendering();
      let energy = 0;
      for (const sample of rendered.getChannelData(0)) energy += sample * sample;
      results.push({ stereo, dual, rms: Math.sqrt(energy / rendered.length), inspect: orbit.inspect() });
    };
    await test(true, false); await test(true, true); await test(false, true);
    return results;
  }, server.address().port);
  console.log(JSON.stringify(result, null, 2));
  assert(result.every((r) => r.rms > 0.001), 'Orbit must produce audible non-zero output');
  assert.equal(result[1].inspect.dualAvailable, true);
  assert.equal(result[2].inspect.dualSource, false);
} finally { await browser.close(); await new Promise((resolve) => server.close(resolve)); }
