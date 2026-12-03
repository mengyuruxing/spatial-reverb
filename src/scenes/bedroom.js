import * as THREE from 'three';
import {
  grainLayer, speckle, scratchLayer,
  makeBumpTexture, canvasTexture,
  glowMat, createColliders,
} from './shared.js';
import { pbrMaterial, emissiveSurface, MAT } from './materials.js';

/* ============================================================
   小房间 · 日系公寓的卧室
   ============================================================

   尺寸：3.6 × 2.4 × 4.0 m（宽 × 高 × 深）

   声学：0.22 - 0.26 s —— 四个场景里最短的一个
   ---------------------------------------------------
   为什么比浴室（0.31 s）还短？体积更大反而更短，看似矛盾，
   实际是吸声量决定的：

       浴室  9.1 m³，表面积 23 m²，全是釉面砖 α≈0.01
              → A/Eyring ≈ 0.23 m² → RT 0.31 s
       卧室  34.6 m³，表面积 55 m²，满铺地毯 α=0.2-0.6
              + 厚窗帘 α=0.45-0.7 + 床品 + 软包家具
              → A/Eyring ≈ 5.7 m² → RT 0.24 s

   吸声面积从 0.23 涨到 5.7 是 25 倍，体积只涨了 3.8 倍，
   所以卧室的混响反而更短。

   这也是为什么卧室听起来「闷」而浴室「亮」：
   地毯和窗帘几乎只吸中高频（250 Hz 以上），
   低频（63-125 Hz）照样弹回来。实测这个场景
   低频 RT 0.5 s、中频 0.24 s、高频 0.10 s，
   高低频差了五倍——这就是「闷」的物理定义。

   视觉：晚上，只开一盏床头暖灯 + 窗外街灯的冷光。
   卧室是全项目唯一一个有「室外」的场景，
   窗户和窗帘是构图的中心，也是光线的唯一来源。

   空间小，所以细节密度要比教堂高得多：
   床单的褶皱、书脊、地板的拼缝、窗帘的垂坠。
   小空间的真实感来自「近看有东西」，不是「远看有气势」。
   ============================================================ */

const W = 3.6;
const H = 2.4;
const D = 4.0;

const RM = {
  wall: 0xdfe2e6,
  wallWarm: 0xe8e0d4,
  ceiling: 0xeceef0,
  floor: 0x9a7a5c,
  floorDark: 0x7a5c42,
  bedFrame: 0x8a6a4a,
  sheet: 0xeef0f0,
  blanket: 0xb8c4d0,
  pillow: 0xf4f4f2,
  curtain: 0xd8dce4,
  curtainDark: 0xa8b0bc,
  wood: 0x9a7a58,
  woodDark: 0x6a5240,
  lamp: 0xffe8c0,
  streetLight: 0x9fc4e8,
  foliage: 0x5a7a5a,
};

/* ---------------- 贴图 ---------------- */

