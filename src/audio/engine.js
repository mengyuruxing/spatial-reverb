/* 位置卷积引擎：用户音乐 → 干声 + 分区 IR → 主输出。
 * zones.json 提供 IR 条目与标定；实际坐标由场景布局传入。
 */
import { loadAudioPack } from './pack.js';

const ZONES_URL = 'audio/zones.json';
const WEIGHT_SMOOTH = 0.08;
const DEFAULT_MASTER = 0.8;
const DEFAULT_WET = 0.4;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clamp01 = (v) => clamp(Number.isFinite(Number(v)) ? Number(v) : 0, 0, 1);

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} 返回 ${response.status}`);
  return response.json();
}

function energyOf(buffer) {
  let energy = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    for (const sample of buffer.getChannelData(ch)) energy += sample * sample;
  }
  return energy;
}

export async function createAudioEngine({ sceneId: initialSceneId = 'cathedral', onStatus = () => {}, zoneLayout = null, activate = false } = {}) {
  let sceneId = initialSceneId;
  let ctx = null;
  let externallySuspended = false; // 后台/暂停的许可由主程序统一仲裁
  let tempCtx = null;
  let sourceBus = null;
  let dryGain = null;
  let masterGain = null;
  let roomBus = null;
  let compressor = null;
  let wetGains = [];
  let wetNodes = [];
  let lastTargets = [];
  let irBuffers = {};
  let irGain = {};
  let zones = [];
  let zonesJson = null;
  let packEntries = null;
  let disposed = false;
  let starting = false;
  let userBuffer = null;
  let userName = '';
  let userOffset = 0;
  let resumeAfterLoad = false;
  let pendingAutoplay = false;
  let activeNode = null;
  let activeClock = 0;
  let activeFrom = 0;
  let activeDuration = 0;
  let roomMode = false;
  let loadSerial = 0;
  const st = { ready: false, playing: false, sceneId, sourceName: '', listener: [0, 0], weights: {}, master: DEFAULT_MASTER, wet: DEFAULT_WET };

  const emit = (type, message, extra = {}) => {
    try { onStatus({ type, message, ...extra }); } catch (error) { console.warn('[audio] onStatus', error); }
  };
  const getTempContext = () => {
    if (!tempCtx) {
      const OC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      tempCtx = OC ? new OC(2, 1, 48000) : new (window.AudioContext || window.webkitAudioContext)();
    }
    return tempCtx;
  };
  const decodeBuffer = (bytes) => new Promise((resolve, reject) => {
    const target = ctx || getTempContext();
    try {
      const pending = target.decodeAudioData(bytes, resolve, reject);
      if (pending?.then) pending.then(resolve, reject);
    } catch (error) { reject(error); }
  });
  const lvlDry = (w) => Math.cos(clamp01(w) * Math.PI / 2);
  const lvlWet = (w) => Math.sin(clamp01(w) * Math.PI / 2);

  function ensureContext() {
    if (disposed) throw new Error('音频引擎已释放');
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('当前浏览器不支持 Web Audio API');
      ctx = new AC({ latencyHint: 'interactive' });
      buildGraph();
      ctx.onstatechange = () => {
        if (ctx.state === 'running' && pendingAutoplay && userBuffer && !st.playing) {
          pendingAutoplay = false;
          startBuffer(userBuffer, userOffset);
          emit('play', `正在播放 ${userName}`);
        }
      };
    }
    if (!externallySuspended && ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }

  function buildGraph() {
    sourceBus = ctx.createGain();
    dryGain = ctx.createGain();
    masterGain = ctx.createGain();
    roomBus = ctx.createGain();
    compressor = ctx.createDynamicsCompressor();
    dryGain.gain.value = lvlDry(st.wet);
    masterGain.gain.value = st.master;
    compressor.threshold.value = -6;
    compressor.knee.value = 12;
    compressor.ratio.value = 2;
    compressor.attack.value = 0.006;
    compressor.release.value = 0.2;
    sourceBus.connect(dryGain);
    dryGain.connect(masterGain);
    roomBus.connect(masterGain);
    masterGain.connect(compressor);
    compressor.connect(ctx.destination);
    if (zones.length) buildWetChain();
  }

  function applyWeights(force = false) {
    if (!ctx || wetGains.length !== zones.length) return;
    const now = ctx.currentTime;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const target = roomMode ? 0 : (z.weight || 0) * lvlWet(st.wet) * z.wetScale;
      if (!force && Math.abs(lastTargets[i] - target) < 0.0008) continue;
      lastTargets[i] = target;
      wetGains[i].gain.cancelScheduledValues(now);
      wetGains[i].gain.setTargetAtTime(target, now, WEIGHT_SMOOTH);
    }
  }

  function setListener(x, z) {
    st.listener[0] = Number.isFinite(+x) ? +x : 0;
    st.listener[1] = Number.isFinite(+z) ? +z : 0;
    const raw = zones.map((zone) => {
      const dx = st.listener[0] - zone.position[0];
      const dz = st.listener[1] - zone.position[2];
      return zone.influence ** 2 / (dx * dx + dz * dz + zone.radius ** 2 * 0.16 || 1e-6);
    });
    const sum = raw.reduce((a, b) => a + b, 0);
    st.weights = {};
    for (let i = 0; i < zones.length; i++) {
      zones[i].weight = sum > 0 ? raw[i] / sum : 1 / zones.length;
      st.weights[zones[i].id] = zones[i].weight;
    }
    applyWeights();
  }

  function resolveLayout(defs, layout) {
    if (!Array.isArray(layout)) throw new Error(`场景 ${sceneId} 缺少几何分区坐标`);
    const byId = new Map(layout.map((z) => [z.id, z]));
    return defs.map((def) => {
      const actual = byId.get(def.name);
      if (!actual) throw new Error(`场景 ${sceneId} 缺少分区 ${def.name}`);
      return {
        ...actual, id: def.name, label: actual.label || def.name,
        rt60: def.rt60,
        wetScale: Number.isFinite(def.wetGain) ? def.wetGain
          : (irGain[def.name] > 0 ? 0.5 / Math.sqrt(Math.sqrt(irGain[def.name])) : 0),
        weight: 0,
      };
    });
  }

  function teardownWetChain() {
    for (const node of wetNodes) {
      if (node.disconnect) node.disconnect();
      if (node.buffer) node.buffer = null;
    }
    wetNodes = [];
    wetGains = [];
    lastTargets = [];
  }

  function buildWetChain() {
    wetGains = [];
    wetNodes = [];
    lastTargets = zones.map(() => -1);
    for (const zone of zones) {
      const conv = ctx.createConvolver();
      conv.normalize = false;
      conv.buffer = irBuffers[zone.id];
      // IR 已含逐频衰减；这里只做小幅展示音色差，不替代实际频谱。
      const def = zonesJson?.[sceneId]?.zones?.find((d) => d.name === zone.id);
      const hf = def?.hfRatio;
      const shelf = ctx.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = 2000;
      shelf.gain.value = Number.isFinite(hf) ? clamp((hf - 0.8) * 8, -3, 3) : 0;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      sourceBus.connect(conv);
      conv.connect(shelf);
      shelf.connect(gain);
      gain.connect(roomBus);
      wetGains.push(gain);
      wetNodes.push(conv, shelf, gain);
    }
    applyWeights(true);
  }

  async function getPackEntries() {
    if (!packEntries) {
      emit('loading', '正在读取音频包…', { progress: 0 });
      packEntries = await loadAudioPack((progress) => emit('loading', '正在读取音频包…', { progress }));
    }
    return packEntries;
  }

  async function loadScene(nextSceneId, layoutOverride = zoneLayout) {
    const serial = ++loadSerial;
    const target = nextSceneId || sceneId;
    resumeAfterLoad = st.playing;
    teardownWetChain();
    if (st.playing) stopCurrent();
    emit('loading', '正在读取分区配置…', { progress: 0 });
    zonesJson ||= await fetchJson(ZONES_URL);
    const scene = zonesJson[target];
    if (!scene?.zones?.length) throw new Error(`zones.json 里没有场景「${target}」`);
    const pack = await getPackEntries();
    const nextBuffers = {};
    const nextGain = {};
    for (const def of scene.zones) {
      const key = `${target}/${def.name}`;
      if (!pack[key]) throw new Error(`音频包里缺少 ${key}`);
      if (serial !== loadSerial || disposed) return [];
      const buffer = await decodeBuffer(pack[key].slice(0));
      nextBuffers[def.name] = buffer;
      nextGain[def.name] = energyOf(buffer);
    }
    if (serial !== loadSerial || disposed) return [];
    teardownWetChain();
    irBuffers = nextBuffers;
    irGain = nextGain;
    sceneId = target;
    st.sceneId = target;
    zones = resolveLayout(scene.zones, layoutOverride);
    if (ctx) buildWetChain();
    setListener(st.listener[0], st.listener[1]);
    st.ready = true;
    api.ready = true;
    emit('ready', `音频就绪：${zones.length} 个分区（${scene.label || target}）`, { progress: 1 });
    if (resumeAfterLoad && userBuffer && ctx?.state === 'running') {
      startBuffer(userBuffer, userOffset);
      emit('play', `正在播放 ${userName}`);
    }
    resumeAfterLoad = false;
    return zones;
  }

  function saveOffset() {
    if (activeNode) userOffset = Math.min(ctx.currentTime - activeClock + activeFrom, activeDuration);
  }

  function stopCurrent() {
    saveOffset();
    if (activeNode) {
      activeNode.onended = null;
      try { activeNode.stop(); } catch { /* Already stopped. */ }
      activeNode.disconnect();
      activeNode = null;
    }
    st.playing = false;
  }

  function startBuffer(buffer, offset) {
    stopCurrent();
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(sourceBus);
    activeFrom = clamp(offset, 0, Math.max(0, buffer.duration - 0.01));
    node.start(0, activeFrom);
    activeNode = node;
    activeDuration = buffer.duration;
    activeClock = ctx.currentTime;
    node.onended = () => {
      if (activeNode !== node) return;
      activeNode = null;
      st.playing = false;
      userOffset = 0;
      emit('ended', '播放结束');
    };
    st.playing = true;
  }

  async function play() {
    if (!st.ready || disposed || starting) return false;
    if (st.playing) return true;
    if (!userBuffer) {
      emit('error', '请先上传一首音乐，再开始空间混响体验');
      return false;
    }
    starting = true;
    try {
      ensureContext();
      await ctx.resume();
      pendingAutoplay = false;
      if (ctx.state !== 'running') throw new Error('音频尚未激活，请再次点击播放');
      if (userOffset >= userBuffer.duration) userOffset = 0;
      startBuffer(userBuffer, userOffset);
      st.sourceName = userName;
      emit('play', `正在播放 ${userName}`);
      return true;
    } finally { starting = false; }
  }

  function pause() {
    if (!st.playing) return;
    resumeAfterLoad = false;
    stopCurrent();
    pendingAutoplay = false;
    emit('pause', '已暂停');
  }

  async function loadUserFile(file) {
    if (!file || disposed) throw new Error('没有收到音频文件');
    const wasPlaying = st.playing;
    if (wasPlaying) stopCurrent();
    emit('loading', `正在解码 ${file.name}…`, { kind: 'user', progress: 0 });
    const buffer = await decodeBuffer(await file.arrayBuffer());
    userBuffer = buffer;
    userName = file.name;
    st.sourceName = file.name;
    userOffset = 0;
    emit('ready', `已载入 ${file.name}（${buffer.duration.toFixed(1)} 秒）`, { kind: 'user', progress: 1 });
    if (wasPlaying) await play();
  }

  function setRoomMode(on) {
    roomMode = !!on;
    if (!ctx) return;
    const now = ctx.currentTime;
    dryGain.gain.setTargetAtTime(roomMode ? 0 : lvlDry(st.wet), now, 0.04);
    applyWeights(true);
  }

  const api = {
    ready: false,
    get zones() { return zones; },
    getCtx() { return ctx; },
    getMasterGain() { return masterGain; },
    getSourceBus() { return sourceBus; },
    getSourceChannels() { return userBuffer?.numberOfChannels || 1; },
    ensureContext,
    async setContextActive(value) {
      externallySuspended = !value;
      if (!ctx || ctx.state === 'closed') return;
      if (value) await ctx.resume();
      else await ctx.suspend();
    },
    setListener,
    setMaster(v) {
      st.master = clamp01(v);
      if (masterGain) masterGain.gain.setTargetAtTime(st.master, ctx.currentTime, 0.03);
    },
    setWet(v) {
      st.wet = clamp01(v);
      if (dryGain) dryGain.gain.setTargetAtTime(roomMode ? 0 : lvlDry(st.wet), ctx.currentTime, 0.05);
      applyWeights(true);
    },
    setRoomMode,
    getRoomIRs() { return zones.map((z) => ({ zoneId: z.id, buffer: irBuffers[z.id], wetGain: z.wetScale })); },
    loadScene,
    loadUserFile,
    play,
    pause,
    getState() {
      return { ...st, position: [...st.listener], weights: { ...st.weights }, hasUserTrack: !!userBuffer, roomMode };
    },
    dispose() {
      disposed = true;
      loadSerial++;
      stopCurrent();
      teardownWetChain();
      for (const node of [sourceBus, dryGain, roomBus, masterGain, compressor]) node?.disconnect();
      if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {});
      if (tempCtx && tempCtx.state !== 'closed') tempCtx.close?.().catch?.(() => {});
      ctx = tempCtx = null;
      st.ready = api.ready = false;
    },
  };

  // 在「进入」按钮的同步手势内建立 AudioContext，后续只做网络/解码。
  if (activate) ensureContext();
  try { await loadScene(sceneId, zoneLayout); }
  catch (error) {
    st.ready = api.ready = false;
    emit('error', `音频加载失败：${error.message}`);
  }
  return api;
}
