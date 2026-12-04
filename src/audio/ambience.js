/* 音效空间 · 环境声层（空间化 ambience）
 * BufferSource → sourceGain → PannerNode(HRTF) ├→ master
 *                                               └→ 分区 roomSend → ConvolverNode → master
 * 所有环境声共用音乐的 AudioContext、主音量与后台播放许可。
 */
import { loadAudioPack } from './pack.js';

const ROOM_SEND_LEVEL = 0.18;
const loadedBuffers = new Map();

function setPosition(node, position, time = 0) {
  const [x, y, z] = position;
  if (node.positionX) {
    node.positionX.setTargetAtTime(x, time, 0.04);
    node.positionY.setTargetAtTime(y, time, 0.04);
    node.positionZ.setTargetAtTime(z, time, 0.04);
  } else node.setPosition(x, y, z);
}

export function createAmbience({ getMasterGain, getCtx, onStatus = () => {} } = {}) {
  let sources = [];
  let convolvers = [];
  let roomSends = [];
  let currentScene = '';
  let playing = false;
  let pending = false;
  let loadSerial = 0;
  let disposed = false;

  async function decode(name) {
    const ctx = getCtx?.();
    const key = `amb/${name}`;
    const hit = loadedBuffers.get(key);
    if (hit?.ctx === ctx) return hit.buffer;
    const pack = await loadAudioPack();
    if (!pack[key]) throw new Error(`音频包缺少 ${key}`);
    const buffer = await ctx.decodeAudioData(pack[key].slice(0));
    loadedBuffers.set(key, { ctx, buffer });
    return buffer;
  }

  async function loadScene(sceneId, ambienceDefs, roomIRs = []) {
    const serial = ++loadSerial;
    pending = true;
    stopAll();
    currentScene = sceneId;
    const defs = (Array.isArray(ambienceDefs) ? ambienceDefs : []).filter(
      (def) => typeof def?.audio === 'string' && /^[A-Za-z0-9_-]+\.wav$/.test(def.audio),
    );
    const ctx = getCtx?.();
    const master = getMasterGain?.();
    if (!defs.length || !ctx || !master || disposed) { pending = false; return 0; }

    for (const ir of roomIRs) {
      if (!ir?.buffer || !Number.isFinite(ir.wetGain)) continue;
      const convolver = ctx.createConvolver();
      convolver.normalize = false;
      convolver.buffer = ir.buffer;
      const send = ctx.createGain();
      send.gain.value = 0;
      convolver.connect(send);
      send.connect(master);
      convolvers.push({ convolver, zoneId: ir.zoneId });
      roomSends.push({ send, zoneId: ir.zoneId, wetGain: ir.wetGain });
    }

    for (const def of defs) {
      try {
        const buffer = await decode(def.audio);
        if (serial !== loadSerial || disposed || ctx.state === 'closed') { pending = false; return 0; }
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = def.loop !== false;
        const sourceGain = ctx.createGain();
        sourceGain.gain.value = playing ? Math.max(0, Number.isFinite(def.gain) ? def.gain : 1) : 0;
        const panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = 1;
        panner.maxDistance = Number.isFinite(def.maxDistance) ? def.maxDistance : 20;
        panner.rolloffFactor = 1.2;
        setPosition(panner, def.position || [0, 0, 0]);
        source.connect(sourceGain);
        sourceGain.connect(panner);
        panner.connect(master);
        for (const { convolver } of convolvers) panner.connect(convolver);
        source.start();
        // AudioContext 的挂起/恢复由主程序统一控制。
        sources.push({ def, source, sourceGain, panner });
      } catch (error) {
        console.warn(`[ambience] ${def.id} 加载失败`, error.message);
      }
    }
    if (sources.length !== defs.length) {
      onStatus({ type: 'error', message: `${sources.length}/${defs.length} 个环境声已载入，请查看加载日志` });
    }
    pending = false;
    return sources.length;
  }

  function setListener(x, y, z) {
    const ctx = getCtx?.();
    if (!ctx || ctx.state === 'closed') return;
    setPosition(ctx.listener, [x, y, z], ctx.currentTime);
  }

  function update(weights) {
    for (const { send, zoneId, wetGain } of roomSends) {
      send.gain.setTargetAtTime(ROOM_SEND_LEVEL * (weights?.[zoneId] || 0) * wetGain, getCtx().currentTime, 0.08);
    }
  }

  function stopAll() {
    for (const s of sources) {
      try { s.source.onended = null; s.source.stop(); } catch { /* Already stopped. */ }
      for (const node of [s.source, s.sourceGain, s.panner]) {
        try { node.disconnect(); } catch { /* Already disconnected. */ }
      }
    }
    sources = [];
    for (const { convolver } of convolvers) {
      convolver.disconnect();
      convolver.buffer = null;
    }
    for (const { send } of roomSends) send.disconnect();
    convolvers = [];
    roomSends = [];
  }

  return {
    loadScene,
    setListener,
    update,
    async setPlaying(value) {
      playing = !!value;
      for (const source of sources) {
        source.sourceGain.gain.setTargetAtTime(playing ? Math.max(0, source.def.gain ?? 1) : 0, getCtx().currentTime, 0.04);
      }
    },
    stopAll,
    dispose() {
      if (disposed) return;
      disposed = true;
      loadSerial++;
      stopAll();
      loadedBuffers.clear();
    },
    inspect() {
      return {
        scene: currentScene,
        activeSources: sources.map((s) => s.def.id),
        sourceGains: sources.map((s) => ({ id: s.def.id, gain: s.sourceGain.gain.value })),
        wetZones: convolvers.map((c) => c.zoneId),
        playing,
      pending,
        contextState: getCtx?.()?.state || 'unavailable',
      };
    },
  };
}
