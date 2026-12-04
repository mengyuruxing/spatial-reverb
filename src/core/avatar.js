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
  let orbitYaw = 0;        // 拖屏环绕角（相对化身朝向）
  let orbitPitch = 0.32;   // 俯仰
  let camDistance = 4.2;

  /* ---------- 输入状态 ---------- */
  const keys = new Set();
  let enabled = true;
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
    const max = 46;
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

  /* ---------- 拖屏环绕视角（未点在摇杆上的触点） ---------- */
  let dragId = -1, dragX = 0, dragY = 0;

  const onDown = (e) => {
    if (!enabled) return;
    dragId = e.pointerId; dragX = e.clientX; dragY = e.clientY;
  };
  const onMove = (e) => {
    if (e.pointerId !== dragId || !enabled) return;
    const dx = e.clientX - dragX, dy = e.clientY - dragY;
    dragX = e.clientX; dragY = e.clientY;
    orbitYaw -= dx * 0.006;
    orbitPitch = Math.max(-0.1, Math.min(1.1, orbitPitch + dy * 0.004));
  };
  const onUp = (e) => { if (e.pointerId === dragId) dragId = -1; };

  /* ---------- 键盘（桌面白送，映射到同一移动矢量） ---------- */
  const onKeyDown = (e) => {
    if (e.target?.tagName === 'INPUT' || e.target?.tagName === 'TEXTAREA') return;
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
    let f = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
    let r = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    f += -joy.y;   // 摇杆上推 = 前进
    r += joy.x;
    const mag = Math.hypot(f, r);
    if (mag > 1) { f /= mag; r /= mag; }

    // 移动方向 = 相机当前朝向的水平投影（推杆上=往屏幕深处走）。
    // 直接从相机实际位置算，不依赖 heading/orbitYaw 的相位组合——
    // 之前的 bug 是移动向量与相机环绕角叠加，推杆时化身斜着走，
    // 相机再跟着转，视觉成了「绕着看不见的点转圈」。
    const camDir = new THREE.Vector3().subVectors(position, camera.position);
    camDir.y = 0;
    if (camDir.lengthSq() < 1e-6) camDir.set(0, 0, -1);
    camDir.normalize();
    // 屏幕右方向 = 前向 × 上
    const camRight = new THREE.Vector3(-camDir.z, 0, camDir.x);
    const vx = camDir.x * f + camRight.x * r;
    const vz = camDir.z * f + camRight.z * r;
    const speed = CAMERA.walkSpeed * 1.05;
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
    const camYaw = heading + orbitYaw;
    const cy = Math.cos(orbitPitch), sy = Math.sin(orbitPitch);
    camPos.set(
      position.x + Math.sin(camYaw) * cy * camDistance,
      1.2 + sy * camDistance,
      position.z + Math.cos(camYaw) * cy * camDistance,
    );
    camera.position.lerp(camPos, 1 - Math.exp(-dt * 8));
    lookTarget.set(position.x, 1.0, position.z);
    camera.lookAt(lookTarget);

    ringMat.opacity = 0.28 + 0.14 * Math.sin(performance.now() * 0.003);
  }

  const TAU = Math.PI * 2;

  return {
    group,
    position,          // 化身世界坐标（y=0 平面）——听者与音频系统用这个
    update,
    setEnabled(v) { enabled = v; if (!v) keys.clear(); },
    // 兼容旧接口：main.js 的导览 reset 用它
    reset(p, _y) {
      position.set(p[0], 0, p[2]);
      velocity.set(0, 0, 0);
    },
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
