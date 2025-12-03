import * as THREE from 'three';
import { CAMERA } from './contract.js';

// First-person controls with pointer lock, drag fallback and axis-separated AABB collision.
export function createController(canvas, camera, colliders, spawn, yaw = 0) {
  const position = new THREE.Vector3(...spawn);
  const keys = new Set();
  const velocity = new THREE.Vector3();
  // Scene yaw=0 means looking toward +Z (three.js default looks toward -Z).
  const euler = new THREE.Euler(0, yaw + Math.PI, 0, 'YXZ');
  const playerRadius = 0.28;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let enabled = true;

  camera.position.copy(position);
  camera.rotation.copy(euler);

  function collides(x, z) {
    for (const b of colliders) {
      if (x + playerRadius > b.minX && x - playerRadius < b.maxX &&
          z + playerRadius > b.minZ && z - playerRadius < b.maxZ) return true;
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

  function onKeyDown(e) {
    if (!enabled) return;
    keys.add(e.code);
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ShiftRight'].includes(e.code)) e.preventDefault();
  }
  function onKeyUp(e) { keys.delete(e.code); }
  function onBlur() { keys.clear(); dragging = false; }

  function look(dx, dy) {
    if (!enabled) return;
    euler.y -= dx * CAMERA.lookSensitivity;
    euler.x -= dy * CAMERA.lookSensitivity;
    euler.x = THREE.MathUtils.clamp(euler.x, -1.35, 1.35);
    camera.quaternion.setFromEuler(euler);
  }

  function onPointerDown(e) {
    if (!enabled || e.button !== 0) return;
    dragging = true;
    lastX = e.clientX; lastY = e.clientY;
    canvas.classList.add('is-dragging');
    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch { /* capture is optional; drag-to-look still works */ }
  }
  // 拖拽模式下的额外灵敏度倍数。
  //
  // 为什么需要：指针锁定时鼠标可以无限移动，拖拽模式下鼠标最多走完窗口宽度
  // （1440px），按基础灵敏度 0.0021 rad/px 只能转 173°，到不了第二圈——
  // 这就是「只能转 150 度」的原因。
  // 放大 3.4 倍后，一次满屏拖动 = 约 590°，足够转身。
  // 两个模式用不同增益，原因不同：
  //
  // DRAG_GAIN：按住拖拽。鼠标最多走完窗口宽度（约 1440px），
  //   按基础灵敏度转不到一圈，所以要放大。3.0 倍刚好够转身。
  //
  // FREELOOK_GAIN：免按住模式。因为做了边缘归位，鼠标可以无限移动，
  //   不需要放大；放大反而会让转向飞起来（这是「灵敏度过高」的根因）。
  //   1.25 是略高于基础值，转起来跟手又不飘。
  const DRAG_GAIN = 3.0;
  const FREELOOK_GAIN = 1.25;

  /* ---------- 免按住转向（freelook） ----------
   *
   * 背景：artifact 页面在 iframe 里，父页没给 allow="pointer-lock"，
   * requestPointerLock 会被浏览器硬拒。所以只能不锁指针地转视角。
   *
   * 不锁指针的核心难点是：指针会滑出窗口。滑出去之后
   *   - pointermove 停止，视角不再响应
   *   - 指针滑回来时，clientX 和上次记录的 lastX 差很远，
   *     一进入就产生一个巨大的跳变（"根本没法调整"）
   *
   * 解决办法：把「暂停 + 重新基准」做对。
   *   1. 指针离开窗口（pointerleave / pointerout 到外部）→ 立即暂停，
   *      后续的移动不再产生 delta。
   *   2. 指针回到窗口（pointerenter）→ 只更新基准点，不产生 delta，
   *      并再吞掉紧接着的一次移动（浏览器在归位瞬间会补发一次事件）。
   *   3. 指针滑到边缘 → 不重置到中心（那样必定错位），而是把基准点
   *      夹在边缘内侧。这样继续往外推不会转，指针滑回来时也只按
   *      真正回到窗口内的位移继续转，不会突然甩头。
   *   4. 长时间没有移动（比如指针在窗口外晃）→ 也视为暂停。
   */
  let freeLook = false;
  const EDGE = 4;          // 边缘内缩，几乎到墙才算「出界」
  const EDGE_FADE = 80;    // 边缘 80px 内开始衰减，避免撞墙硬停
  let skipDelta = 0;       // 还要吞掉几次移动的差值
  let paused = true;       // 暂停时不产生任何转动

  function setFreeLook(on) {
    freeLook = !!on;
    paused = !freeLook;    // 开启时先暂停，等第一次真实的进入事件
    skipDelta = 0;
    document.body.classList.toggle('is-freelook', freeLook);
    if (freeLook) {
      // 进入时以当前指针位置重新建立基准，避免拿旧值算出差值
      lastX = 0; lastY = 0;
    }
  }

  function isFreeLook() { return freeLook; }

  // 暂停/恢复转向。
  // ESC 时调用 pause()：视角立刻冻结、鼠标恢复可见、可以点 HUD。
  // 再按 ESC 或点击画面调 resume()：以当前指针位置重建基准，继续转。
  function pause() {
    paused = true;
    skipDelta = 0;
    document.body.classList.add('is-pointer-free');
  }
  function resume() {
    paused = false;
    skipDelta = 1;
    document.body.classList.remove('is-pointer-free');
  }
  function isPaused() { return paused; }

  // 真正产生转动
  function applyLook(dx, dy, gain, atten = 1) {
    if (!enabled || paused) return;
    if (atten <= 0.001) return;
    dx *= atten;
    dy *= atten;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    // 单帧超过 400px 的位移一定不是人手，是归位/切窗口造成的，丢掉
    if (Math.abs(dx) > 400 || Math.abs(dy) > 400) return;
    look(dx * gain, dy * gain);
  }

  // 重新建立基准点（不产生转动）
  function rebase(x, y) {
    lastX = x;
    lastY = y;
    skipDelta = 1;
  }

  function onPointerLeave() {
    if (!freeLook) return;
    paused = true;
  }
  function onPointerEnter(e) {
    if (!freeLook) return;
    paused = false;
    rebase(e.clientX, e.clientY);
  }

  function onPointerMove(e) {
    // 1) 原生指针锁定：最理想，movementX/Y 是纯增量，指针不占位置
    if (document.pointerLockElement === canvas) {
      look(e.movementX, e.movementY);
      return;
    }

    // 2) 免按住模式：虚拟指针锁定
    if (freeLook) {
      const w = window.innerWidth;
      const h = window.innerHeight;

      // 指针已经在窗口外（移出浏览器、切到别的窗口）：
      // 冻结，并持续把基准点拉到"这一侧的内边缘"，
      // 这样指针回来时不会因为跨度太大而甩头。
      if (e.clientX <= 1 || e.clientY <= 1 || e.clientX >= w - 2 || e.clientY >= h - 2) {
        paused = true;
        lastX = Math.min(Math.max(e.clientX, EDGE), w - EDGE);
        lastY = Math.min(Math.max(e.clientY, EDGE), h - EDGE);
        return;
      }

      // 从冻结里恢复：第一帧只重建基准
      if (paused) {
        paused = false;
        lastX = e.clientX;
        lastY = e.clientY;
        return;
      }

      if (skipDelta > 0) {
        skipDelta--;
        lastX = e.clientX;
        lastY = e.clientY;
        return;
      }

      applyLook(e.clientX - lastX, e.clientY - lastY, FREELOOK_GAIN,
                edgeAttenuation(e.clientX, e.clientY));
      lastX = e.clientX;
      lastY = e.clientY;
      return;
    }

    // 3) 按住拖拽
    if (!dragging) return;
    applyLook(e.clientX - lastX, e.clientY - lastY, DRAG_GAIN);
    lastX = e.clientX;
    lastY = e.clientY;
  }

  /* 虚拟指针锁定。
   *
   * 浏览器没有"把光标限制在元素内"的 API（requestPointerLock 在 iframe 里
   * 被父页的 allow 属性挡住，用不了）。所以只能软实现：
   *
   * 每帧检查指针是否接近边缘。一旦进入边缘区，就用 CSS 的
   * cursor 位置做不到——但可以在指针真的碰到边缘之前，
   * 主动把"基准点"前移，让 continue 的位移逐渐衰减为 0，
   * 同时让指针在视觉上停在边缘内侧。
   *
   * 更实用的做法：把边缘区做成"减速带"——
   * 指针进入边缘 80px 内，转动增益线性衰减到 0。
   * 这样鼠标撞墙时视角自然停住，而不是继续硬转或突然中断；
   * 用户往回移，增益恢复，无缝续上。
   */
  function edgeAttenuation(x, y) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const d = Math.min(x, y, w - x, h - y);
    if (d > EDGE_FADE) return 1;
    if (d <= 0) return 0;
    return d / EDGE_FADE;
  }

  function onPointerUp(e) {
    dragging = false;
    canvas.classList.remove('is-dragging');
    // releasePointerCapture 在指针未捕获时会抛 InvalidStateError；
    // 合成点击、指针已经离开容器都会触发，必须包住，不然异常会
    // 冒进帧循环把后面的事件处理全打断。
    try {
      if (canvas.hasPointerCapture?.(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    } catch { /* 指针从未被捕获 */ }
  }

  // 请求指针锁定。
  //
  // 三道浏览器限制，全踩过：
  //  1. requestPointerLock 必须在「用户手势的同步调用栈」里调用。
  //     以前在 setTimeout / Promise.then 里重试过——永远不会成功，
  //     因为那一刻已经没有用户激活状态了。所以这里绝不异步重试。
  //  2. ESC 退出后有约 1 秒冷却，期间请求会被静默拒绝。处理方式是
  //     立刻尝试、失败就告诉用户「再点一次」，而不是偷偷排队等。
  //  3. 有的浏览器返回 Promise，有的返回 undefined，两种都要接住。
  let lastErrorAt = 0;

  function lock() {
    if (document.pointerLockElement === canvas) return;
    let result;
    try {
      result = canvas.requestPointerLock?.();
    } catch (err) {
      reportLockError(err);
      return;
    }
    if (result && typeof result.then === 'function') {
      result.catch(reportLockError);
    }
  }

  function reportLockError(err) {
    const now = performance.now();
    // 同一秒内只报一次，避免连点刷屏
    if (now - lastErrorAt < 1000) return;
    lastErrorAt = now;
    const name = err?.name || '';
    if (name === 'SecurityError' || /gesture/i.test(String(err?.message || ''))) {
      console.warn('[pointerlock] 需要用户手势，请再点一次画面');
    } else {
      console.warn('[pointerlock] 锁定失败：', err?.message || err);
    }
  }

  function unlock() {
    if (document.pointerLockElement === canvas) document.exitPointerLock?.();
  }


  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);

  let moveOverride = null;
  // 触屏方向键的状态累加器：setMoveOverride 只反映「某方向刚被按下/松开」，
  // 多方向同时按住要能叠加（斜走），松开一个不影响其余。
  const touchMove = { x: 0, z: 0 };
  return {
    position,
    camera,
    lock,
    unlock,
    setEnabled(value) { enabled = value; if (!enabled) keys.clear(); },
    setFreeLook,
    isFreeLook,
    pause,
    resume,
    isPaused,
    setMoveOverride(dir, active) {
      const delta = active ? 1 : -1;
      if (dir === 'forward') touchMove.z += delta;
      else if (dir === 'back') touchMove.z -= delta;
      else if (dir === 'right') touchMove.x += delta;
      else if (dir === 'left') touchMove.x -= delta;
      touchMove.x = Math.max(-1, Math.min(1, touchMove.x));
      touchMove.z = Math.max(-1, Math.min(1, touchMove.z));
      moveOverride = { x: touchMove.x, z: touchMove.z };
    },
    // 统一以相机欧拉角为准：reset 传进来的 y 直接就是 euler.y，
    // 场景契约里的「0 = 看向 +Z」在创建控制器时已经换算过一次（见构造函数）。
    reset(p, y) {
      position.set(...p);
      euler.set(0, Number.isFinite(y) ? y : euler.y, 0, 'YXZ');
      camera.position.copy(position);
      camera.quaternion.setFromEuler(euler);
      velocity.set(0, 0, 0);
    },
    update(dt) {
      if (!enabled) return;
      const forward = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0) + (moveOverride?.z || 0);
      const strafe = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0) + (moveOverride?.x || 0);
      const speed = keys.has('ShiftLeft') || keys.has('ShiftRight') ? CAMERA.runSpeed : CAMERA.walkSpeed;
      const length = Math.hypot(forward, strafe) || 1;
      const sin = Math.sin(euler.y), cos = Math.cos(euler.y);
      const targetX = (-sin * forward + cos * strafe) / length * speed;
      const targetZ = (-cos * forward - sin * strafe) / length * speed;
      const blend = 1 - Math.exp(-dt * 13);
      velocity.x = THREE.MathUtils.lerp(velocity.x, targetX, blend);
      velocity.z = THREE.MathUtils.lerp(velocity.z, targetZ, blend);
      moveAxis('x', velocity.x * dt);
      moveAxis('z', velocity.z * dt);
      position.y = spawn[1];
      camera.position.copy(position);
    },
    dispose() {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
    },
  };
}