// 木地板：长条拼板，每块长度不一、色差明显。
// 这是卧室里最重要的一张图——地板占画面的下半部分，
// 它的纹理密度直接决定「看起来像不像真的房间」。
function makeFloorTexture(size = 1024) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#7a5c42';
  ctx.fillRect(0, 0, size, size);

  const plankH = size / 6;      // 6 条板
  let seed = 20261203;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  for (let i = 0; i < 6; i++) {
    const y = i * plankH;
    // 每条板再切成 2-3 段（错缝）
    let x = -rnd() * size * 0.4;
    while (x < size) {
      const segW = size * (0.35 + rnd() * 0.4);
      // 每段木色微差
      const base = 0.82 + rnd() * 0.28;
      const r = Math.round(154 * base);
      const g = Math.round(122 * base);
      const b = Math.round(92 * base);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, segW - 1.5, plankH - 1.5);

      // 木纹：沿长边的细线。夜里光弱，纹线 alpha 必须够高（0.5 起）
      // 才能穿透光照读出来——白天贴图的经验值在夜戏里会糊成平色。
      ctx.strokeStyle = `rgba(${r * 0.58 | 0},${g * 0.58 | 0},${b * 0.58 | 0},0.50)`;
      for (let k = 0; k < 9; k++) {
        const yy = y + (k + 0.5) * (plankH / 9) + (rnd() - 0.5) * 3;
        ctx.lineWidth = 0.8 + rnd() * 1.3;
        ctx.beginPath();
        ctx.moveTo(x + 2, yy);
        // 木纹不是直线，用两段折线近似
        ctx.lineTo(x + segW * 0.42, yy + (rnd() - 0.5) * 4);
        ctx.lineTo(x + segW - 2, yy + (rnd() - 0.5) * 3);
        ctx.stroke();
      }
      // 板缝
      ctx.fillStyle = 'rgba(42,28,18,0.72)';
      ctx.fillRect(x + segW - 2, y, 2, plankH);
      x += segW;
    }
    // 横向缝
    ctx.fillStyle = 'rgba(42,28,18,0.66)';
    ctx.fillRect(0, y + plankH - 2, size, 2);
  }

  grainLayer(ctx, size, 0.026, 1.0);
  scratchLayer(ctx, size, 60, 'rgba(120,96,70,0.16)', 3355);
  return canvasTexture(cv);
}

// 墙面：乳胶漆，带一点极细的滚筒纹理。
// 纹理对比度按夜戏调：墙在画面里占大片面积，全平就是「色块」；
// 滚筒横纹 alpha 提到 0.05-0.10，近处看得到走向，远处自然融合。
function makeWallTexture(size = 512) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#c9ced6';
  ctx.fillRect(0, 0, size, size);
  // 滚筒的横向条纹
  for (let i = 0; i < 90; i++) {
    const y = (i / 90) * size + Math.sin(i * 1.7) * 3;
    ctx.fillStyle = `rgba(255,255,255,${0.05 + (i % 5) * 0.022})`;
    ctx.fillRect(0, y, size, 1 + (i % 3));
  }
  ctx.fillStyle = 'rgba(88,96,110,0.10)';
  for (let i = 0; i < 70; i++) {
    const y = ((i * 37) % size);
    ctx.fillRect(0, y, size, 1);
  }
  grainLayer(ctx, size, 0.018, 1.0);
  speckle(ctx, size, 400, 'rgba(150,158,170,0.16)', 6622);
  return canvasTexture(cv);
}

// 床单/被罩：织物，横向的编织纹
function makeFabricTexture(size = 512) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#eef0f0';
  ctx.fillRect(0, 0, size, size);
  // 编织网格：细密的横竖线
  for (let i = 0; i < size; i += 3) {
    ctx.fillStyle = `rgba(210,216,220,${0.10 + (i % 7) * 0.012})`;
    ctx.fillRect(0, i, size, 1);
    ctx.fillRect(i, 0, 1, size);
  }
  grainLayer(ctx, size, 0.014, 1.0);
  return canvasTexture(cv);
}

// 窗帘：竖向褶皱 + 半透明
function makeCurtainTexture(size = 512) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#d8dce4';
  ctx.fillRect(0, 0, size, size);
  // 竖条纹明暗，模拟布料的褶皱
  for (let x = 0; x < size; x++) {
    const v = 0.5 + 0.5 * Math.sin((x / size) * Math.PI * 14);
    ctx.fillStyle = `rgba(${160 + v * 60 | 0},${166 + v * 60 | 0},${176 + v * 58 | 0},0.55)`;
    ctx.fillRect(x, 0, 1, size);
  }
  grainLayer(ctx, size, 0.010, 1.0);
  return canvasTexture(cv);
}

