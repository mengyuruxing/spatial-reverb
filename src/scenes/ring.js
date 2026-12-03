import * as THREE from 'three';
import {
  grainLayer, speckle, makeBumpTexture, canvasTexture,
  createColliders, boxWithUV,
} from './shared.js';
import { pbrMaterial, emissiveSurface, MAT } from './materials.js';

/* ============================================================
   星环厅 · 环绕的舞台
   ============================================================

   直径 14m 的圆形阶梯剧场。这是项目的第六个空间，也是唯一
   「为环绕而生」的空间：

   其他五个场景验证「走动时混响怎么变」——人是变量，房间是常量。
   星环厅反过来：房间是常量，音源绕着中央舞台飞行——**声源是变量**。
   站在台阶上不动，一颗发光小球带着音乐绕你转圈，
   它飞向墙面时声音变远变湿，掠过头顶时高音压下来，走到背后
   被身体挡住——HRTF 的锥形区效应（cone of confusion）第一次
   在这个项目里成为玩法本身。

   声学：等效矩形盒 13.6 × 6.2 × 11.6（圆厅的标准近似），
   RT ≈ 2.0s——够长，环绕的尾巴才拖得出来；观众席织物把
   高频压住（hfRatio 0.78-0.81），不会混成一锅。

   视觉：暗厅。一圈地面引导灯 + 中央悬空舞台的边缘灯带 +
   环绕音源的发光小球。球就是主角。
   ============================================================ */

const R = 7.0;       // 半径（米）
const H = 6.0;       // 净高

const RG = {
  wall: 0x6a6674,       // 墙面中暖灰（暗厅也要有反差，贴图 albedo 是乘数）
  floor: 0x4a4854,      // 深色石地面
  step: 0x6a667c,       // 台阶
  stage: 0x1a1a22,      // 舞台黑
  brass: 0xb8a06a,      // 黄铜饰件
  seat: 0x7a4a5c,       // 座椅酒红
  glow: 0xe8c890,       // 灯带暖金
  cyan: 0x7fd8e8,       // 引导灯冷青
  orb: 0xffe8b8,        // 环绕小球暖白
};

/* ---------------- 贴图 ---------------- */

function makeRingFloorTexture(size = 512) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#4a4754';
  ctx.fillRect(0, 0, size, size);
  // 大块石材 + 细缝
  const n = 4;
  const cell = size / n;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const v = 36 + ((r * 7 + c * 13) % 6) * 3;
      ctx.fillStyle = `rgb(${v},${v - 1},${v + 4})`;
      ctx.fillRect(c * cell + 2, r * cell + 2, cell - 4, cell - 4);
    }
  }
  grainLayer(ctx, size, 0.022, 1.0);
  speckle(ctx, size, 700, 'rgba(0,0,0,0.16)', 3311);
  return canvasTexture(cv);
}

/* ---------------- 场景构建 ---------------- */

