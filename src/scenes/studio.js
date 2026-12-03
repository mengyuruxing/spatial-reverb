import * as THREE from 'three';
import {
  grainLayer, speckle, makeBumpTexture, canvasTexture,
  glowMat, createColliders, boxWithUV,
} from './shared.js';
import { pbrMaterial, emissiveSurface, MAT } from './materials.js';

/* ============================================================
   录音棚 · 房中房的安静
   ============================================================

   尺寸：5.2 × 3.0 × 4.4 m（宽 × 高 × 深）

   为什么这个场景是整套体验的收尾
   -------------------------------
   四个场景覆盖的混响区间：
       教堂    3.1 - 6.3 s   ← 自然混响的长端
       隧道    2.8 s          ← 平行硬面的驻波感
       浴室    0.32 s         ← 硬壳小房间，高频亮（hf 1.06）
       卧室    0.22 - 0.24 s  ← 织物把高频吃掉（hf 0.66-0.74）
       录音棚  0.14 - 0.19 s  ← 人工设计的「不存在」

   前四个是「找到一间房」：混响是房间材质的副产品。
   录音棚是「设计一间不存在的房」：楔形吸音棉、悬浮地板、
   双层玻璃——每一面墙都在跟声音作对。RT 0.14 秒已经低于
   多数家用卧室，接近专业 voice-over booth；站在话筒前说话，
   声音像被房间吞掉，连一点尾巴都不还给你。

   与浴室的对照（同为短混响的两极）：
       浴室  hf 1.06  高频比中频活得久 → 亮、脆、瓷砖味
       录音棚 hf 0.64-0.72  高频先死 → 闷、干、死寂
   同样 0.2 秒级别的余响，一个是「叮」，一个是「嗒」。

   视觉：全项目最暗的场景。控制室一侧冷屏微光，录音间只有
   一盏暖调音灯 + 设备指示灯。黑暗本身是声学叙事的一部分：
   吸音材料不反光，专业空间不靠照明靠屏幕。
   ============================================================ */

const W = 5.2;      // 宽（x）
const H = 3.0;      // 高（y）
const D = 4.4;      // 深（z）

// 控制室在 z0 侧外（观察窗对面），宽约为录音间的 60%
const CTRL_W = 3.4;
const CTRL_D = 2.6;

const ST = {
  foam: 0x3d3a45,        // 深灰紫吸音棉
  foamAlt: 0x46424e,     // 相邻楔条明度微差
  woodFloor: 0x8a6e52,   // 悬浮木地板
  glass: 0x9ab4c0,       // 双层玻璃
  black: 0x1c1c22,       // 设备黑
  rack: 0x2a2a30,        // 机架
  desk: 0x3a3640,        // 调音台桌面
  screen: 0x86e0c8,      // 屏幕荧光绿
  warm: 0xffd9a8,        // 暖调音灯
  red: 0xe85c4a,         // REC 红灯
  ledGreen: 0x7fe6c4,
  ledAmber: 0xe8b04a,
  wallDark: 0x24242c,    // 控制室墙
};

/* ---------------- 贴图 ---------------- */

