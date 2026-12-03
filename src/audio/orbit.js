/* ============================================================
   环绕音源 · 8D 环绕的「声源是变量」
   ============================================================

   把 demo 音乐从固定位置的权重卷积里摘出来，挂到一个
   绕听者飞行的 PannerNode 上。路径是利萨茹曲线：

     x = R · sin(a · ratioX + phase)
     z = R · sin(a · ratioZ)

   圆圈是 ratioX=ratioZ=1 的特例；ratioZ=2 时走出 8 字。

   双源对转：第二颗球反向转，只有它的 PannerNode 不挂音乐
   而挂环境声层的一条副本——两颗球交叠时产生相位干涉，
   这是「8D」视频里最让人上头的那种绕麻感。

   状态机：main.js 每帧调 update(dt, listenerPos)，路径参数
   由 HUD 控件写进来（速度/路径形状/双源开关）。
   ============================================================ */

const TAU = Math.PI * 2;

export function createOrbitAudio({ getCtx, getMasterGain, onStatus }) {
  let ctx = null;
  let pannerA = null;
  let pannerB = null;
  let gainA = null;
  let gainB = null;
  let sourceNode = null;      // 音乐源接进来的入口

  // 参数（HUD 可改）
  let enabled = false;
  let speed = 0.5;            // 圈/秒基数
  let pathMode = 'lissajous'; // 'circle' | 'lissajous'
  let dualSource = false;
  let radius = 3.2;           // 环绕半径（相对听者/化身）

  // 运行相位
  let phase = 0;
  const posA = { x: 0, y: 1.7, z: 0 };
  const posB = { x: 0, y: 1.7, z: 0 };

  function ensureNodes() {
    if (ctx) return;
    ctx = getCtx?.();
    if (!ctx) return;
    const master = getMasterGain?.();
    if (!master) return;

    pannerA = ctx.createPanner();
    pannerA.panningModel = 'HRTF';
    pannerA.distanceModel = 'inverse';
    pannerA.refDistance = 1.2;
    pannerA.rolloffFactor = 0.8;   // 环绕半径小，衰减要柔
    pannerA.maxDistance = 30;
    gainA = ctx.createGain();
    gainA.gain.value = 1.0;
    gainA.connect(pannerA);
    pannerA.connect(master);

    pannerB = ctx.createPanner();
    pannerB.panningModel = 'HRTF';
    pannerB.distanceModel = 'inverse';
    pannerB.refDistance = 1.2;
    pannerB.rolloffFactor = 0.8;
    pannerB.maxDistance = 30;
    gainB = ctx.createGain();
    gainB.gain.value = 0.0;        // 双源关时静音
    gainB.connect(pannerB);
    pannerB.connect(master);
  }

  // 把「音乐源」接进环绕链。musicOut 是 engine.js demo 的输出节点，
  // 接入后音乐从固定权重卷积切换到飞行 PannerNode。
  function attach(musicOut) {
    ensureNodes();
    if (!ctx || !musicOut) return false;
    detach();
    sourceNode = musicOut;
    musicOut.connect(gainA);
    if (dualSource) musicOut.connect(gainB);
    return true;
  }

  function detach() {
    if (sourceNode && gainA) {
      try { sourceNode.disconnect(gainA); } catch { /* 已断开 */ }
      try { sourceNode.disconnect(gainB); } catch { /* 已断开 */ }
    }
    sourceNode = null;
  }

  // 路径采样：mode 下的归一化圆/8字，双源 B 反向
  function samplePath(t, out) {
    const a = t * TAU * speed;
    if (pathMode === 'lissajous') {
      out.x = Math.sin(a) * radius;
      out.z = Math.sin(a * 2 + Math.PI / 2) * radius * 0.7;
    } else {
      out.x = Math.cos(a) * radius;
      out.z = Math.sin(a) * radius;
    }
  }

  function update(dt, listenerPos, orbA, orbB) {
    if (!enabled || !ctx) return;
    phase += dt;
    samplePath(phase, posA);

    // 位置 = 听者 + 路径偏移（音源绕「人」转，不是绕房间中心）
    const ax = listenerPos.x + posA.x;
    const az = listenerPos.z + posA.z;
    posA.y = 1.7 + Math.sin(phase * speed * TAU * 0.5) * 0.8;   // 明显起伏，环绕立体化
    if (pannerA) {
      // AudioParam 平滑插值：直接 .value 赋值会逐帧跳变，
      // HRTF 在跳变瞬间产生爆音/梳状滤波——8D「不明显」的技术根因之一。
      // 时间常数 0.05s：比帧间隔长（平滑），比绕圈周期短（不失真）。
      pannerA.positionX.setTargetAtTime(ax, ctx.currentTime, 0.05);
      pannerA.positionY.setTargetAtTime(posA.y, ctx.currentTime, 0.05);
      pannerA.positionZ.setTargetAtTime(az, ctx.currentTime, 0.05);
    }
    if (orbA) {
      orbA.position.set(ax, posA.y, az);
      orbA.visible = true;
    }

    // B 源：反向 + 半相位差
    if (dualSource && pannerB) {
      const a = -phase * TAU * speed + Math.PI;
      posB.x = listenerPos.x + Math.cos(a) * radius;
      posB.z = listenerPos.z + Math.sin(a) * radius;
      posB.y = 1.7 - Math.sin(phase * speed * TAU * 0.5) * 0.4;
      pannerB.positionX.setTargetAtTime(posB.x, ctx.currentTime, 0.05);
      pannerB.positionY.setTargetAtTime(posB.y, ctx.currentTime, 0.05);
      pannerB.positionZ.setTargetAtTime(posB.z, ctx.currentTime, 0.05);
      if (orbB) { orbB.position.set(posB.x, posB.y, posB.z); orbB.visible = true; }
    } else if (orbB) {
      orbB.visible = false;
    }
  }

  function setEnabled(on) {
    enabled = on;
    if (on) ensureNodes();
    if (!on) {
      phase = 0;
      if (orbA) orbA.visible = false;
      if (orbB) orbB.visible = false;
    }
  }

  function setParams({ newSpeed, newPathMode, newDual }) {
    if (Number.isFinite(newSpeed)) speed = Math.max(0.05, Math.min(2.0, newSpeed));
    if (newPathMode === 'circle' || newPathMode === 'lissajous') {
      if (newPathMode !== pathMode) phase = 0;   // 换路径归相位，避免跳变
      pathMode = newPathMode;
    }
    if (typeof newDual === 'boolean') {
      if (newDual !== dualSource && sourceNode) {
        if (newDual) sourceNode.connect(gainB);
        else { try { sourceNode.disconnect(gainB); } catch { /* noop */ } }
      }
      dualSource = newDual;
      if (gainB) gainB.gain.value = newDual ? 0.85 : 0.0;
    }
  }

  return {
    attach, detach, update, setEnabled, setParams,
    get enabled() { return enabled; },
    dispose() {
      detach();
      [pannerA, pannerB].forEach((p) => p?.disconnect());
      gainA?.disconnect(); gainB?.disconnect();
    },
  };
}