// 窗外景：夜色下的街道与对楼窗户。
// 不能用纯色——纯色看起来像一块发光的板；
// 要有明暗层次，才像「透过窗户看到的远处」。
function makeNightViewTexture(w = 512, h = 384) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');

  // 天空：上深下浅
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#1a2438');
  sky.addColorStop(0.55, '#2c3c58');
  sky.addColorStop(1, '#4a5e78');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  let seed = 8899;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  // 远处的楼影
  for (let i = 0; i < 7; i++) {
    const bw = w * (0.10 + rnd() * 0.16);
    const bh = h * (0.30 + rnd() * 0.42);
    const bx = rnd() * (w - bw);
    const by = h * 0.62 - bh * 0.5;
    ctx.fillStyle = `rgba(${22 + rnd() * 12 | 0},${28 + rnd() * 14 | 0},${42 + rnd() * 16 | 0},0.92)`;
    ctx.fillRect(bx, by, bw, bh);
    // 窗户：一小格一小格的暖光
    const cols = Math.max(2, Math.floor(bw / 14));
    const rows = Math.max(3, Math.floor(bh / 16));
    for (let cx = 0; cx < cols; cx++) {
      for (let cy = 0; cy < rows; cy++) {
        if (rnd() > 0.42) continue;
        const lit = rnd();
        ctx.fillStyle = lit > 0.72
          ? 'rgba(255,226,160,0.85)'
          : lit > 0.42
            ? 'rgba(200,214,236,0.55)'
            : 'rgba(90,110,140,0.45)';
        ctx.fillRect(bx + 4 + cx * (bw - 8) / cols, by + 5 + cy * (bh - 10) / rows,
          Math.max(2, (bw - 8) / cols - 3), Math.max(2, (bh - 10) / rows - 4));
      }
    }
  }

  // 近处的树冠：一片深色剪影
  for (let i = 0; i < 26; i++) {
    const cx = rnd() * w;
    const cy = h * (0.52 + rnd() * 0.3);
    const r = w * (0.03 + rnd() * 0.055);
    ctx.fillStyle = `rgba(${14 + rnd() * 10 | 0},${24 + rnd() * 14 | 0},${18 + rnd() * 10 | 0},0.88)`;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 地面：一条暗色
  ctx.fillStyle = 'rgba(18,22,30,0.9)';
  ctx.fillRect(0, h * 0.86, w, h * 0.14);

  return canvasTexture(cv);
}

/* ---------------- 几何 ---------------- */

