/* Position-driven HRTF orbit. The fixed room chain is muted by its caller. */
const TAU = Math.PI * 2;

export function createOrbitAudio({ getCtx, getMasterGain }) {
  let ctx = null;
  let input = null;
  let splitter = null;
  let gainA = null;
  let gainB = null;
  let pannerA = null;
  let pannerB = null;
  let source = null;
  let channels = 1;
  let dual = false;
  let enabled = false;
  let speed = 0.35;
  let pathMode = 'circle';
  let phase = 0;
  let orbA = null;
  let orbB = null;
  let wetConv = null;
  let wetGain = null;
  let wetZoneId = '';
  let wetDualConnected = false;
  const roomIRs = new Map();
  const targetA = { x: 0, y: 1.7, z: 0 };
  const targetB = { x: 0, y: 1.7, z: 0 };

  function createPanner() {
    const node = ctx.createPanner();
    node.panningModel = 'HRTF';
    node.distanceModel = 'inverse';
    node.refDistance = 1.2;
    node.rolloffFactor = 0.8;
    node.maxDistance = 30;
    return node;
  }

  function ensureNodes() {
    if (ctx || !getCtx?.() || !getMasterGain?.()) return;
    ctx = getCtx();
    input = ctx.createGain();
    input.gain.value = 0;
    gainA = ctx.createGain();
    gainB = ctx.createGain();
    gainB.gain.value = 0;
    pannerA = createPanner();
    pannerB = createPanner();
    splitter = ctx.createChannelSplitter(2);
    input.connect(gainA);
    input.connect(gainB);
    gainA.connect(pannerA);
    gainB.connect(pannerB);
    pannerA.connect(getMasterGain());
    pannerB.connect(getMasterGain());
  }

  function attach(node) {
    ensureNodes();
    if (!ctx) return false;
    source?.disconnect(input);
    source = node;
    source.connect(input);
    return true;
  }

  function setEnabled(value) {
    ensureNodes();
    enabled = !!value;
    if (input) input.gain.value = enabled ? 1 : 0;
    if (wetGain) wetGain.gain.value = enabled ? wetGain.gain.value : 0;
    if (!enabled) {
      orbA && (orbA.visible = false);
      orbB && (orbB.visible = false);
    }
  }

  function setSourceChannels(count) {
    channels = count >= 2 ? 2 : 1;
    if (channels < 2) setParams({ newDual: false });
  }

  function setParams({ newSpeed, newPathMode, newDual }) {
    if (Number.isFinite(newSpeed)) speed = Math.max(0.05, Math.min(1.2, newSpeed));
    if (newPathMode === 'circle' || newPathMode === 'lissajous') {
      if (newPathMode !== pathMode) phase = 0;
      pathMode = newPathMode;
    }
    if (typeof newDual === 'boolean') {
      dual = newDual && channels === 2;
      if (!gainB) return;
      gainB.gain.value = dual ? 1 : 0;
      if (dual) {
        try { input.disconnect(gainA); } catch { /* No direct path in stereo mode. */ }
        try { input.disconnect(gainB); } catch { /* No direct path in stereo mode. */ }
        splitter.connect(gainA, 0);
        splitter.connect(gainB, 1);
        input.connect(splitter);
      } else {
        try { input.disconnect(splitter); } catch { /* Splitter has not been attached. */ }
        splitter.disconnect();
        input.connect(gainA);
        input.connect(gainB);
      }
    }
  }

  function setRoomIR(buffer, wetScale, zoneId) {
    roomIRs.set(zoneId, { buffer, wetScale });
  }

  function setRoomWeights(weights) {
    if (!ctx || !input) return;
    const [zoneId, weight] = Object.entries(weights || {}).sort((a, b) => b[1] - a[1])[0] || [];
    const ir = roomIRs.get(zoneId);
    if (!ir) return;
    if (!wetConv) {
      wetConv = ctx.createConvolver();
      wetConv.normalize = false;
      wetGain = ctx.createGain();
      wetGain.gain.value = 0;
      pannerA.connect(wetConv);
      wetConv.connect(wetGain);
      wetGain.connect(getMasterGain());
    }
    if (wetZoneId !== zoneId) {
      wetConv.buffer = ir.buffer;
      wetZoneId = zoneId;
    }
    wetGain.gain.setTargetAtTime(enabled ? ir.wetScale * weight : 0, ctx.currentTime, 0.08);
  }

  function move(panner, target) {
    const now = ctx.currentTime;
    if (panner.positionX) {
      panner.positionX.setTargetAtTime(target.x, now, 0.05);
      panner.positionY.setTargetAtTime(target.y, now, 0.05);
      panner.positionZ.setTargetAtTime(target.z, now, 0.05);
    } else panner.setPosition(target.x, target.y, target.z);
  }

  function update(dt, listener, nextA, nextB) {
    orbA = nextA || orbA;
    orbB = nextB || orbB;
    if (!enabled || !ctx) return;
    phase += dt;
    const a = phase * TAU * speed;
    const circle = pathMode === 'circle';
    targetA.x = listener.x + (circle ? Math.cos(a) : Math.sin(a)) * 3.2;
    targetA.z = listener.z + (circle ? Math.sin(a) : Math.sin(a * 2 + Math.PI / 2) * 0.7) * 3.2;
    targetA.y = 1.7 + Math.sin(a * 0.5) * 0.8;
    move(pannerA, targetA);
    if (orbA) { orbA.position.set(targetA.x, targetA.y, targetA.z); orbA.visible = true; }
    if (dual) {
      const b = -a + Math.PI;
      targetB.x = listener.x + (circle ? Math.cos(b) : Math.sin(b)) * 3.2;
      targetB.z = listener.z + (circle ? Math.sin(b) : Math.sin(b * 2 + Math.PI / 2) * 0.7) * 3.2;
      targetB.y = 1.7 - Math.sin(a * 0.5) * 0.4;
      move(pannerB, targetB);
      if (wetConv && !wetDualConnected) {
        pannerB.connect(wetConv);
        wetDualConnected = true;
      }
      if (orbB) { orbB.position.set(targetB.x, targetB.y, targetB.z); orbB.visible = true; }
    } else if (orbB) orbB.visible = false;
  }

  return {
    attach, setEnabled, setParams, setSourceChannels, setRoomIR, setRoomWeights, update,
    get enabled() { return enabled; },
    inspect() {
      return {
        enabled, dualSource: dual, dualAvailable: channels === 2, attached: !!source,
        outputGain: input?.gain.value || 0, wetZoneId,
        targets: [{ ...targetA }, { ...targetB }],
        panners: [pannerA, pannerB].filter(Boolean).map((p) => ({ model: p.panningModel, x: p.positionX.value, y: p.positionY.value, z: p.positionZ.value })),
      };
    },
    dispose() {
      source?.disconnect(input);
      for (const node of [input, splitter, gainA, gainB, pannerA, pannerB, wetConv, wetGain]) node?.disconnect();
      roomIRs.clear();
      ctx = null;
    },
  };
}
