/* 音效空间 · 环境声层（空间化 ambience）
 *
 * 给接线代理的三行接口摘要：
 *   const amb = await createAmbience({ getListenerPos, getMasterGain, getCtx, onStatus });
 *   await amb.loadScene(sceneId, ambienceDefs);  amb.setRoomIR(buffer);  amb.setListener(x,y,z);
 *   amb.stopAll() / amb.dispose()  // dispose = stopAll + 断开发送链
 *
 * 信号链路（每个环境源一条）：
 *   BufferSource(loop) → sourceGain(=def.gain) → PannerNode(HRTF)
 *     ┬→ sendGain(=1) → masterGain            （干声：距离衰减由 panner 自己做）
 *     └→ roomSend(=0.18×def.gain) → convolver → masterGain
 *                                          ↑ IR 由外部 setRoomIR(zoneId, buffer) 注入
 *
 * 说明：
 * - panner 用 'inverse' + rolloff 1.2：比默认 'linear' 衰减更快，走远一点
 *   声源就明显淡出，符合「点状环境声」的直觉；maxDistance 只在 inverse 下
 *   不截断增益，仅作为 rolloff 曲线的尺度参数（refDistance=1 时曲线在
 *   d=maxDistance 处约 -21dB，够安静了）。
 * - roomSend 不经过 panner：混响不应随声源方位转动（房间对每个方向一视
 *   同仁），只随声源响度走，所以从 panner 之后的信号取、电平按 def.gain 缩放。
 * - 一切故障只走 onStatus，绝不向上抛：环境声是装饰层，挂了不能拖垮音乐。
 */

/* 素材从 pack.dat 的 amb/<名字> 条目取，不直接 fetch wav——
 * .wav 请求会被浏览器的下载管理器（IDM/迅雷）拦成下载任务，
 * .dat 不会（engine.js 同款经验）。包格式与 scripts/pack_audio.py 一致。 */
const PACK_URL = 'audio/pack.dat';
const ROOM_SEND_LEVEL = 0.18; // roomSend 相对 def.gain 的比例（见顶部链路图）

/* 解析 pack.dat：magic 8 字节 + 条目数 + 目录表 + 连续数据区。
 * 与 engine.js 的 parsePack 同一份格式，各自独立实现以免互相依赖。 */
function parsePack(buffer) {
  const bytes = new Uint8Array(buffer);
  const magic = new TextDecoder().decode(bytes.subarray(0, 8));
  if (magic !== 'RIRPKG01') throw new Error(`音频包格式不匹配（${magic}）`);
  const view = new DataView(buffer);
  const count = view.getUint32(8, true);
  let cursor = 12;
  const out = {};
  for (let i = 0; i < count; i++) {
    const nameLen = view.getUint16(cursor, true); cursor += 2;
    const name = new TextDecoder().decode(bytes.subarray(cursor, cursor + nameLen)); cursor += nameLen;
    const offset = view.getUint32(cursor, true); cursor += 4;
    const size = view.getUint32(cursor, true); cursor += 4;
    out[name] = buffer.slice(12 + offset, 12 + offset + size);
  }
  return out;
}

let packCache = null;
async function loadPackEntry(name) {
  if (!packCache) {
    const res = await fetch(PACK_URL);
    if (!res.ok) throw new Error(`${PACK_URL} 返回 ${res.status}`);
    packCache = parsePack(await res.arrayBuffer());
  }
  const bytes = packCache['amb/' + name];
  if (!bytes) throw new Error(`音频包里没有 amb/${name}`);
  return bytes;
}

