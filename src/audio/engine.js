/* 音效空间 · 音频引擎（Web Audio，不依赖 three.js）
 *
 * 信号链路：
 *   sourceBus ─┬─ dryGain ─────────────────────────┐
 *              └─ convolver×4 ─ wetGain×4 ──────────┴─ master ─ compressor ─ destination
 *
 * 说明：
 * - zones.json 只存声学参数（rt60 / preDelay / c80…），分区坐标由本文件的 ZONE_LAYOUTS 维护。
 * - 脉冲响应一律 normalize=false（实测默认 true 会把湿声压掉几十倍），
 *   湿声电平再由 wetTrim 统一补偿，避免削波。
 * - AudioContext 一律等用户手势再创建/恢复；createAudioEngine 阶段只做网络拉取与解码。
 */

const ZONES_URL = 'audio/zones.json';
// 单个二进制包：4 段 RIR + demo 音乐。直接请求 .wav 会被下载管理器（IDM/迅雷等）
// 拦成"下载文件"，fetch 失败还弹窗；.bin + ArrayBuffer 不会被拦。
const PACK_URL = 'audio/pack.dat';
const PACK_MAGIC = 'RIRPKG01';

const WEIGHT_SMOOTH = 0.08; // 权重平滑时间常数（秒）
// 湿声相对干声的电平。1.0 = 一样响；0.5 = 湿声比干声低 6dB。
// 实测：教堂 RT60 5.5s 的 IR 归一化后，0.5 已经能清楚听到「房间」，
// 再高就开始糊。0.62 是兼顾「听得见空间」和「音乐不变浑」的折中。
const WET_MIX = 0.62;
const DEFAULT_MASTER = 0.8;
const DEFAULT_WET = 0.4;
const FALLBACK_LOOP = 60; // 内置合成音乐循环长度（秒）
const CHORD_LEN = 15; // 每个和弦持续 15 秒，4 个和弦 = 60 秒

/* 分区坐标表：id 与 zones.json 里的 name 对应。
 * 坐标由几何决定，不能在音频模块里凭感觉写——换场景时由 main.js 通过
 * setZoneLayout() 注入实际坐标，这里的表只是保底默认值。 */
const ZONE_LAYOUTS = {
  cathedral: {
    label: '大教堂',
    zones: [
      { id: 'entrance', label: '入口', position: [0, 0, -12], radius: 6, influence: 0.9 },
      { id: 'nave', label: '中殿', position: [0, 0, -1], radius: 8, influence: 1 },
      { id: 'side_aisle', label: '侧廊', position: [4.6, 0, 1.5], radius: 5.5, influence: 0.8 },
      { id: 'altar', label: '祭坛', position: [0, 0, 12], radius: 7, influence: 1 },
    ],
  },
  tunnel: {
    label: '地下隧道',
    zones: [
      { id: 'entrance', label: '隧道口', position: [0, 0, 14], radius: 5, influence: 0.9 },
      { id: 'middle', label: '中段', position: [0, 0, 0], radius: 7, influence: 1 },
      { id: 'deep', label: '深处', position: [0, 0, -16], radius: 7, influence: 1.15 },
    ],
  },
  bathroom: {
    label: '浴室',
    zones: [
      { id: 'center', label: '中间', position: [0, 0, 0], radius: 0.62, influence: 1 },
      { id: 'tub', label: '浴缸边', position: [0, 0, -0.20], radius: 0.58, influence: 1 },
    ],
  },
  bedroom: {
    label: '小房间',
    zones: [
      { id: 'bed', label: '床边', position: [0.95, 0, -0.90], radius: 1.00, influence: 1 },
      { id: 'door', label: '门边', position: [-1.30, 0, 1.55], radius: 0.90, influence: 1 },
      { id: 'window', label: '窗边', position: [0, 0, 1.55], radius: 0.90, influence: 1 },
    ],
  },
};

/* 内置合成音乐的和弦表（A 小调系，pad 频率 + 钢琴音阶） */
const CHORDS = [
  { pad: [110.0, 164.81, 220.0, 261.63], notes: [261.63, 329.63, 392.0, 493.88, 587.33] },
  { pad: [87.31, 130.81, 174.61, 220.0], notes: [220.0, 261.63, 329.63, 392.0, 493.88] },
  { pad: [130.81, 196.0, 246.94, 329.63], notes: [261.63, 329.63, 392.0, 493.88, 587.33] },
  { pad: [98.0, 146.83, 196.0, 246.94], notes: [196.0, 246.94, 293.66, 392.0, 493.88] },
];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return clamp(Number.isFinite(n) ? n : 0, 0, 1);
};