// 吸音棉：竖向楔条。这是录音棚的身份证，一定要读得出「楔形」——
// 用明暗渐变模拟楔尖的受光面，比几何做真楔便宜得多。
// bump 只给结构：每条楔一道 V 槽，不给噪点（棉面本身是哑的）。
function makeFoamTexture(size = 512, cell = 64) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#26242c';
  ctx.fillRect(0, 0, size, size);
  const n = Math.round(size / cell);
  for (let i = 0; i < n; i++) {
    const x0 = i * cell;
    // 每根楔：左面受光、右面背光、中间一条暗谷
    const g1 = ctx.createLinearGradient(x0, 0, x0 + cell / 2, 0);
    g1.addColorStop(0, '#1e1c22');
    g1.addColorStop(1, '#4a4652');
    ctx.fillStyle = g1;
    ctx.fillRect(x0, 0, cell / 2, size);
    const g2 = ctx.createLinearGradient(x0 + cell / 2, 0, x0 + cell, 0);
    g2.addColorStop(0, '#4a4652');
    g2.addColorStop(1, '#141318');
    ctx.fillStyle = g2;
    ctx.fillRect(x0 + cell / 2, 0, cell / 2, size);
    // 楔顶尖线
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(x0 + cell / 2 - 1.5, 0, 3, size);
    // 少量棉絮压痕
    if (i % 3 === 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.03)';
      ctx.beginPath();
      ctx.ellipse(x0 + cell * 0.4, size * 0.3, cell * 0.2, cell * 0.5, 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  grainLayer(ctx, size, 0.018, 1.0);
  return canvasTexture(cv);
}

// 悬浮木地板：宽板条，哑光
function makeStudioFloorTexture(size = 512) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#6e5a44';
  ctx.fillRect(0, 0, size, size);
  const plank = size / 4;
  for (let row = 0; row < 4; row++) {
    // 板条间明度差
    const v = 96 + ((row * 13 + 5) % 7) * 6;
    ctx.fillStyle = `rgb(${v + 14},${v - 2},${v - 18})`;
    ctx.fillRect(0, row * plank, size, plank - 2);
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(0, row * plank + plank - 2, size, 2);
    // 木纹：水平方向的长弧线
    for (let k = 0; k < 5; k++) {
      ctx.strokeStyle = `rgba(40,28,16,${0.10 + (k % 3) * 0.05})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const yy = row * plank + (k + 0.5) * plank / 5;
      ctx.moveTo(0, yy);
      ctx.bezierCurveTo(size * 0.3, yy + 4, size * 0.7, yy - 4, size, yy);
      ctx.stroke();
    }
  }
  grainLayer(ctx, size, 0.024, 1.0);
  speckle(ctx, size, 500, 'rgba(30,20,12,0.10)', 7712);
  return canvasTexture(cv);
}

// 控制室墙面：深色吸音软包，方块分割
function makeCtlWallTexture(size = 256) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#1a1a20';
  ctx.fillRect(0, 0, size, size);
  const cell = size / 4;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      const v = 30 + ((r * 7 + c * 11) % 5) * 4;
      ctx.fillStyle = `rgb(${v},${v},${v + 6})`;
      ctx.fillRect(c * cell + 3, r * cell + 3, cell - 6, cell - 6);
    }
  }
  grainLayer(ctx, size, 0.015, 1.0);
  return canvasTexture(cv);
}

/* ---------------- 场景构建 ---------------- */

export function buildStudio() {
  const group = new THREE.Group();
  group.name = 'studio';
  const collider = createColliders();
  const addBox = (minX, maxX, minZ, maxZ) => collider.add(minX, maxX, minZ, maxZ);

  /* ---------- 贴图与材质 ---------- */
  const foamTex = makeFoamTexture(512, 64);
  const floorTex = makeStudioFloorTexture(512);
  floorTex.repeat.set(W / 2.6, D / 2.6);
  floorTex.needsUpdate = true;
  const ctlTex = makeCtlWallTexture(256);
  ctlTex.repeat.set(2, 2);
  ctlTex.needsUpdate = true;

  const foamBump = makeBumpTexture(foamTex.image, 3.2);  // 楔形要立得起来
  foamBump.repeat.set(1, 1);

  // 吸音棉：完全哑光，极低 envMap——它存在的意义就是不吃光不反光
  const mFoam = pbrMaterial(MAT.CLOTH, {
    color: 0xffffff, map: foamTex, bumpMap: foamBump,
    bumpScale: 0.55, roughness: 0.98, envMapIntensity: 0.06,
  });
  const mFloor = pbrMaterial(MAT.WOOD_DOOR, {
    color: 0xffffff, map: floorTex, roughness: 0.52, envMapIntensity: 0.40,
    clearcoat: 0.12, clearcoatRoughness: 0.6,
  });
  const mCtlWall = pbrMaterial(MAT.CLOTH, {
    color: 0xffffff, map: ctlTex, roughness: 0.95, envMapIntensity: 0.10,
  });
  const mBlack = pbrMaterial(MAT.IRON, { color: ST.black, roughness: 0.60 });
  const mRack = pbrMaterial(MAT.IRON, { color: ST.rack, roughness: 0.42 });
  const mDesk = pbrMaterial(MAT.PLASTER, { color: ST.desk, roughness: 0.70 });
  const mWoodTrim = pbrMaterial(MAT.WOOD_DARK, { roughness: 0.55 });

  // 双层玻璃：不透明度 0.18 的淡青，看到控制室的冷光即可
  const mGlass = pbrMaterial(MAT.GLASS_WIN, {
    color: ST.glass, transparent: true, opacity: 0.16,
    roughness: 0.05, envMapIntensity: 1.6, transmission: 0,
  });

  /* ---------- 录音间外壳 ---------- */
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mFloor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  group.add(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mFoam);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = H;
  group.add(ceil);

  // 四面墙 + 控制室方向（z0）是玻璃
  const wallX0 = new THREE.Mesh(new THREE.PlaneGeometry(D, H), mFoam);   // 吸音棉主墙
  wallX0.rotation.y = Math.PI / 2;
  wallX0.position.set(-W / 2, H / 2, 0);
  group.add(wallX0);

  // 鼓位那面（x1）：下半木饰面、上半吸音棉——架子鼓贴墙，留一点活声
  const mWoodWall = pbrMaterial(MAT.WOOD_DOOR, { color: 0x6a5642, roughness: 0.48, envMapIntensity: 0.35 });
  const wallX1Low = new THREE.Mesh(new THREE.PlaneGeometry(D, H * 0.45), mWoodWall);
  wallX1Low.rotation.y = -Math.PI / 2;
  wallX1Low.position.set(W / 2, H * 0.225, 0);
  group.add(wallX1Low);
  const wallX1Up = new THREE.Mesh(new THREE.PlaneGeometry(D, H * 0.55), mFoam);
  wallX1Up.rotation.y = -Math.PI / 2;
  wallX1Up.position.set(W / 2, H * 0.775, 0);
  group.add(wallX1Up);

  const wallZ1 = new THREE.Mesh(new THREE.PlaneGeometry(W, H), mFoam);
  wallZ1.rotation.y = Math.PI;
  wallZ1.position.set(0, H / 2, D / 2);
  group.add(wallZ1);

  // 观察窗墙（z0）：中间一大块双层玻璃，四周木框
  const WIN_W = 2.6, WIN_H = 1.1, WIN_Y = 1.35;
  const mFrame = mWoodTrim;
  const wallZ0 = new THREE.Mesh(new THREE.PlaneGeometry(W, H), mCtlWall);
  wallZ0.position.set(0, H / 2, -D / 2);
  group.add(wallZ0);

  // 玻璃：离墙 4cm 内嵌（z-fight 线内），木框压边
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(WIN_W, WIN_H), mGlass);
  glass.position.set(-0.4, WIN_Y, -D / 2 + 0.035);
  group.add(glass);
  // 玻璃后隐约的调音台剪影：两块发光屏幕
  const mScreen = new THREE.MeshBasicMaterial({ color: ST.screen, toneMapped: false });
  const sc1 = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.34), mScreen);
  sc1.position.set(-0.9, 1.05, -D / 2 + 0.06);
  sc1.rotation.y = 0.16;
  sc1.userData.noOutline = true;
  group.add(sc1);
  const sc2 = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.26), mScreen);
  sc2.position.set(0.3, 1.12, -D / 2 + 0.06);
  sc2.rotation.y = -0.12;
  sc2.userData.noOutline = true;
  group.add(sc2);

  // 窗框：四条木边
  const fr1 = new THREE.Mesh(boxWithUV(WIN_W + 0.16, 0.08, 0.06, 2), mFrame);
  fr1.position.set(-0.4, WIN_Y + WIN_H / 2 + 0.04, -D / 2 + 0.045);
  group.add(fr1);
  const fr2 = fr1.clone();
  fr2.position.y = WIN_Y - WIN_H / 2 - 0.04;
  group.add(fr2);
  const frL = new THREE.Mesh(boxWithUV(0.08, WIN_H + 0.08, 0.06, 2), mFrame);
  frL.position.set(-0.4 - WIN_W / 2 - 0.04, WIN_Y, -D / 2 + 0.045);
  group.add(frL);
  const frR = frL.clone();
  frR.position.x = -0.4 + WIN_W / 2 + 0.04;
  group.add(frR);

  /* ---------- 吸音楔形墙的「立体感」 ----------
     贴图渐变之外，用真实几何在主墙加 8 根浅楔条（半突出 4cm），
     掠射角度下立体感完全不同——但只做主墙，避免 draw call 翻倍。 */
  const wedgeGeo = new THREE.BoxGeometry(0.24, H, 0.04);
  for (let i = 0; i < 8; i++) {
    const w = new THREE.Mesh(wedgeGeo, mFoam);
    w.position.set(-W / 2 + 0.02, H / 2, -D / 2 + 0.3 + i * (D - 0.6) / 7);
    w.rotation.y = 0;
    group.add(w);
  }

  /* ---------- 家具与设备 ---------- */

  // 话筒架（话筒位 z=2.2 对应 local z = 2.2 - D/2 = 0）
  const micStand = new THREE.Group();
  const mChrome = pbrMaterial(MAT.METAL_PIPE, { color: 0xb8c0c4, roughness: 0.25 });
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.016, 1.55, 8), mChrome);
  pole.position.y = 0.78;
  micStand.add(pole);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.03, 16), mBlack);
  base.position.y = 0.015;
  micStand.add(base);
  const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.012, 0.42, 8), mChrome);
  arm.position.set(0.16, 1.52, 0);
  arm.rotation.z = Math.PI / 2 - 0.5;
  micStand.add(arm);
  const micBody = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.024, 0.13, 12), mRack);
  micBody.position.set(0.33, 1.50, 0);
  micBody.rotation.z = 0.5;
  micStand.add(micBody);
  const micGrill = new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 10), mRack);
  micGrill.position.set(0.365, 1.555, 0);
  micStand.add(micGrill);
  micStand.position.set(-0.65, 0, 0.05);
  micStand.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  group.add(micStand);

  // 防喷罩：一圈半透黑
  const pop = new THREE.Mesh(
    new THREE.CircleGeometry(0.085, 16),
    new THREE.MeshBasicMaterial({ color: 0x101014, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
  );
  pop.position.set(-0.50, 1.52, 0.04);
  pop.userData.noOutline = true;
  group.add(pop);

  // 架子鼓（简形：底鼓 + 两只通鼓 + 镲）：鼓位在 (3.8, ·, 3.4) → local (1.2, ·, 1.2)
  const drumGroup = new THREE.Group();
  const mDrumShell = pbrMaterial(MAT.WOOD_PEW, { color: 0x8a2c2c, roughness: 0.30, envMapIntensity: 0.8 });
  const mDrumHead = pbrMaterial(MAT.PLASTER, { color: 0xe8e4dc, roughness: 0.75 });
  const mCymbal = pbrMaterial(MAT.GOLD, { color: 0xb8a050, roughness: 0.35 });

  const kick = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.30, 0.42, 20), mDrumShell);
  kick.rotation.x = Math.PI / 2;
  kick.position.set(0, 0.31, 0);
  drumGroup.add(kick);
  const kickFront = new THREE.Mesh(new THREE.CircleGeometry(0.30, 20), mDrumHead);
  kickFront.position.set(0, 0.31, 0.215);
  drumGroup.add(kickFront);

  const tomGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.22, 16);
  const t1 = new THREE.Mesh(tomGeo, mDrumShell);
  t1.position.set(-0.20, 0.62, -0.08);
  t1.rotation.x = 0.35;
  drumGroup.add(t1);
  const t2 = new THREE.Mesh(tomGeo, mDrumShell);
  t2.position.set(0.20, 0.62, -0.08);
  t2.rotation.x = 0.35;
  drumGroup.add(t2);

  // 镲片：两片金盘
  const cyGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.008, 18);
  const c1 = new THREE.Mesh(cyGeo, mCymbal);
  c1.position.set(-0.45, 0.95, -0.12);
  drumGroup.add(c1);
  const c2 = new THREE.Mesh(cyGeo, mCymbal);
  c2.position.set(0.48, 0.98, 0.05);
  drumGroup.add(c2);
  const cStand = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.011, 1.0, 6), mChrome);
  cStand.position.set(-0.45, 0.45, -0.12);
  drumGroup.add(cStand);

  drumGroup.position.set(1.25, 0, 1.15);
  drumGroup.rotation.y = -2.4;   // 面向房间内侧
  drumGroup.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  group.add(drumGroup);

  // 耳机线缆盘（地上，黑色线圈）：话筒架与鼓位之间
  const cable = new THREE.Mesh(
    new THREE.TorusGeometry(0.16, 0.012, 8, 24),
    mBlack,
  );
  cable.rotation.x = -Math.PI / 2;
  cable.position.set(0.4, 0.014, 0.55);
  cable.userData.noOutline = true;
  group.add(cable);

  // 墙角吉他（斜靠）
  const guitar = new THREE.Group();
  const gBody = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.44, 0.05), pbrMaterial(MAT.WOOD_PEW, { color: 0xb0722c, roughness: 0.28 }));
  gBody.position.y = 0.22;
  guitar.add(gBody);
  const gNeck = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.62, 0.03), mWoodTrim);
  gNeck.position.y = 0.72;
  guitar.add(gNeck);
  guitar.position.set(W / 2 - 0.16, 0, -D / 2 + 0.55);
  guitar.rotation.set(0, -0.5, 0.14);
  guitar.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  group.add(guitar);

  /* ---------- 控制室（隔玻璃可见） ---------- */
  const ctl = new THREE.Group();
  const ctlFloor = new THREE.Mesh(new THREE.PlaneGeometry(CTRL_W, CTRL_D), mFloor);
  ctlFloor.rotation.x = -Math.PI / 2;
  ctlFloor.position.set(-0.4, -0.02, -D / 2 - CTRL_D / 2);
  ctl.add(ctlFloor);
  // 控制室外壳三面墙（玻璃面朝录音间，用暗墙围出体积）
  const ctlWallMat = pbrMaterial(MAT.CLOTH, { color: ST.wallDark, roughness: 0.95, envMapIntensity: 0.08 });
  const cw1 = new THREE.Mesh(new THREE.PlaneGeometry(CTRL_D, H), ctlWallMat);
  cw1.rotation.y = Math.PI / 2;
  cw1.position.set(-0.4 - CTRL_W / 2, H / 2, -D / 2 - CTRL_D / 2);
  ctl.add(cw1);
  const cw2 = cw1.clone();
  cw2.position.x = -0.4 + CTRL_W / 2;
  ctl.add(cw2);
  const cwBack = new THREE.Mesh(new THREE.PlaneGeometry(CTRL_W, H), ctlWallMat);
  cwBack.rotation.y = Math.PI;
  cwBack.position.set(-0.4, H / 2, -D / 2 - CTRL_D);
  ctl.add(cwBack);
  const ctlCeil = new THREE.Mesh(new THREE.PlaneGeometry(CTRL_W, CTRL_D), ctlWallMat);
  ctlCeil.rotation.x = Math.PI / 2;
  ctlCeil.position.set(-0.4, H, -D / 2 - CTRL_D / 2);
  ctl.add(ctlCeil);

  // 调音台：桌身 + 斜面台 + 发光推子排
  const consoleDesk = new THREE.Mesh(boxWithUV(2.2, 0.72, 0.85, 2), mDesk);
  consoleDesk.position.set(-0.4, 0.36, -D / 2 - 0.75);
  consoleDesk.castShadow = true;
  ctl.add(consoleDesk);
  const slant = new THREE.Mesh(boxWithUV(2.2, 0.06, 0.5, 2), mDesk);
  slant.position.set(-0.4, 0.78, -D / 2 - 0.62);
  slant.rotation.x = -0.35;
  ctl.add(slant);
  // 推子排：一排小 LED
  const ledGeo = new THREE.BoxGeometry(0.032, 0.012, 0.012);
  const ledColors = [ST.ledGreen, ST.ledAmber, ST.red];
  for (let i = 0; i < 22; i++) {
    const led = new THREE.Mesh(
      ledGeo,
      new THREE.MeshBasicMaterial({
        color: ledColors[i % 3], toneMapped: false,
      }),
    );
    led.position.set(-1.42 + i * 0.093, 0.80 + Math.sin(i * 2.1) * 0.012, -D / 2 - 0.55 + (i % 4) * 0.03);
    led.userData.noOutline = true;
    ctl.add(led);
  }
  // 监听音箱一对（近场架在桌上）
  const monGeo = new THREE.BoxGeometry(0.24, 0.36, 0.20);
  for (const x of [-1.35, 0.55]) {
    const mon = new THREE.Mesh(monGeo, mBlack);
    mon.position.set(-0.4 + x * 0.5 + x, 0.95, -D / 2 - 0.45);
    mon.castShadow = true;
    ctl.add(mon);
    const cone = new THREE.Mesh(
      new THREE.CircleGeometry(0.075, 14),
      new THREE.MeshBasicMaterial({ color: 0x0c0c10 }),
    );
    cone.position.set(mon.position.x, mon.position.y - 0.03, -D / 2 - 0.348);
    cone.userData.noOutline = true;
    ctl.add(cone);
  }
  group.add(ctl);

  /* ---------- 灯具 ---------- */

  // 录音间：一盏暖调音灯（壁装，吸音棉墙上）
  const lampShade = new THREE.Mesh(
    new THREE.ConeGeometry(0.09, 0.14, 12, 1, true),
    pbrMaterial(MAT.IRON, { color: 0x2c2c34, roughness: 0.4, side: THREE.DoubleSide }),
  );
  lampShade.position.set(-W / 2 + 0.18, 2.25, -0.9);
  lampShade.rotation.z = Math.PI / 2;
  group.add(lampShade);
  const mLampGlow = emissiveSurface(ST.warm);
  const lampBulb = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), mLampGlow);
  lampBulb.position.set(-W / 2 + 0.20, 2.22, -0.9);
  group.add(lampBulb);

  // REC 指示灯：观察窗上沿（录音间侧），呼吸红光
  const mRec = new THREE.MeshBasicMaterial({ color: ST.red, toneMapped: false });
  const recLight = new THREE.Mesh(new THREE.SphereGeometry(0.028, 10, 8), mRec);
  recLight.position.set(0.9, WIN_Y + WIN_H / 2 + 0.10, -D / 2 + 0.06);
  recLight.userData.noOutline = true;
  group.add(recLight);
  const recPlate = new THREE.Mesh(
    new THREE.BoxGeometry(0.16, 0.07, 0.012),
    mBlack,
  );
  recPlate.position.set(0.9, WIN_Y + WIN_H / 2 + 0.10, -D / 2 + 0.048);
  group.add(recPlate);

  /* ---------- 碰撞体 ----------
     录音间四面围死（密闭房中房，没有对外的门洞）；
     家具级碰撞：话筒架、鼓组、调音台桌。 */
  addBox(-W / 2 - 0.5, -W / 2, -D / 2 - 0.5, D / 2 + 0.5);           // 吸音棉主墙
  addBox(W / 2, W / 2 + 0.5, -D / 2 - 0.5, D / 2 + 0.5);             // 鼓位木墙
  addBox(-W / 2 - 0.5, W / 2 + 0.5, D / 2, D / 2 + 0.5);             // 后墙软包
  addBox(-W / 2 - 0.5, W / 2 + 0.5, -D / 2 - 0.6, -D / 2);           // 观察窗墙
  addBox(-W / 2 - 1.0, W / 2 + 1.0, -D / 2 - CTRL_D - 0.5, -D / 2 - CTRL_D); // 控制室后墙
  addBox(-0.95, -0.35, -0.25, 0.35);                                  // 话筒架
  addBox(0.55, 1.95, 0.55, 1.85);                                     // 鼓组
  addBox(-1.6, 0.8, -D / 2 - 1.3, -D / 2 - 0.2);                      // 调音台桌（控制室）

  /* ---------- 分区 ----------
     坐标与 zone_rir_v4.py 的 recv 逐一对上（local = recv - (W/2, ·, D/2)）：
       mic   recv (1.0, 1.55, 2.2) → local (-1.6, ·, 0.0)
       drums recv (3.8, 1.45, 3.4) → local (1.2, ·, 1.2) */
  const zones = [
    {
      id: 'mic',
      label: '话筒前',
      position: [-1.6, 0, 0.0],
      radius: 1.1,
      influence: 1.0,
    },
    {
      id: 'drums',
      label: '鼓位',
      position: [1.2, 0, 1.2],
      radius: 1.2,
      influence: 1.0,
    },
  ];

  const spawn = [-0.2, 1.55, 1.1];
  const yaw = 0;   // 面向 -Z 侧的观察窗方向不对，面向话筒位

  /* ---------- 动效 ---------- */
  function update(time) {
    // REC 灯呼吸
    const pulse = 0.55 + 0.45 * Math.sin(time * 2.4);
    mRec.color.setHex(ST.red).multiplyScalar(0.5 + 0.5 * pulse);
    // 屏幕微闪
    mScreen.color.setHex(ST.screen).multiplyScalar(0.92 + 0.08 * Math.sin(time * 17.0));
  }

  /* ---------- 灯光 ---------- */
  // 全项目最暗。一个方向光都不给——密闭室内没有日光。
  // 层次全靠：调音灯（暖）、屏幕（冷）、LED（点彩）。
  const lighting = {
    env: 'studio-night',
    envIntensity: 0.30,
    exposure: 1.05,
    background: 0x0c0c10,
    bloom: true,
    vignette: 0.44,
    saturation: 1.02,
    contrast: 1.14,
    ambient: { sky: 0x4a4a56, ground: 0x242430, intensity: 0.78 },
    key: {
      color: 0xffd9a8, intensity: 1.75,
      position: [-W / 2 - 0.5, 2.4, -0.9], target: [0, 0.6, 0.3],
    },
    rim: {
      color: 0x86e0c8, intensity: 0.34,
      position: [0, 2.6, -D / 2 - 1.2], target: [0, 1.2, 0.5],   // 屏幕冷光洒进录音间
    },
    bounce: {
      color: 0x3a3a44, intensity: 0.10,
      position: [0, -0.8, 0], target: [0, 1.5, 0],
    },
    windowLights: [
      { color: 0x86e0c8, intensity: 2.2, position: [0, 1.4, -D / 2 - 0.5], distance: 7, decay: 2 },
      { color: 0xffd9a8, intensity: 1.6, position: [-W / 2 + 0.2, 2.2, -0.9], distance: 6, decay: 2 },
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
  };
}