export function buildRing() {
  const group = new THREE.Group();
  group.name = 'ring';
  const collider = createColliders();
  const addBox = (minX, maxX, minZ, maxZ) => collider.add(minX, maxX, minZ, maxZ);

  const floorTex = makeRingFloorTexture(512);
  floorTex.repeat.set(5, 5);
  floorTex.needsUpdate = true;
  const mFloor = pbrMaterial(MAT.CONCRETE, {
    color: 0xffffff, map: floorTex, roughness: 0.55, envMapIntensity: 0.30,
  });
  const mWall = pbrMaterial(MAT.PLASTER, { color: RG.wall, roughness: 0.85, envMapIntensity: 0.18 });
  const mStep = pbrMaterial(MAT.PLASTER, { color: RG.step, roughness: 0.80, envMapIntensity: 0.22 });
  const mStage = pbrMaterial(MAT.WOOD_DARK, { color: RG.stage, roughness: 0.60 });
  const mBrass = pbrMaterial(MAT.GOLD, { color: RG.brass, roughness: 0.35 });
  const mSeat = pbrMaterial(MAT.CLOTH, { color: RG.seat, roughness: 0.92, envMapIntensity: 0.12 });

  /* ---------- 圆形外壳 ---------- */
  // 墙：CylinderGeometry 内面。openEnded 只留侧面
  const wall = new THREE.Mesh(
    new THREE.CylinderGeometry(R, R, H, 48, 1, true),
    mWall,
  );
  wall.position.y = H / 2;
  wall.material.side = THREE.BackSide;
  group.add(wall);

  const floor = new THREE.Mesh(new THREE.CircleGeometry(R, 48), mFloor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  group.add(floor);

  const ceil = new THREE.Mesh(new THREE.CircleGeometry(R, 48), mWall);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = H;
  group.add(ceil);

  /* ---------- 台阶（三圈弧形座席） ---------- */
  // 每圈：一段圆环台（CylinderGeometry 近似弧段，整圈更便宜且视觉相同）
  const stepR = [5.9, 6.35, 6.8];   // 三圈半径
  const stepH = [0.45, 0.9, 1.35];
  for (let i = 0; i < 3; i++) {
    const ring = new THREE.Mesh(
      new THREE.CylinderGeometry(stepR[i], stepR[i], stepH[i], 48),
      mStep,
    );
    ring.position.y = stepH[i] / 2;
    group.add(ring);
    // 座椅垫（视觉提示「这是观众席」，一圈矮圆盘）
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2 + i * 0.2;
      if (Math.abs(a - Math.PI) < 0.35) continue;   // 正后方留过道口
      const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.22, 0.10, 10), mSeat);
      seat.position.set(Math.cos(a) * (stepR[i] - 0.28), stepH[i] + 0.05, Math.sin(a) * (stepR[i] - 0.28));
      group.add(seat);
    }
    // 碰撞：每圈一个环形碰撞近似（方框近似环，过道口不堵——碰撞是给走动的玩家，
    // 环形台直接整圈挡住更简单可靠）
    addBox(-stepR[i], stepR[i], -stepR[i], stepR[i]);
  }

  /* ---------- 中央舞台（悬空圆盘） ---------- */
  const stageR = 2.2;
  const stage = new THREE.Mesh(new THREE.CylinderGeometry(stageR, stageR + 0.15, 0.35, 40), mStage);
  stage.position.y = 1.15;
  group.add(stage);
  // 支柱四根（细，藏在舞台下方）
  for (const [dx, dz] of [[0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 1.0, 8), mBrass);
    leg.position.set(dx, 0.5, dz);
    group.add(leg);
  }
  // 舞台边缘灯带：48 段小发光条围一圈
  const ledGeo = new THREE.BoxGeometry(0.28, 0.03, 0.03);
  for (let k = 0; k < 48; k++) {
    const a = (k / 48) * Math.PI * 2;
    const led = new THREE.Mesh(ledGeo, new THREE.MeshBasicMaterial({
      color: RG.glow, toneMapped: false,
    }));
    led.position.set(Math.cos(a) * (stageR + 0.06), 1.02, Math.sin(a) * (stageR + 0.06));
    led.rotation.y = -a;
    led.userData.noOutline = true;
    group.add(led);
  }

  /* ---------- 地面引导灯：一圈冷青光点 ---------- */
  const guideGeo = new THREE.CylinderGeometry(0.045, 0.06, 0.02, 8);
  const guides = [];
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const g = new THREE.Mesh(guideGeo, new THREE.MeshBasicMaterial({
      color: RG.cyan, toneMapped: false,
    }));
    g.position.set(Math.cos(a) * 3.6, 0.011, Math.sin(a) * 3.6);
    g.userData.noOutline = true;
    guides.push(g);
    group.add(g);
  }

  /* ---------- 环绕发光小球（双源对转的两颗） ---------- */
  const orbGeo = new THREE.SphereGeometry(0.11, 16, 12);
  const orbA = new THREE.Mesh(orbGeo, new THREE.MeshBasicMaterial({
    color: RG.orb, toneMapped: false,
  }));
  orbA.userData.noOutline = true;
  group.add(orbA);
  const orbB = new THREE.Mesh(orbGeo, new THREE.MeshBasicMaterial({
    color: RG.cyan, toneMapped: false,
  }));
  orbB.userData.noOutline = true;
  orbB.visible = false;   // 双源开关默认关
  group.add(orbB);

  /* ---------- 碰撞体：外墙一圈 ---------- */
  addBox(-R - 0.5, R + 0.5, -R - 0.5, -R + 0.4);   // 简化：四面外墙（圆墙用方框围住）
  addBox(-R - 0.5, R + 0.5, R - 0.4, R + 0.5);
  addBox(-R - 0.5, -R + 0.4, -R - 0.5, R + 0.5);
  addBox(R - 0.4, R + 0.5, -R - 0.5, R + 0.5);
  // 舞台底部：玩家不能穿到舞台正下方块里
  addBox(-stageR, stageR, -stageR, stageR);

  /* ---------- 分区 ----------
     recv 与 zone_rir_v4.py 对上（local = recv - (W/2, ·, D/2)，
     等效盒 13.6 × 6.2 × 11.6，原点在盒角）：
       center  recv (6.2, 3.2, 6.2)  → local (6.8, ·, 5.8)  → 场心 (0, ·, 0)
       tiers   recv (6.2, 2.6, 9.4)  → local (6.8, ·, 3.6)  → 场内 (0, ·, -3.0)
       gallery recv (1.4, 3.4, 6.2)  → local (-5.2, ·, 5.8) → 场内 (-6.2, ·, 0)
     场景坐标以圆心为原点：scene = local - (W/2, ·, D/2) 反向映射 */
  const zones = [
    { id: 'center', label: '舞台中心', position: [0, 0, 0], radius: 2.4, influence: 1.0 },
    { id: 'tiers', label: '台阶座席', position: [0, 0, -3.0], radius: 3.2, influence: 1.0 },
    { id: 'gallery', label: '外廊', position: [-6.2, 0, 0], radius: 3.0, influence: 1.0 },
  ];

  // 出生点：台阶区（半径 4.6，后方），面向舞台
  const spawn = [0, 1.62, 4.6];
  const yaw = 0;   // 面向 -Z，即舞台方向

  /* ---------- 动效 ---------- */
  let orbPhase = 0;
  function update(time) {
    // 引导灯波浪流转
    for (let i = 0; i < guides.length; i++) {
      const w = 0.55 + 0.45 * Math.sin(time * 1.3 - i * 0.52);
      guides[i].material.color.setHex(RG.cyan).multiplyScalar(w);
    }
  }

  /* ---------- 灯光 ---------- */
  const lighting = {
    env: 'studio-night',     // 复用最暗的室内环境预设
    envIntensity: 0.35,
    exposure: 1.10,
    background: 0x0a0a0e,
    bloom: true,
    vignette: 0.38,
    saturation: 1.08,
    contrast: 1.08,
    ambient: { sky: 0x5e5c6a, ground: 0x38363f, intensity: 1.05 },
    // 主光：舞台上方一盏顶灯，直照圆盘
    key: {
      color: 0xffe0b0, intensity: 1.9,
      position: [0, H - 0.4, 0], target: [0, 0, 0],
      shadow: { left: -10, right: 10, top: 10, bottom: -10, near: 0.5, far: 20 },
    },
    // 冷青补光：从入口方向斜上来，勾出台阶轮廓
    rim: {
      color: 0x7fd8e8, intensity: 0.55,
      position: [0, 3.2, R], target: [0, 1.0, 0],
    },
    bounce: {
      color: 0x4a4452, intensity: 0.14,
      position: [0, -0.9, 0], target: [0, 1.5, 0],
    },
    windowLights: [
      // 舞台正上点光（暖），照亮中心区
      { color: 0xffe0b0, intensity: 6.0, position: [0, 4.2, 0], distance: 40, decay: 1.2 },
      // 墙面 wash（青），一圈不均匀
      { color: 0x7fd8e8, intensity: 4.0, position: [-R + 0.4, 2.6, 0], distance: 30, decay: 1.4 },
      { color: 0xffe0b0, intensity: 3.0, position: [R - 0.4, 2.2, 1.5], distance: 30, decay: 1.4 },
    ],
  };

  return {
    group,
    colliders: collider.list,
    zones,
    spawn,
    yaw,
    shafts: [],
    update,
    lighting,
    // 环绕系统专用出口：orbit 状态机直接操作这两颗球
    orbit: { orbA, orbB },
  };
}