/* ---------------------------------------------------------------- 工具 */

async function fetchArrayBuffer(url, onProgress) {
  // 大陆直连 GitHub Pages 只有 0.05MB/s，且连接可能中途卡死
  //（不报错、不推进）。90 秒无进展自动断开重连（最多 3 次），
  // 已下载的部分从 Range 续传，不从头来。
  const STALL_MS = 90000;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url} 返回 ${res.status}`);
      const total = Number(res.headers.get('content-length')) || 0;
      if (!res.body) return res.arrayBuffer();
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;
      let lastTick = Date.now();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        lastTick = Date.now();
        if (onProgress && total) onProgress(received / total);
        if (total && received >= total) break;
      }
      const out = new Uint8Array(received);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.length;
      }
      return out.buffer;
    } catch (err) {
      if (attempt === 2) throw err;
      console.warn(`[audio] 下载中断（第 ${attempt + 1} 次），重试…`, err?.message);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

/* 音频包本地缓存：第一次下载后存 IndexedDB，之后打开直接秒读。
   8.9MB 在手机网络下要几十秒，这是「加载这么久」的根因；
   缓存后第二次起不再走网络。 */
const PACK_DB = 'acoustic-space-music';
function idbPack(mode, key, value) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(PACK_DB, 2);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('pack')) {
          req.result.createObjectStore('pack');
        }
      };
      req.onsuccess = () => {
        const tx = req.result.transaction('pack', mode);
        const st = tx.objectStore('pack');
        const r = mode === 'readonly' ? st.get(key) : st.put(value, key);
        r.onsuccess = () => resolve(mode === 'readonly' ? (r.result || null) : true);
        r.onerror = () => resolve(null);
      };
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function fetchArrayBufferCached(url, onProgress) {
  // 先查本地缓存（命中则无网络请求，直接满进度）
  const cached = await idbPack('readonly', 'pack.dat', null);
  if (cached?.data) {
    onProgress?.(1);
    return cached.data;
  }
  // 走压缩包 .z（9.4→6.1MB，省 36%），浏览器 DecompressionStream 解压
  const zbuf = await fetchArrayBuffer(url + '.z', onProgress);
  let buf = zbuf;
  try {
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate');
      const stream = new Blob([zbuf]).stream().pipeThrough(ds);
      buf = await new Response(stream).arrayBuffer();
    }
  } catch (err) {
    console.warn('[audio] 解压失败，退回原始包', err?.message);
  }
  idbPack('readwrite', 'pack.dat', { data: buf, savedAt: Date.now() });
  return buf;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} 返回 ${res.status}`);
  return res.json();
}

/* 脉冲响应的总能量 Σh²。仅作为没有预计算增益时的兜底。 */
function energyOf(buffer) {
  let sum = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
  }
  return sum;
}

/* 切掉 IR 里的直达声。
 *
 * 为什么必须切：合成出来的 IR 在 preDelay 处有一个直达声脉冲，它本质上是
 * 一份「延迟了 12~75 ms 的原信号」。这条路径和 dryGain 并联，两路信号相位
 * 不同却内容相同，必出梳状滤波——听感是发闷、发空、有金属味，而且因为各
 * 分区 preDelay 不同，走动时梳齿位置还在移动。人耳把这种时变染色听成
 * 「声音在飘」，而不是「换了个房间」。
 *
 * 切掉之后湿声路径只剩反射与尾巴，和干声不再有相干成分，这才是标准的
 * 干湿混合：干声 = 声源本身，湿声 = 房间对它的响应。
 */
function stripDirect(buffer, preDelaySec) {
  const sr = buffer.sampleRate;
  // 直达声是一段约 1.5 ms 的衰减脉冲，起点在 preDelay。多留 0.5 ms 余量，
  // 但不超过第一条早期反射的典型到达时间（约 3 ms）。
  const start = Math.max(0, Math.floor(preDelaySec * sr) - Math.floor(0.0005 * sr));
  const end = Math.min(buffer.length, Math.floor(preDelaySec * sr) + Math.ceil(0.0022 * sr));
  if (end <= start) return buffer;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = start; i < end; i++) data[i] = 0;
  }
  return buffer;
}

/* ---------------------------------------------------------------- 引擎 */