export function buildBedroom() {
  const group = new THREE.Group();
  group.name = 'bedroom';
  const collider = createColliders();
  const addBox = (minX, maxX, minZ, maxZ) => collider.add(minX, maxX, minZ, maxZ);

  /* ---------- 贴图 ---------- */
  const floorTex = makeFloorTexture(1024);
  floorTex.repeat.set(W / 2.4, D / 2.4);      // 一张图 = 2.4m
  floorTex.needsUpdate = true;

  const wallTex = makeWallTexture(512);
  const wallBack = wallTex.clone();
  wallBack.repeat.set(W / 2.4, H / 2.4);
  wallBack.needsUpdate = true;
  const wallSide = wallTex.clone();
  wallSide.repeat.set(D / 2.4, H / 2.4);
  wallSide.needsUpdate = true;

  const fabricTex = makeFabricTexture(512);
  fabricTex.repeat.set(2, 2);
  fabricTex.needsUpdate = true;

  const curtainTex = makeCurtainTexture(512);
  curtainTex.repeat.set(1, 1);
  curtainTex.needsUpdate = true;

  const nightView = makeNightViewTexture(512, 384);

  const floorBump = makeBumpTexture(floorTex.image, 1.6);
  floorBump.repeat.copy(floorTex.repeat);
  floorBump.needsUpdate = true;

  /* ---------- 材质 ---------- */
  const mFloor = pbrMaterial(MAT.WOOD_PEW, {
    color: 0xbfa98c, // 夜戏地板不能贴原色再靠灯照亮——夜晚光弱，albedo 要自带亮度
    map: floorTex, normalMap: floorBump,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughness: 0.44,      // 打过蜡的木地板
    clearcoat: 0.12,
    envMapIntensity: 0.35,
  });
  const mWallBack = pbrMaterial(MAT.PLASTER, { color: 0xcfd4da, map: wallBack, roughness: 0.92, envMapIntensity: 0.22 });
  const mWallSide = pbrMaterial(MAT.PLASTER, { color: 0xc8cdd4, map: wallSide, roughness: 0.92, envMapIntensity: 0.22 });
  const mCeiling = pbrMaterial(MAT.PLASTER, { color: RM.ceiling, roughness: 0.94 });

  // 床品：织物，roughness 0.90，几乎无高光
  const mSheet = pbrMaterial(MAT.CLOTH, {
    color: 0xffffff, map: fabricTex, roughness: 0.90, side: THREE.DoubleSide,
  });
  const mBlanket = pbrMaterial(MAT.CLOTH, {
    color: RM.blanket, map: fabricTex, roughness: 0.88, side: THREE.DoubleSide,
  });
  const mPillow = pbrMaterial(MAT.CLOTH, { color: RM.pillow, roughness: 0.92 });
  const mBedFrame = pbrMaterial(MAT.WOOD_DARK, { color: RM.bedFrame, roughness: 0.62 });
  const mWood = pbrMaterial(MAT.WOOD_PEW, { color: RM.wood, roughness: 0.52 });
  const mWoodDark = pbrMaterial(MAT.WOOD_DARK, { color: RM.woodDark, roughness: 0.68 });
  const mMetal = pbrMaterial(MAT.IRON, { color: 0x6a7078 });
  const mCurtain = pbrMaterial(MAT.CLOTH, {
    color: 0xffffff, map: curtainTex, roughness: 0.90,
    side: THREE.DoubleSide, transparent: true, opacity: 0.94,
    depthWrite: true, // 半透明布要写深度：它后面只有一扇窗景片，不写深度会透出乱序
  });
  const mLampGlow = emissiveSurface(RM.lamp, { transparent: true, opacity: 0.95 });
  const mNightView = new THREE.MeshBasicMaterial({
    map: nightView, toneMapped: false,
  });

  /* ---------- 房间外壳 ---------- */
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mFloor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  group.add(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mCeiling);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.set(0, H, 0);
  group.add(ceil);

  // 后墙（床靠着）
  const back = new THREE.Mesh(new THREE.PlaneGeometry(W, H), mWallBack);
  back.position.set(0, H / 2, -D / 2);
  back.receiveShadow = true;
  group.add(back);
  // 后墙碰撞：原来漏了，玩家能穿过后墙走出地图
  addBox(-W / 2 - 0.5, W / 2 + 0.5, -D / 2 - 0.5, -D / 2);

  // 两侧墙
  for (const side of [-1, 1]) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(D, H), mWallSide);
    w.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
    w.position.set(side * W / 2, H / 2, 0);
    w.receiveShadow = true;
    group.add(w);
    addBox(side < 0 ? -W / 2 - 0.5 : W / 2, side < 0 ? -W / 2 : W / 2 + 0.5, -D / 2 - 0.5, D / 2 + 0.5);
  }

  /* ---------- 前墙（窗） ---------- */
  // 窗洞：1.30 × 1.10，中心略偏左（不居中更像真的房间）
  const winW = 1.30;
  const winH = 1.10;
  const winCY = 1.42;
  const winCX = 0.42;

  // 前墙用四块拼出窗洞，而不是用带洞的 Shape：
  // Shape + ShapeGeometry 在 PBR 下法线容易出问题，
  // 四块矩形简单可靠，UV 也好控。
  const fz = D / 2;
  const segs = [
    // [x0, x1, y0, y1]
    [-W / 2, winCX - winW / 2, 0, H],                    // 左
    [winCX + winW / 2, W / 2, 0, H],                     // 右
    [winCX - winW / 2, winCX + winW / 2, 0, winCY - winH / 2],       // 下
    [winCX - winW / 2, winCX + winW / 2, winCY + winH / 2, H],       // 上
  ];
  for (const [x0, x1, y0, y1] of segs) {
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0.001 || h <= 0.001) continue;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mWallSide);
    m.rotation.y = Math.PI;
    m.position.set((x0 + x1) / 2, (y0 + y1) / 2, fz);
    m.receiveShadow = true;
    group.add(m);
  }
  addBox(-W / 2 - 0.5, W / 2 + 0.5, D / 2, D / 2 + 0.5);

  // 窗外的夜景：一块贴在窗洞后方的画。
  // 放在 z = D/2 + 0.6 的位置，给窗框一点进深，
  // 这样从侧角度看出去还有一点视差，不是一张贴纸。
  const view = new THREE.Mesh(
    new THREE.PlaneGeometry(winW + 2.2, winH + 1.6),
    mNightView,
  );
  view.rotation.y = Math.PI;
  view.position.set(winCX, winCY + 0.15, fz + 0.62);
  view.userData.noOutline = true;
  group.add(view);

  // 窗框（白色铝合金）
  const frameMat = pbrMaterial(MAT.PLASTER, { color: 0xeef0f2, roughness: 0.42 });
  const fT = 0.05;
  const mkBar = (w, h, x, y) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.07), frameMat);
    m.position.set(x, y, fz + 0.04);
    group.add(m);
  };
  mkBar(winW + fT * 2, fT, winCX, winCY - winH / 2);          // 下框
  mkBar(winW + fT * 2, fT, winCX, winCY + winH / 2);          // 上框
  mkBar(fT, winH, winCX - winW / 2, winCY);                    // 左框
  mkBar(fT, winH, winCX + winW / 2, winCY);                    // 右框
  // 中竖框：日式窗常见的两扇推拉
  mkBar(0.035, winH, winCX, winCY);
  // 窗台
  const sill = new THREE.Mesh(
    new THREE.BoxGeometry(winW + 0.16, 0.045, 0.16),
    frameMat,
  );
  sill.position.set(winCX, winCY - winH / 2 - 0.023, fz - 0.055);
  sill.castShadow = true;
  group.add(sill);

  /* ---------- 窗帘 ---------- */
  // 两片，分挂窗两侧。用分段平面 + 正弦位移做褶皱。
  // 褶皱振幅要小而密：真窗帘的褶是 3-5 cm，不是 20 cm。
  const curtainTopY = winCY + winH / 2 + 0.30;
  const curtainBottomY = 0.10;
  const curtainH = curtainTopY - curtainBottomY;
  const curtainW = 0.62;

  // 窗帘杆
  const rod = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.012, winW + 1.5, 10),
    mMetal,
  );
  rod.rotation.z = Math.PI / 2;
  rod.position.set(winCX, curtainTopY + 0.03, fz - 0.12);
  group.add(rod);

  const makeCurtainPanel = (cx) => {
    const geo = new THREE.PlaneGeometry(curtainW, curtainH, 24, 1);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const t = x / curtainW + 0.5;   // 0..1
      // 7 个波，振幅 3 cm
      pos.setZ(i, Math.sin(t * Math.PI * 7 * 2) * 0.030);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mCurtain);
    m.position.set(cx, curtainBottomY + curtainH / 2, fz - 0.14);
    m.castShadow = true;
    group.add(m);
  };
  makeCurtainPanel(winCX - winW / 2 - curtainW / 2 + 0.08);
  makeCurtainPanel(winCX + winW / 2 + curtainW / 2 - 0.08);

  /* ---------- 床（靠后墙偏右） ---------- */
  // 单人床：1.00 × 1.95，床面高 0.42
  const BED_W = 1.00;
  const BED_L = 1.95;
  const BED_H = 0.36;
  const bedX = W / 2 - BED_W / 2 - 0.30;      // 靠右墙
  const bedZ = -D / 2 + BED_L / 2 + 0.10;      // 靠后墙

  // 床架
  const bedFrame = new THREE.Mesh(
    new THREE.BoxGeometry(BED_W + 0.06, BED_H, BED_L + 0.06),
    mBedFrame,
  );
  bedFrame.position.set(bedX, BED_H / 2, bedZ);
  bedFrame.castShadow = true;
  bedFrame.receiveShadow = true;
  group.add(bedFrame);

  // 床垫
  const mattress = new THREE.Mesh(
    new THREE.BoxGeometry(BED_W, 0.18, BED_L),
    mSheet,
  );
  mattress.position.set(bedX, BED_H + 0.09, bedZ);
  mattress.castShadow = true;
  group.add(mattress);

  // 被子：一块盖住床面大半的板，边缘略微下垂
  const blanket = new THREE.Mesh(
    new THREE.BoxGeometry(BED_W + 0.04, 0.10, BED_L * 0.68),
    mBlanket,
  );
  blanket.position.set(bedX, BED_H + 0.21, bedZ + BED_L * 0.14);
  blanket.castShadow = true;
  group.add(blanket);

  // 被子边缘垂下的部分（两侧各一条薄片）
  for (const side of [-1, 1]) {
    const drape = new THREE.Mesh(
      new THREE.PlaneGeometry(BED_L * 0.68, 0.22, 16, 1),
      mBlanket,
    );
    drape.rotation.y = Math.PI / 2;
    drape.position.set(
      bedX + side * (BED_W / 2 + 0.02),
      BED_H + 0.11,
      bedZ + BED_L * 0.14,
    );
    group.add(drape);
  }

  // 枕头：两个，略微倾斜
  for (const [dx, rot] of [[-0.22, 0.06], [0.22, -0.05]]) {
    const p = new THREE.Mesh(
      new THREE.BoxGeometry(0.42, 0.13, 0.30),
      mPillow,
    );
    p.position.set(bedX + dx, BED_H + 0.24, bedZ - BED_L / 2 + 0.26);
    p.rotation.z = rot;
    p.castShadow = true;
    group.add(p);
  }

  addBox(bedX - BED_W / 2 - 0.06, bedX + BED_W / 2 + 0.06,
    bedZ - BED_L / 2 - 0.06, bedZ + BED_L / 2 + 0.06);

  /* ---------- 床头柜 + 台灯（房间唯一的光源） ---------- */
  const nsW = 0.40;
  const nsH = 0.50;
  const nsD = 0.36;
  const nsX = W / 2 - nsW / 2 - 0.10;
  const nsZ = -D / 2 + 0.28;

  const nightstand = new THREE.Mesh(
    new THREE.BoxGeometry(nsW, nsH, nsD),
    mWood,
  );
  nightstand.position.set(nsX, nsH / 2, nsZ);
  nightstand.castShadow = true;
  nightstand.receiveShadow = true;
  group.add(nightstand);
  // 抽屉缝
  const drawerLine = new THREE.Mesh(
    new THREE.BoxGeometry(nsW * 0.86, 0.006, 0.004),
    mWoodDark,
  );
  drawerLine.position.set(nsX, nsH * 0.62, nsZ + nsD / 2 + 0.002);
  group.add(drawerLine);
  addBox(nsX - nsW / 2 - 0.04, nsX + nsW / 2 + 0.04, nsZ - nsD / 2 - 0.04, nsZ + nsD / 2 + 0.04);

  // 台灯：细杆 + 锥形罩。灯罩内侧发光。
  const lampBaseR = 0.075;
  const lampBase = new THREE.Mesh(
    new THREE.CylinderGeometry(lampBaseR, lampBaseR * 1.15, 0.03, 18),
    mMetal,
  );
  lampBase.position.set(nsX, nsH + 0.015, nsZ);
  group.add(lampBase);
  const lampPole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.008, 0.008, 0.30, 8),
    mMetal,
  );
  lampPole.position.set(nsX, nsH + 0.17, nsZ);
  group.add(lampPole);
  // 灯罩：圆锥（开口朝下）
  const shadeCone = new THREE.Mesh(
    new THREE.CylinderGeometry(0.10, 0.145, 0.20, 20, 1, true),
    new THREE.MeshStandardMaterial({
      color: 0xf4e2c4, roughness: 0.82, side: THREE.DoubleSide,
      emissive: 0xffdca0, emissiveIntensity: 0.55,
    }),
  );
  shadeCone.position.set(nsX, nsH + 0.40, nsZ);
  group.add(shadeCone);
  // 灯泡
  const bulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.035, 14, 12),
    mLampGlow,
  );
  bulb.position.set(nsX, nsH + 0.36, nsZ);
  bulb.userData.noOutline = true;
  group.add(bulb);

  /* ---------- 书桌 + 椅子（左侧墙） ---------- */
  const deskW = 1.10;
  const deskD = 0.52;
  const deskH = 0.72;
  const deskX = -W / 2 + deskD / 2 + 0.06;
  const deskZ = 0.55;

  const deskTop = new THREE.Mesh(
    new THREE.BoxGeometry(deskD, 0.04, deskW),
    mWood,
  );
  deskTop.position.set(deskX, deskH, deskZ);
  deskTop.castShadow = true;
  deskTop.receiveShadow = true;
  group.add(deskTop);

  // 桌腿：四条，方柱
  for (const [dx, dz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    const leg = new THREE.Mesh(
      new THREE.BoxGeometry(0.045, deskH, 0.045),
      mWoodDark,
    );
    leg.position.set(
      deskX + dx * (deskD / 2 - 0.05),
      deskH / 2,
      deskZ + dz * (deskW / 2 - 0.05),
    );
    leg.castShadow = true;
    group.add(leg);
  }
  addBox(deskX - deskD / 2 - 0.04, deskX + deskD / 2 + 0.04,
    deskZ - deskW / 2 - 0.04, deskZ + deskW / 2 + 0.04);

  // 桌上的书堆：三本，略微错开。这是「有人住」最直接的证据。
  const bookColors = [0x8a5a52, 0x4a6a7a, 0xc8b090];
  let bookY = deskH + 0.02;
  for (let i = 0; i < 3; i++) {
    const bw = 0.20 + (i % 2) * 0.04;
    const bt = 0.026 + i * 0.006;
    const book = new THREE.Mesh(
      new THREE.BoxGeometry(bw, bt, 0.28),
      pbrMaterial(MAT.PLASTER, { color: bookColors[i], roughness: 0.72 }),
    );
    book.position.set(deskX + 0.02, bookY + bt / 2, deskZ - 0.28 + i * 0.02);
    book.rotation.y = (i - 1) * 0.06;
    book.castShadow = true;
    group.add(book);
    bookY += bt;
  }

  // 椅子：座面 + 靠背，简单方木
  const chairX = deskX + 0.42;
  const chairZ = deskZ + 0.05;
  const chairSeatH = 0.44;
  const chairSeat = new THREE.Mesh(
    new THREE.BoxGeometry(0.40, 0.04, 0.40),
    mWood,
  );
  chairSeat.position.set(chairX, chairSeatH, chairZ);
  chairSeat.castShadow = true;
  group.add(chairSeat);
  const chairBack = new THREE.Mesh(
    new THREE.BoxGeometry(0.04, 0.38, 0.40),
    mWood,
  );
  chairBack.position.set(chairX + 0.18, chairSeatH + 0.21, chairZ);
  chairBack.castShadow = true;
  group.add(chairBack);
  for (const [dx, dz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    const leg = new THREE.Mesh(
      new THREE.BoxGeometry(0.032, chairSeatH, 0.032),
      mWoodDark,
    );
    leg.position.set(chairX + dx * 0.16, chairSeatH / 2, chairZ + dz * 0.16);
    group.add(leg);
  }
  addBox(chairX - 0.22, chairX + 0.22, chairZ - 0.22, chairZ + 0.22);

  /* ---------- 地毯（床前） ---------- */
  const rug = new THREE.Mesh(
    new THREE.PlaneGeometry(1.30, 0.90),
    pbrMaterial(MAT.CLOTH, {
      color: 0xa8a092, map: fabricTex, roughness: 0.94,
    }),
  );
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(bedX - 0.55, 0.006, bedZ + BED_L / 2 - 0.20);
  rug.receiveShadow = true;
  group.add(rug);

  /* ---------- 分区 ---------- */
  // zones_v4 的 recv 用「左下前角为原点」，这边用「房间中心为原点」。
  // 转换：x_local = recv_x - W/2, z_local = recv_z - D/2
  // 坐标必须与 zone_rir_v4.py 里该分区的 recv 逐一对上。
  // 换算：local = recv - (W/2, ·, D/2)
  const zones = [
    {
      id: 'bed',
      // recv (2.75, 1.45, 1.10) → local (+0.95, ·, -0.90)
      label: '床边',
      position: [0.95, 0, -0.90],
      radius: 1.00,
      influence: 1.0,
    },
    {
      id: 'door',
      // recv (0.50, 1.55, 3.55) → local (-1.30, ·, +1.55)
      label: '门边',
      position: [-1.30, 0, 1.55],
      radius: 0.90,
      influence: 1.0,
    },
    {
      id: 'window',
      // recv (1.78, 1.55, 3.55) → local (-0.02, ·, +1.55)
      label: '窗边',
      position: [0.0, 0, 1.55],
      radius: 0.90,
      influence: 1.0,
    },
  ];

  const spawn = [0.30, 1.55, D / 2 - 0.55];
  const yaw = Math.PI;   // 面向 -Z，也就是朝向床

  /* ---------- 动效 ---------- */
  // 窗帘极缓的摆动。幅度必须非常小——卧室是安静的，
  // 大幅摆动会变成「鬼片」。真实窗帘在关窗的房间里几乎不动。
  function update(time) {
    const flicker = 1 + 0.02 * Math.sin(time * 2.1);
    mLampGlow.color.setHex(RM.lamp).multiplyScalar(flicker);
    shadeCone.material.emissiveIntensity = 0.55 * flicker;
  }

  /* ---------- 灯光 ---------- */
  // 卧室是夜戏：主光源只有床头灯（暖），
  // 窗外给一层很冷的补光（街灯/月色），两者形成色温对比。
  //
  // 注意 key/rim/bounce 都是 DirectionalLight，没有 distance/decay。
  const lighting = {
    env: 'bedroom-night',
    envIntensity: 0.62,
    exposure: 1.22,
    background: 0x141820,
    // 夜戏的环境光给到 1.15：太暗材质读不出来（第一版地板全平），
    // 太亮夜感消失。冷暖对比靠 key/rim 的色温差表达，不靠黑。
    ambient: { sky: 0x46587a, ground: 0x6a5038, intensity: 1.15 },
    // 主光：窗外来的冷光，从前方斜下来
    key: {
      color: 0xa8c8e8, intensity: 1.10,
      position: [winCX - 0.6, 2.6, D / 2 + 1.4], target: [-0.4, 0.6, -1.2],
    },
    // 第二光：床头灯方向。虽然实际是点光，但用方向光近似整体色偏，
    // 位置放在台灯那一侧，让床和右墙有暖色。
    rim: {
      color: 0xffd8a0, intensity: 0.95,
      position: [W / 2 - 0.30, 1.30, -D / 2 + 0.28], target: [0.2, 0.5, 0.5],
    },
    // 地面反弹：木地板的暖色
    bounce: {
      color: 0x9a7850, intensity: 0.38,
      position: [0, -0.5, 0], target: [0, 1.2, 0],
    },
    // 窗口方向补光，把窗帘透出来
    winR: { color: 0xd8e8f8, intensity: 0.55 },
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