export function createAmbience({ getListenerPos = null, getMasterGain = null, getCtx = null, onStatus = () => {} } = {}) {
  const emit = (type, message) => {
    try {
      onStatus({ type, message });
    } catch (err) {
      console.warn('[ambience] onStatus 回调异常', err);
    }
  };

  /** 当前场景的全部活动源：{ def, source, sourceGain, panner, sendGain, roomSend, convolver } */
  let sources = [];
  /** 专用房间卷积器（整个模块共享一个，IR 由 setRoomIR 注入） */
  let roomConvolver = null;
  let disposed = false;

  function getAudioCtx() {
    if (typeof getCtx === 'function') {
      const c = getCtx();
      if (c) return c;
    }
    throw new Error('环境声尚未拿到 AudioContext（getCtx 未就绪）');
  }

  function getMaster() {
    const g = typeof getMasterGain === 'function' ? getMasterGain() : null;
    if (!g) throw new Error('环境声尚未拿到 masterGain');
    return g;
  }

  /* ------------------------------------------------------------ 加载 */

  async function fetchAndDecode(name) {
    const ctx = getAudioCtx();
    const bytes = await loadPackEntry(name);
    return ctx.decodeAudioData(bytes.slice(0)); // decodeAudioData 会 detach 输入，传私有副本
  }

  /* ------------------------------------------------------------ 场景装配 */

  async function loadScene(sceneId, ambienceDefs) {
    stopAll();
    sources = [];
    const defs = Array.isArray(ambienceDefs) ? ambienceDefs : [];
    if (!defs.length) return;

    let ctx;
    let master;
    try {
      ctx = getAudioCtx();
      master = getMaster();
    } catch {
      // ctx 未就绪（音频引擎还在加载）属于正常时序，静默跳过；
      // 下次 loadScene 会重建。不打扰用户。
      return;
    }

    // 房间卷积器：整场景共用，IR 没注入前 roomSend 静音（convolver.buffer=null
    // 时输出静音，但保险起见把 roomSend 增益也设 0，见下方 per-source）
    if (!roomConvolver) {
      roomConvolver = ctx.createConvolver();
      roomConvolver.normalize = false; // 同 engine：normalize=true 会把湿声压掉几十倍
      roomConvolver.connect(master);
    }

    for (const def of defs) {
      if (!def || typeof def.audio !== 'string') continue;
      // TODO: 'synth:xxx' 程序合成环境源由后续版本实现，本版本直接跳过
      if (def.audio.startsWith('synth:')) continue;
      // 只认裸文件名（无扩展名），防路径穿越
      if (!/^[A-Za-z0-9_-]+$/.test(def.audio)) continue;
      try {
        const buffer = await fetchAndDecode(def.audio);
        buildSource(ctx, master, def, buffer);
      } catch (err) {
        // 单个源失败只跳过它自己：环境声缺一个铃铛不该拖垮整层
        emit('error', `环境声「${def.id || def.audio}」加载失败，已跳过（${err.message}）`);
      }
    }
    emit('ready', `环境声就绪：${sources.length}/${defs.length} 个源（场景 ${sceneId}）`);

    /* 建立单源链路：BufferSource → sourceGain → panner → master
     *                                  └→ roomSend → 共享 convolver */
    function buildSource(ctx, master, def, buffer) {
      const pos = Array.isArray(def.position) ? def.position : [0, 0, 0];
      const gain = Number.isFinite(def.gain) ? Math.max(0, def.gain) : 1;

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = def.loop !== false; // 环境声默认循环

      const sourceGain = ctx.createGain();
      sourceGain.gain.value = gain;

      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 1;
      panner.maxDistance = Number.isFinite(def.maxDistance) ? def.maxDistance : 20;
      panner.rolloffFactor = 1.2;
      setPannerPosition(panner, pos);

      const sendGain = ctx.createGain();
      sendGain.gain.value = 1;

      // 房间湿声电平按 def.gain 等比缩：小声的源不该有大房间回响
      const roomSend = ctx.createGain();
      roomSend.gain.value = roomConvolver.buffer ? ROOM_SEND_LEVEL * gain : 0;

      source.connect(sourceGain);
      sourceGain.connect(panner);
      panner.connect(sendGain);
      sendGain.connect(master);
      sourceGain.connect(roomSend); // 取 panner 前的信号：混响不随方位转（见顶部）
      roomSend.connect(roomConvolver);

      source.start();
      sources.push({ def, source, sourceGain, panner, sendGain, roomSend });
    }
  }

  /* 兼容写法：新浏览器用 AudioParam，旧 Safari 只有 setPosition */
  function setPannerPosition(panner, pos) {
    const [x, y, z] = pos;
    if (panner.positionX) {
      panner.positionX.value = x || 0;
      panner.positionY.value = y || 0;
      panner.positionZ.value = z || 0;
    } else {
      panner.setPosition(x || 0, y || 0, z || 0);
    }
  }

  /* ------------------------------------------------------------ 对外控制 */

  function setListener(x, y, z) {
    // 帧循环每帧都调：ctx 未就绪（音频还在加载）时静默跳过，
    // 不能把「还没就绪」当错误刷屏
    if (typeof getCtx !== 'function' || !getCtx()) return;
    try {
      const ctx = getAudioCtx();
      const l = ctx.listener;
      if (l.positionX) {
        l.positionX.value = x || 0;
        l.positionY.value = y || 0;
        l.positionZ.value = z || 0;
      } else {
        l.setPosition(x || 0, y || 0, z || 0);
      }
      // 前向/上向向量保持默认（-Z 朝前，+Y 朝上）：场景用 yaw 转相机，
      // 这里的朝向由接线方另行调用 setOrientation 扩展，本层不替它决定
    } catch (err) {
      emit('error', `环境声 setListener 失败：${err.message}`);
    }
  }

  function setRoomIR(buffer) {
    try {
      if (!roomConvolver) return; // 场景还没装配，等 loadScene 建好再用
      roomConvolver.buffer = buffer || null;
      // IR 到位后把已存在的 roomSend 从静音推到工作电平；buffer 置空则静音
      for (const s of sources) {
        s.roomSend.gain.value = buffer ? ROOM_SEND_LEVEL * s.sourceGain.gain.value : 0;
      }
    } catch (err) {
      emit('error', `环境声 setRoomIR 失败：${err.message}`);
    }
  }

  /* 停全部源并清空登记。主动 disconnect 能立刻释放 panner 的 HRTF 池
   * （每个 panner 首次渲染要分配卷积核，不小）。 */
  function stopAll() {
    for (const s of sources) {
      try { s.source.onended = null; s.source.stop(); } catch (err) { /* 已经停了 */ }
      for (const node of [s.source, s.sourceGain, s.panner, s.sendGain, s.roomSend]) {
        try { node.disconnect(); } catch (err) { /* 已断开 */ }
      }
    }
    sources = [];
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopAll();
    if (roomConvolver) {
      try {
        roomConvolver.disconnect();
      } catch (err) {
        /* 已断开 */
      }
      roomConvolver = null;
    }
  }

  /* getListenerPos 是接线方给的位置查询（每帧），这里不主动轮询：
   * 接线方每帧拿到位置后调 setListener 转发即可。此处仅在工厂里校验它可调，
   * 避免接线方传了个非函数还以为环境声在工作。 */
  if (getListenerPos && typeof getListenerPos !== 'function') {
    emit('error', '环境声配置错误：getListenerPos 不是函数，位置追踪将不生效');
  }

  return {
    loadScene,
    setListener,
    setRoomIR,
    stopAll,
    dispose,
    getCtx: getAudioCtx,
  };
}