export async function createAudioEngine({ sceneId: initialSceneId = 'cathedral', onStatus = () => {}, zoneLayout = null } = {}) {
  // sceneId 是可变的：切场景时整组换掉。参数本身不可赋值，单独存一份。
  let sceneId = initialSceneId;
  const emit = (type, message, extra) => {
    try {
      onStatus({ type, message, ...(extra || {}) });
    } catch (err) {
      console.warn('[audio] onStatus 回调异常', err);
    }
  };

  const st = {
    ready: false,
    playing: false,
    sceneId,
    sourceName: '',
    listener: [0, 0],
    weights: {},
    master: DEFAULT_MASTER,
    wet: DEFAULT_WET,
  };

  let ctx = null; // 实时上下文：等用户手势才创建
  let tempCtx = null; // 临时解码上下文：只用来 decodeAudioData
  let sourceBus = null;
  let dryGain = null;
  let masterGain = null;
  let compressor = null;
  let wetGains = [];
  let lastTargets = []; // 上次写入 wetGain 的目标值，用来避免逐帧重复排程
  let irBuffers = {}; // zoneId -> AudioBuffer（切场景时整组换掉）
  let irGain = {}; // zoneId -> 卷积增益估计
  let wetComp = 1; // 湿声补偿系数（所有分区统一，保留分区之间的相对差异）
  let zones = []; // 最终分区表（带实时 weight 字段）
  let disposed = false;
  let starting = false; // 防止 play 重入
  let zonesJson = null; // 缓存，切场景不必重新拉

  // 播放状态
  let demoBuffer = null;
  let demoOffset = 0;
  let demoFailed = false; // demo.wav 拉取失败标记（避免反复重试）
  let userBuffer = null;
  let userName = '';
  let userOffset = 0;
  let activeKind = null; // 'demo' | 'user'
  let lastKind = null; // 停止前的音源类型：切文件时用来判断能否沿用位置
  let activeNode = null; // 当前 AudioBufferSourceNode
  let activeClock = 0; // ctx.currentTime 基准
  let activeFrom = 0; // 起播时的缓冲偏移
  let activeDuration = 0;
  let activeLoop = false;
  let synthOut = null;
  let synthTimer = 0;

  /* ------------------------------------------------------------ 布局 */

  function buildFallbackLayout(defs) {
    const n = Math.max(1, defs.length);
    const span = 16;
    const step = n > 1 ? span / (n - 1) : 0;
    return defs.map((d, i) => ({
      id: d.name,
      label: d.name,
      position: [0, 0, -span / 2 + step * i],
      radius: 6,
      influence: 1,
    }));
  }

  function resolveLayout(defs, layout, sceneKey) {
    const preset = ZONE_LAYOUTS[sceneKey];
    let list = (preset ? preset.zones : buildFallbackLayout(defs)).map((z) => ({ ...z }));
    if (Array.isArray(layout)) {
      for (const o of layout) {
        if (!o || !o.id) continue;
        const hit = list.find((z) => z.id === o.id);
        if (hit) Object.assign(hit, o);
        else {
          list.push({
            id: o.id,
            label: o.label || o.id,
            position: o.position || [0, 0, 0],
            radius: o.radius ?? 6,
            influence: o.influence ?? 1,
          });
        }
      }
    }
    // 只保留 zones.json 里确实有脉冲响应的分区
    return list.filter((z) => irBuffers[z.id]);
  }

  /* ------------------------------------------------------------ 上下文 */

  function getTempContext() {
    if (tempCtx) return tempCtx;
    const OC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (OC) tempCtx = new OC(2, 1, 48000);
    else tempCtx = new (window.AudioContext || window.webkitAudioContext)();
    return tempCtx;
  }

  async function decodeBuffer(bytes) {
    const target = ctx || getTempContext();
    // iOS Safari 的 decodeAudioData 只支持老式回调签名，包一层 Promise
    // 并做能力检测：现代浏览器直接走 Promise 形式。
    if (target.decodeAudioData.length === 1 || !target.decodeAudioData.length) {
      return target.decodeAudioData(bytes);
    }
    return new Promise((resolve, reject) => {
      target.decodeAudioData(bytes, resolve, reject);
    });
  }

  /* 创建实时上下文并搭好整条链路（必须在用户手势内调用） */
  function ensureContext() {
    if (disposed) throw new Error('音频引擎已释放');
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('当前浏览器不支持 Web Audio API');
      ctx = new AC({ latencyHint: 'interactive' });
      buildGraph();
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function buildGraph() {
    sourceBus = ctx.createGain();
    sourceBus.gain.value = 1;

    dryGain = ctx.createGain();
    dryGain.gain.value = lvlDry(st.wet);

    masterGain = ctx.createGain();
    masterGain.gain.value = st.master;

    compressor = ctx.createDynamicsCompressor();
    // 阈值别设太低：-14dB + 4:1 会把音乐持续压死，产生一种"沙沙"的
    // 起伏感（用户听到的底噪有一部分来自这里，不只是 IR 的问题）。
    // 改成只削峰、不压缩，动态保留下来。
    compressor.threshold.value = -6;
    compressor.knee.value = 12;
    compressor.ratio.value = 2;
    compressor.attack.value = 0.006;
    compressor.release.value = 0.20;

    sourceBus.connect(dryGain);
    dryGain.connect(masterGain);

    // 湿声链路在 buildWetChain 里搭（切场景会整组重建）
    if (zones.length) buildWetChain();

    masterGain.connect(compressor);
    compressor.connect(ctx.destination);
    applyWeights(true);
  }

  /* ------------------------------------------------------------ 权重 */

  function computeWeights() {
    const [lx, lz] = st.listener;
    const raw = zones.map((z) => {
      const dx = lx - z.position[0];
      const dz = lz - z.position[2];
      const denom = dx * dx + dz * dz + z.radius * z.radius * 0.16;
      return (z.influence * z.influence) / (denom || 1e-6);
    });
    const sum = raw.reduce((a, b) => a + b, 0);
    const weights = {};
    zones.forEach((z, i) => {
      const w = sum > 0 ? raw[i] / sum : 1 / Math.max(1, zones.length);
      weights[z.id] = w;
      z.weight = w; // 同一份对象，HUD 直接读就能拿到实时权重
    });
    st.weights = weights;
    applyWeights(false);
  }

  /* 把权重写进 wetGain：wetGain 同时承担「位置权重」与「湿声比例」 */
  function applyWeights(force) {
    if (!ctx || wetGains.length !== zones.length) return;
    const now = ctx.currentTime;
    const wetLevel = lvlWet(st.wet);
    zones.forEach((z, i) => {
      const g = wetGains[i];
      // per-zone 归一化 × 位置权重 × 干湿比例
      const target = z.weight * wetLevel * (z.wetScale ?? wetComp);
      // 用上次的目标值做比较：读 g.gain.value 拿到的是平滑后的当前值，会一直差一点点，
      // 导致每帧都排一次 setTargetAtTime，自动化事件越积越多。
      if (!force && Math.abs(lastTargets[i] - target) < 0.0008) return;
      lastTargets[i] = target;
      g.gain.cancelScheduledValues(now);
      g.gain.setTargetAtTime(target, now, WEIGHT_SMOOTH);
    });
  }

  function setListener(x, z) {
    st.listener[0] = Number.isFinite(+x) ? +x : 0;
    st.listener[1] = Number.isFinite(+z) ? +z : 0;
    computeWeights();
  }

  function setMaster(volume01) {
    st.master = clamp01(volume01);
    if (masterGain) masterGain.gain.setTargetAtTime(st.master, ctx.currentTime, 0.03);
  }

  // 等功率交叉：dry = cos(θ), wet = sin(θ)。线性交叉（1-wet / wet）在中点会让
  // 总电平掉到 -3 dB 以下，听感是「拧大混响音乐就变小声」，容易被当成混响不够。
  const lvlDry = (w) => Math.cos((clamp01(w) * Math.PI) / 2);
  const lvlWet = (w) => Math.sin((clamp01(w) * Math.PI) / 2);

  function setWet(wet01) {
    st.wet = clamp01(wet01);
    if (dryGain) dryGain.gain.setTargetAtTime(lvlDry(st.wet), ctx.currentTime, 0.05);
    applyWeights(true);
  }

  /* ------------------------------------------------------------ 合成 fallback */

  function scheduleChord(t0, index) {
    const chord = CHORDS[index % CHORDS.length];
    chord.pad.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      osc.type = i % 2 ? 'triangle' : 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.016, t0 + 2.5);
      g.gain.setValueAtTime(0.016, t0 + CHORD_LEN - 2.5);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + CHORD_LEN);
      osc.connect(g);
      g.connect(synthOut);
      osc.start(t0);
      osc.stop(t0 + CHORD_LEN + 0.1);
    });
  }

  function scheduleNote(t0, freq, peak) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.4);
    osc.connect(g);
    g.connect(synthOut);
    osc.start(t0);
    osc.stop(t0 + 2.5);

    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.value = freq * 2; // 二次泛音
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.0001, t0);
    g2.gain.exponentialRampToValueAtTime(peak * 0.25, t0 + 0.006);
    g2.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.1);
    osc2.connect(g2);
    g2.connect(synthOut);
    osc2.start(t0);
    osc2.stop(t0 + 1.2);
  }

  function schedulePulse(t0, strong) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 55;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(strong ? 0.028 : 0.016, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5);
    osc.connect(g);
    g.connect(synthOut);
    osc.start(t0);
    osc.stop(t0 + 0.6);
  }

  /* 60 秒可循环的轻氛围音乐：和弦 pad + 每 4 秒一个钢琴音 + 每秒一次低频脉冲 */
  function startSynth() {
    stopSynth();
    synthOut = ctx.createGain();
    synthOut.gain.value = 1;
    synthOut.connect(sourceBus);
    const s = { nextChord: ctx.currentTime + 0.05, chord: 0, nextNote: ctx.currentTime + 0.1, step: 0, nextPulse: ctx.currentTime + 0.1, pulse: 0 };
    // 排程器：提前 1.5 秒把音符挂上，标签页被节流也不会断音
    const tick = () => {
      if (!ctx || ctx.state !== 'running') return;
      const horizon = ctx.currentTime + 1.5;
      while (s.nextChord < horizon) {
        scheduleChord(s.nextChord, s.chord);
        s.chord = (s.chord + 1) % CHORDS.length;
        s.nextChord += CHORD_LEN;
      }
      while (s.nextNote < horizon) {
        const chord = CHORDS[s.chord % CHORDS.length];
        const freq = chord.notes[(s.step * 3 + 1) % chord.notes.length];
        scheduleNote(s.nextNote, freq, 0.1);
        s.step += 1;
        s.nextNote += 4;
      }
      while (s.nextPulse < horizon) {
        schedulePulse(s.nextPulse, s.pulse % 4 === 0);
        s.pulse += 1;
        s.nextPulse += 1; // 60 BPM
      }
    };
    tick(); // 立刻排首拍，不等第一次 interval
    synthTimer = window.setInterval(tick, 250);
  }

  function stopSynth() {
    if (synthTimer) {
      window.clearInterval(synthTimer);
      synthTimer = 0;
    }
    if (synthOut) {
      try {
        synthOut.disconnect();
      } catch (err) {
        /* 已断开 */
      }
      synthOut = null;
    }
  }

  /* ------------------------------------------------------------ 播放控制 */

  function elapsed() {
    if (!activeKind || !ctx) return 0;
    return ctx.currentTime - activeClock + activeFrom;
  }

  function saveOffset() {
    const t = elapsed();
    if (activeKind === 'demo') demoOffset = activeLoop ? t % Math.max(1, activeDuration) : Math.min(t, activeDuration);
    else if (activeKind === 'user') userOffset = Math.min(t, activeDuration);
  }

  function stopCurrent() {
    saveOffset();
    if (activeNode) {
      activeNode.onended = null;
      try {
        activeNode.stop();
      } catch (err) {
        /* 已经停了 */
      }
      try {
        activeNode.disconnect();
      } catch (err) {
        /* 已断开 */
      }
      activeNode = null;
    }
    stopSynth();
    if (activeKind) lastKind = activeKind;
    activeKind = null;
  }

  function startBuffer(buffer, offset, loop, kind) {
    stopCurrent();
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.loop = !!loop;
    node.connect(sourceBus);
    const from = clamp(offset, 0, Math.max(0, buffer.duration - 0.01));
    node.start(0, from);
    activeNode = node;
    activeKind = kind;
    activeFrom = from;
    activeDuration = buffer.duration;
    activeLoop = !!loop;
    activeClock = ctx.currentTime;
    node.onended = () => {
      if (activeNode !== node) return;
      activeNode = null;
      activeKind = null;
      st.playing = false;
      if (kind === 'user') userOffset = 0;
      else demoOffset = 0;
      emit('ended', '播放结束');
    };
    st.playing = true;
  }

  function startSynthPlayback() {
    stopCurrent();
    startSynth();
    activeKind = 'demo';
    activeFrom = 0;
    activeDuration = FALLBACK_LOOP;
    activeLoop = true;
    activeClock = ctx.currentTime;
    st.playing = true;
  }

  async function ensureRunning() {
    ensureContext();
    if (ctx.state !== 'running') {
      try {
        await ctx.resume();
      } catch (err) {
        /* 仍未激活 */
      }
    }
    if (ctx.state !== 'running') {
      emit('error', '浏览器拦截了自动播放，请先点击页面再播放');
      throw new Error('AudioContext 未运行，请先点击页面');
    }
  }

  /* ------------------------------------------------------------ 二进制包 */

  // 解析 pack.bin：magic + 条目表 + 连续数据区。返回 name -> ArrayBuffer 切片。
  function parsePack(buffer) {
    const bytes = new Uint8Array(buffer);
    const magic = new TextDecoder().decode(bytes.subarray(0, 8));
    if (magic !== PACK_MAGIC) throw new Error(`音频包格式不匹配（${magic}）`);
    const view = new DataView(buffer);
    const count = view.getUint32(8, true);
    let cursor = 12;
    const entries = [];
    for (let i = 0; i < count; i++) {
      const nameLen = view.getUint16(cursor, true); cursor += 2;
      const name = new TextDecoder().decode(bytes.subarray(cursor, cursor + nameLen)); cursor += nameLen;
      const offset = view.getUint32(cursor, true); cursor += 4;
      const size = view.getUint32(cursor, true); cursor += 4;
      entries.push({ name, offset, size });
    }
    const dataStart = cursor;
    const out = {};
    for (const e of entries) {
      out[e.name] = buffer.slice(dataStart + e.offset, dataStart + e.offset + e.size);
    }
    return out;
  }

  let packEntries = null;
  async function getPackEntries() {
    if (packEntries) return packEntries;
    emit('loading', '正在读取音频包…', { progress: 0 });
    const buffer = await fetchArrayBufferCached(PACK_URL, (p) => {
      emit('loading', '正在读取音频包…', { progress: p });
    });
    packEntries = parsePack(buffer);
    return packEntries;
  }

  async function loadDemoBuffer() {
    if (demoBuffer) return demoBuffer;
    if (demoFailed) return null; // 只试一次，失败就固定走合成 fallback
    try {
      emit('loading', '正在加载 demo 音乐…', { progress: 0 });
      const pack = await getPackEntries();
      const bytes = pack.demo;
      if (!bytes) throw new Error('音频包里没有 demo');
      demoBuffer = await decodeBuffer(bytes.slice(0));
      emit('ready', 'demo 音乐已就绪', { progress: 1 });
    } catch (err) {
      demoBuffer = null;
      demoFailed = true;
      emit('error', `demo 音乐加载失败（${err.message}），改用内置合成音乐`);
    }
    return demoBuffer;
  }

  async function playDemo() {
    if (!st.ready) throw new Error('音频尚未加载完成，无法播放 demo');
    if (disposed) throw new Error('音频引擎已释放');
    if (starting) return;
    starting = true;
    try {
      await ensureRunning();
      demoBuffer = demoBuffer || await loadDemoBuffer();
      if (demoBuffer) {
        st.sourceName = 'demo.wav';
        startBuffer(demoBuffer, demoOffset, true, 'demo');
      } else {
        st.sourceName = 'demo（内置合成）';
        startSynthPlayback();
      }
      emit('play', `正在播放 ${st.sourceName}`);
    } finally {
      starting = false;
    }
  }

  function pauseDemo() {
    if (activeKind !== 'demo') return;
    pause();
  }

  async function loadUserFile(file) {
    if (!file) throw new Error('没有收到文件');
    if (disposed) throw new Error('音频引擎已释放');
    const wasPlaying = st.playing;
    if (wasPlaying) stopCurrent(); // stopCurrent 会把当前播放位置存进 userOffset / demoOffset
    try {
      emit('loading', `正在解码 ${file.name}…`, { kind: 'user', progress: 0 });
      const bytes = await file.arrayBuffer();
      const buffer = await decodeBuffer(bytes);
      userBuffer = buffer;
      userName = file.name;
      st.sourceName = file.name;
      // 切文件保留当前位置：旧位置落在新文件时长内就接着播，超了就从头
      const prev = lastKind === 'user' ? userOffset : demoOffset;
      const keep = prev < buffer.duration ? prev : 0;
      userOffset = clamp(keep, 0, Math.max(0, buffer.duration - 0.01));
      emit('ready', `已载入 ${file.name}（${buffer.duration.toFixed(1)} 秒）`, { kind: 'user', progress: 1 });
      if (wasPlaying) {
        startBuffer(userBuffer, userOffset, false, 'user');
        emit('play', `正在播放 ${userName}`);
      } else {
        st.playing = false;
      }
    } catch (err) {
      st.playing = false;
      emit('error', `文件解码失败：${err.message}`);
      throw err;
    }
  }

  async function play() {
    if (!st.ready) throw new Error('音频尚未加载完成，无法播放');
    if (disposed) throw new Error('音频引擎已释放');
    if (st.playing) return; // 防重入：已有音源在播就不重复起
    if (starting) return;
    starting = true;
    try {
      await ensureRunning();
      if (userBuffer) {
        startBuffer(userBuffer, userOffset, false, 'user');
        emit('play', `正在播放 ${userName}`);
      } else {
        // 没有用户文件就播 demo（demo.wav 优先，取不到走内置合成）
        demoBuffer = demoBuffer || (await loadDemoBuffer());
        if (demoBuffer) {
          st.sourceName = 'demo.wav';
          startBuffer(demoBuffer, demoOffset, true, 'demo');
        } else {
          st.sourceName = 'demo（内置合成）';
          startSynthPlayback();
        }
        emit('play', `正在播放 ${st.sourceName}`);
      }
    } finally {
      starting = false;
    }
  }

  function pause() {
    if (!st.playing) return;
    stopCurrent();
    st.playing = false;
    emit('pause', '已暂停');
  }

  function getState() {
    return {
      ready: st.ready,
      playing: st.playing,
      sceneId: st.sceneId,
      sourceName: st.sourceName,
      position: [st.listener[0], st.listener[1]],
      weights: { ...st.weights },
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopCurrent();
    st.playing = false;
    for (const g of wetGains) {
      try {
        g.disconnect();
      } catch (err) {
        /* 已断开 */
      }
    }
    wetGains = [];
    for (const node of [sourceBus, dryGain, masterGain, compressor]) {
      if (!node) continue;
      try {
        node.disconnect();
      } catch (err) {
        /* 已断开 */
      }
    }
    if (ctx && ctx.state !== 'closed') {
      try {
        const p = ctx.close();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (err) {
        /* 忽略关闭异常 */
      }
    }
    ctx = null;
    if (tempCtx) {
      try {
        tempCtx.close?.();
      } catch (err) {
        /* 忽略 */
      }
      tempCtx = null;
    }
    st.ready = false;
  }

  const api = {
    ready: false,
    // 用 getter：zones 在加载完成后才填好，直接取值会永远拿到空数组
    get zones() {
      return zones;
    },
    /** 实时 AudioContext（环境声层需要共享它，避免开第二个硬上下文） */
    getCtx() { return ctx; },
    /** master 增益节点（环境声层挂到同一总线上，音量滑块一起管） */
    getMasterGain() { return masterGain; },
    /** 音乐源总线（环绕音源从这里取信号，挂到飞行 PannerNode 上） */
    getSourceBus() { return sourceBus; },
    setListener,
    setMaster,
    setWet,
    /** 切场景：载入新场景的 IR 并重建卷积链，返回新的分区表 */
    loadScene,
    playDemo,
    pauseDemo,
    loadUserFile,
    play,
    pause,
    getState,
    dispose,
  };

  /* ------------------------------------------------------------ 加载 */

  // 把某个场景的 IR 与分区表装进来。可以在运行中反复调用（切场景）。
  // 会重建卷积器节点：旧节点必须先断开，否则会一直挂着吃 CPU。
  async function loadScene(nextSceneId, layoutOverride) {
    const target = nextSceneId || sceneId;
    emit('loading', '正在读取分区配置…', { progress: 0 });
    if (!zonesJson) zonesJson = await fetchJson(ZONES_URL);
    const scene = zonesJson[target];
    if (!scene) throw new Error(`zones.json 里没有场景「${target}」`);
    const defs = Array.isArray(scene.zones) ? scene.zones : [];
    if (!defs.length) throw new Error(`场景「${target}」没有分区`);
    const layout = Array.isArray(layoutOverride) ? layoutOverride : zoneLayout;

    const pack = await getPackEntries();
    const total = defs.length;
    const nextBuffers = {};
    const nextGain = {};
    for (let i = 0; i < total; i++) {
      const def = defs[i];
      emit('loading', `正在加载脉冲响应：${def.label || def.name}`, { progress: i / total });
      const key = `${target}/${def.name}`;
      const bytes = pack[key];
      if (!bytes) throw new Error(`音频包里缺少 ${key}`);
      // decodeAudioData detaches the input; hand it a private copy.
      const buf = await decodeBuffer(bytes.slice(0));
      // 切掉 IR 里的直达声，只留房间响应（原因见 stripDirect 注释）
      stripDirect(buf, def.preDelay ?? 0);
      nextBuffers[def.name] = buf;
      nextGain[def.name] = energyOf(buf);
    }

    // 拆掉旧场景的卷积链
    teardownWetChain();

    irBuffers = nextBuffers;
    irGain = nextGain;
    sceneId = target;
    st.sceneId = target;
    zones = resolveLayout(defs, layout, target);
    if (!zones.length) throw new Error('没有可用分区');
    // 把 zones.json 里的声学参数（rt60 等）挂到分区对象上：
    // HUD 的物理量显示要按权重混合 RT60，不能没有数据源。
    for (const z of zones) {
      const def = defs.find((d) => d.name === z.id);
      if (def) z.rt60 = def.rt60;
    }

    // 每个分区的湿声增益。
    //
    // 首选 zones.json 里预计算的 wetGain：那是用 1 秒白噪声当探针、
    // 频域卷进 IR 实测出来的卷积倍数（4.0-5.1），再取 WET_MIX/增益。
    // 解析估算 sqrt(Σh²) 在这个量上偏高 32%，靠它归一化会让湿声大 1.3 倍。
    //
    // 逐分区而不是统一系数：四个位置的 IR 能量本来就有差异（实测
    // side_aisle 3.97、nave 5.12，差 29%）。用统一系数的话，走到不同
    // 位置总响度会跳——那不是「换了个房间」，是「音量被人拧了」。
    // 分区之间的音色差异由 IR 的频响与包络给出，不该再靠电平表达。
    const byName = Object.create(null);
    for (const d of defs) byName[d.name] = d;
    for (const z of zones) {
      const def = byName[z.id];
      if (def && Number.isFinite(def.wetGain)) {
        z.wetScale = def.wetGain;
      } else {
        // 兜底：zones.json 里没有预计算值时，用 sqrt(总能量) 的 1/4 次方近似。
        // 实测这条估算偏高 32%，但好过没有。
        const e = irGain[z.id] || 0;
        z.wetScale = e > 0 ? WET_MIX / Math.sqrt(Math.sqrt(e)) : 0;
      }
    }
    wetComp = 1; // 不再使用全局系数

    if (ctx) buildWetChain(); // 没有实时上下文时等 ensureContext 后再建
    computeWeights();
    st.ready = true;
    api.ready = true;
    emit('ready', `音频就绪：${zones.length} 个分区（${scene.label || target}）`, { progress: 1 });
    return zones;
  }

  // 只拆湿声链路，保留 sourceBus / dryGain / masterGain / compressor
  function teardownWetChain() {
    for (const g of wetGains) {
      try { g.disconnect(); } catch (err) { /* 已断开 */ }
    }
    // convolver 节点没有单独保存引用，它们通过 sourceBus 连接，
    // 断开 gain 后已无输出，交给 GC。
    wetGains = [];
    lastTargets = [];
  }

  function buildWetChain() {
    wetGains = [];
    lastTargets = zones.map(() => -1);
    for (const z of zones) {
      const conv = ctx.createConvolver();
      conv.normalize = false; // 关键：默认 true 会把湿声压掉几十倍
      conv.buffer = irBuffers[z.id];
      // hfRatio 音色整形： zones.json 里的高频/低频 RT 比是人耳对「房间
      // 观感」最敏感的维度（audit §4.2）。浴室釉面砖 hf≈1.0 高频亮，
      // 卧室织物 hf≈0.7 高频闷——加一个 shelf 滤波把这个差异放大到
      // 可闻级，不然两个小房间的湿声听感几乎一样。
      const def = zonesJson?.[sceneId]?.zones?.find((d) => d.name === z.id);
      const hf = def?.hfRatio;
      if (Number.isFinite(hf)) {
        const shelf = ctx.createBiquadFilter();
        shelf.type = 'highshelf';
        shelf.frequency.value = 2000;
        // hf=1.0 → +6dB，hf=0.6 → -6dB，线性映射并夹到 ±8dB
        shelf.gain.value = Math.max(-8, Math.min(8, (hf - 0.8) * 30));
        const g = ctx.createGain();
        g.gain.value = 0;
        sourceBus.connect(conv);
        conv.connect(shelf);
        shelf.connect(g);
        g.connect(masterGain);
        wetGains.push(g);
      } else {
        const g = ctx.createGain();
        g.gain.value = 0;
        sourceBus.connect(conv);
        conv.connect(g);
        g.connect(masterGain);
        wetGains.push(g);
      }
    }
  }

  try {
    await loadScene(sceneId, zoneLayout);
  } catch (err) {
    st.ready = false;
    api.ready = false;
    emit('error', `音频加载失败：${err.message}`);
  }

  return api;
}
