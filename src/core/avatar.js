/* ============================================================
   第三人称化身与虚拟摇杆
   ============================================================

   化身是一个发光小球（声学上它就是「声源载体」：音乐挂在它
   身上，走到哪响到哪）。相机在化身后上方跟随，拖屏可环绕
   化身观察。移动靠屏幕虚拟摇杆（触屏）或 WASD（桌面）。

   听者（audio listener）= 化身：走到哪听到哪，音乐始终贴身环绕。
   ============================================================ */

import * as THREE from 'three';
import { CAMERA } from './contract.js';

export function createAvatar(canvas, camera, colliders, spawn, yaw = 0) {
  // 化身状态：独立于相机的世界坐标
  const position = new THREE.Vector3(spawn[0], 0, spawn[2]);
  const velocity = new THREE.Vector3();
  let heading = yaw + Math.PI;    // 化身朝向（弧度）

  /* ---------- 化身外观：发光小球 + 底环 ---------- */
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(0.16, 20, 16),
    new THREE.MeshBasicMaterial({ color: 0xffe8b8, toneMapped: false }),
  );
  body.position.y = 0.9;
  group.add(body);

  // 底部光环：声波扩散的暗示，随移动呼吸
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xffe8b8, transparent: true, opacity: 0.35,
    side: THREE.DoubleSide, toneMapped: false, depthWrite: false,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.26, 32), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;
  group.add(ring);

  group.position.copy(position);

  /* ---------- 相机跟随参数 ---------- */
  const camOffset = new THREE.Vector3(0, 2.6, 4.2);   // 后上方
  const camPos = new THREE.Vector3();
  const lookTarget = new THREE.Vector3();
  // 出生朝向的正弦余弦（视角恒定的基准：相机永远从这个方位看球）
  const SPAWN_SIN = Math.sin(yaw + Math.PI);
  const SPAWN_COS = Math.cos(yaw + Math.PI);
  let orbitPitch = 0.32;   // 固定俯仰
  let camDistance = 4.2;

  /* ---------- 输入状态 ---------- */
  const keys = new Set();
  let enabled = true;
  const touchMove = { x: 0, z: 0 };
  const joy = { active: false, id: -1, cx: 0, cy: 0, x: 0, y: 0 };

  function collides(x, z) {
    for (const c of colliders) {
      if (x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ) return true;
    }
    return false;
  }

  function moveAxis(axis, amount) {
    if (!amount) return;
    const next = position[axis] + amount;
    const x = axis === 'x' ? next : position.x;
    const z = axis === 'z' ? next : position.z;
    if (!collides(x, z)) position[axis] = next;
  }

  /* ---------- 摇杆 DOM（动态注入，样式内联避免依赖 hud.css） ---------- */
  const joyBase = document.createElement('div');
  const joyKnob = document.createElement('div');
  joyBase.className = 'avatar-joystick';
  joyKnob.className = 'avatar-joystick-knob';
  joyBase.appendChild(joyKnob);
  document.body.appendChild(joyBase);

  const onJoyDown = (e) => {
    if (!enabled) return;
    joy.active = true;
    joy.id = e.pointerId;
    joy.cx = e.clientX; joy.cy = e.clientY;
    joy.x = 0; joy.y = 0;
    joyBase.classList.add('is-active');
    e.preventDefault();
  };
  const onJoyMove = (e) => {
    if (!joy.active || e.pointerId !== joy.id) return;
    const dx = e.clientX - joy.cx, dy = e.clientY - joy.cy;
    const max = 38;
    const len = Math.hypot(dx, dy);
    const cl = Math.min(len, max);
    const nx = len > 0 ? dx / len : 0, ny = len > 0 ? dy / len : 0;
    joyKnob.style.transform = `translate(${nx * cl}px, ${ny * cl}px)`;
    joy.x = nx * (cl / max);
    joy.y = ny * (cl / max);
  };
  const onJoyUp = (e) => {
    if (e.pointerId !== joy.id) return;
    joy.active = false;
    joy.x = 0; joy.y = 0;
    joyKnob.style.transform = '';
    joyBase.classList.remove('is-active');
  };

  /* ---------- 触屏拖动：不做视角旋转（主人反馈：镜头不要乱转）。
     保留事件监听只为了 preventDefault 防页面滚动。 ---------- */
  let dragId = -1;
  const onDown = (e) => { if (enabled) { dragId = e.pointerId; e.preventDefault?.(); } };
  const onMove = (e) => { if (e.pointerId === dragId) e.preventDefault?.(); };
  const onUp = (e) => { if (e.pointerId === dragId) dragId = -1; };

  /* ---------- 键盘（桌面白送，映射到同一移动矢量） ---------- */
  const onKeyDown = (e) => {
    if (e.target?.tagName === 'INPUT' || e.target?.tagName === 'TEXTAREA' || !enabled) return;
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight'].includes(e.code)) e.preventDefault();
    keys.add(e.code);
  };
  const onKeyUp = (e) => keys.delete(e.code);
  const onBlur = () => keys.clear();

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  joyBase.addEventListener('pointerdown', onJoyDown);
  window.addEventListener('pointermove', onJoyMove);
  window.addEventListener('pointerup', onJoyUp);
  window.addEventListener('pointercancel', onJoyUp);

  /* ---------- 每帧更新 ---------- */
  const _fwd = new THREE.Vector3();
  function update(dt) {
    // 输入合成：键盘 + 摇杆
    if (!enabled) return;
    let f = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
    let r = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    f += -joy.y + touchMove.z;
    r += joy.x + touchMove.x;
    const mag = Math.hypot(f, r);
    if (mag > 1) { f /= mag; r /= mag; }

    // 移动方向基准 = 相机方位（SPAWN 恒定）：推上=往屏幕深处走。
    // 用常量而非相机实时位置——相机在跟球平移，实时反算会漂。
    const fx = SPAWN_SIN, fz = SPAWN_COS;          // 屏幕上方 = 远离镜头
    const rx = -fz, rz = fx;                        // 屏幕右方
    const vx = fx * f + rx * r;
    const vz = fz * f + rz * r;
    const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? CAMERA.runSpeed : CAMERA.walkSpeed) * 1.05;
    const tx = vx * speed;
    const tz = vz * speed;

    const blend = 1 - Math.exp(-dt * 12);
    velocity.x = THREE.MathUtils.lerp(velocity.x, tx, blend);
    velocity.z = THREE.MathUtils.lerp(velocity.z, tz, blend);
    moveAxis('x', velocity.x * dt);
    moveAxis('z', velocity.z * dt);

    // 移动时化身面朝移动方向（只影响模型，不影响相机）
    const sp = Math.hypot(velocity.x, velocity.z);
    if (sp > 0.4) {
      const targetHeading = Math.atan2(-velocity.x, -velocity.z);
      let d = targetHeading - heading;
      while (d > Math.PI) d -= TAU;
      while (d < -Math.PI) d += TAU;
      heading += d * Math.min(1, dt * 8);
    }

    // 化身小球呼吸起伏
    body.position.y = 0.9 + Math.sin(performance.now() * 0.002) * 0.03;

    // 相机：化身 + 球坐标偏移，带平滑
    // 第三人称跟随（主人拍板）：镜头绑在球身后固定视角——
    // 始终从「出生朝向」的同一方位看球，球走到哪镜头跟到哪，
    // 但视角本身不转（就像一个摄影机架在球头上方跟着平移）。
    // 移动方向也恒定：推上=远离镜头，推下=走近，所见即所得。
    {
      const cy = Math.cos(orbitPitch), sy = Math.sin(orbitPitch);
      camPos.set(
        position.x + SPAWN_SIN * cy * camDistance,
        1.2 + sy * camDistance,
        position.z + SPAWN_COS * cy * camDistance,
      );
      camera.position.lerp(camPos, 1 - Math.exp(-dt * 10));
      lookTarget.set(position.x, 1.0, position.z);
      camera.lookAt(lookTarget);
    }

    ringMat.opacity = 0.28 + 0.14 * Math.sin(performance.now() * 0.003);
  }

  const TAU = Math.PI * 2;

  return {
    group,
    camera,   // 导览/对比的 reset 需要读 camera.rotation.y
    position,          // 化身世界坐标（y=0 平面）——听者与音频系统用这个
    update,
    setEnabled(v) { enabled = v; if (!v) keys.clear(); },
    // 兼容旧接口：main.js 的导览 reset 用它
    reset(p, _y) {
      position.set(p[0], 0, p[2]);
      velocity.set(0, 0, 0);
      touchMove.x = 0; touchMove.z = 0;
      joy.active = false; joy.x = 0; joy.y = 0;
      joyBase.classList.remove('is-active');
    },
    setMoveOverride(dir, active) {
      if (dir === 'forward') touchMove.z = active ? 1 : (touchMove.z > 0 ? 0 : touchMove.z);
      else if (dir === 'back') touchMove.z = active ? -1 : (touchMove.z < 0 ? 0 : touchMove.z);
      else if (dir === 'right') touchMove.x = active ? 1 : (touchMove.x > 0 ? 0 : touchMove.x);
      else if (dir === 'left') touchMove.x = active ? -1 : (touchMove.x < 0 ? 0 : touchMove.x);
    },
    inspect() { return { enabled, position: position.toArray(), keys: [...keys], touchMove: { ...touchMove } }; },
    lock() {},
    unlock() {},
    pause() {},
    resume() {},
    isFreeLook: () => true,
    isPaused: () => false,
    dispose() {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      joyBase.removeEventListener('pointerdown', onJoyDown);
      window.removeEventListener('pointermove', onJoyMove);
      window.removeEventListener('pointerup', onJoyUp);
      window.removeEventListener('pointercancel', onJoyUp);
      joyBase.remove();
    },
  };
}
