import * as THREE from 'three';
import {
  grainLayer, speckle, dripLayer,
  makeBumpTexture, finishColorTexture, canvasTexture,
  glowMat, instanced, createColliders, boxUVBySize,
} from './shared.js';
import { pbrMaterial, emissiveSurface, MAT } from './materials.js';

/* ============================================================
   浴室 · 日系公寓的整体卫浴
   ============================================================

   尺寸：1.8 × 2.3 × 2.2 m（宽 × 高 × 深）

   为什么这个场景在声学上是必需的
   -------------------------------
   四个场景覆盖的混响区间：
       教堂    3.2 - 6.4 s
       隧道    2.8 s
       浴室    0.31 s     ← 补上「干」的那一端
       卧室    0.22 - 0.26 s

   前面两个场景都在 2 秒以上，全是「长混响」。但混响时间这个指标
   只有在跨越两个数量级的时候，人耳才真正感觉到「换了个空间」。
   0.3 秒和 6 秒是二十倍的差距——这也是同一段音乐在两个房间里
   听起来完全不像同一首歌的原因。

   浴室之所以是 0.3 秒而不是更短：三面釉面砖 + 一面瓷砖地面，
   吸声系数只有 0.01。真正让混响短下来的是**体积小**：
   1.8×2.3×2.2 = 9.1 m³，比教堂的 2932 m³ 小 322 倍。
   面积也小，声音撞墙的频率极高，能量散得极快。

   听觉特征：声音贴脸，反射密集而短暂，低频几乎不成形。
   开水龙头的时候整个空间都在「哇」地响——那是水声的高频
   在硬瓷砖之间来回撞，没有低频垫底，听起来又亮又干。

   视觉：淡青色瓷砖、白色洁具、一盏暖白的镜前灯。
   小空间靠「材质对比」而不是「内容多少」来支撑画面：
   瓷砖的釉面高光 vs 洁具的哑光 vs 金属件的镜面。
   ============================================================ */

const W = 1.8;      // 宽（x）
const H = 2.3;      // 高（y）
const D = 2.2;      // 深（z）

const BATH = {
  tile: 0xd8e4e8,        // 淡青瓷砖
  tileDeep: 0xc2d2d8,
  grout: 0x8a9aa2,
  ceiling: 0xe8eef0,
  wall: 0xe2e8ea,
  floor: 0xcfd8dc,
  tubWhite: 0xf0f2f2,
  tubRim: 0xe0e6e8,
  chrome: 0xc8d0d4,
  mirror: 0xa8b8c0,
  wood: 0xb08d68,
  curtain: 0xe4eef0,
  lampWarm: 0xfff4e0,
  water: 0xc8dce4,
};

/* ---------------- 贴图 ---------------- */

// 瓷砖：小格（10cm），比隧道的 16cm 更细。
//
// 为什么小空间要用更小的砖：同样一张 1024 贴图铺满墙面，
// 砖越细，接缝线越多——大脑靠「单位面积里有多少条缝」
// 来判断空间大小。这是真实浴室和「把隧道缩小」最直观的区别。
function makeBathTileTexture(size = 512, cell = 96) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');

  ctx.fillStyle = '#8a9aa2';       // 缝的颜色
  ctx.fillRect(0, 0, size, size);

  const n = Math.round(size / cell);
  const g = 2.5;                    // 细缝
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      // 每块砖明度微差，避免整面墙像贴了同一张图。
      // 基色压到 168-190（audit §2.3）：albedo 是乘数，近白的砖在
      // ambient 1.45 + key 1.75 的光照下必然顶到 255 冲成一片白。
      // 降下来让光照把亮度提上去，砖缝和釉面高光才有得读。
      const v = 172 + ((row * 7 + col * 19 + 3) % 13) * 2;
      ctx.fillStyle = `rgb(${v - 12},${v + 1},${v + 6})`;
      ctx.fillRect(col * cell + g, row * cell + g, cell - g * 2, cell - g * 2);

      // 釉面高光：左上亮、右下暗
      const grd = ctx.createLinearGradient(
        col * cell + g, row * cell + g,
        col * cell + cell - g, row * cell + cell - g,
      );
      grd.addColorStop(0, 'rgba(255,255,255,0.50)');
      grd.addColorStop(0.38, 'rgba(255,255,255,0.08)');
      grd.addColorStop(1, 'rgba(76,96,106,0.26)');
      ctx.fillStyle = grd;
      ctx.fillRect(col * cell + g, row * cell + g, cell - g * 2, cell - g * 2);

      // 极少数砖有污点，用极低概率，否则整面墙显脏
      if ((row * 31 + col * 17) % 61 === 0) {
        ctx.fillStyle = 'rgba(150,140,120,0.14)';
        ctx.fillRect(col * cell + cell * 0.4, row * cell + cell * 0.35, cell * 0.34, cell * 0.3);
      }
    }
  }
  grainLayer(ctx, size, 0.012, 1.0);
  return canvasTexture(cv);
}

// 地砖：30cm 方砖，比墙砖大，哑光（防滑）
function makeBathFloorTexture(size = 512) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#7e8a90';       // 同步压暗（原 #a8b4ba 会冲白）
  ctx.fillRect(0, 0, size, size);

  const n = 4;
  const cell = size / n;
  const g = 3;
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const v = 148 + ((row * 11 + col * 23) % 9) * 3;
      ctx.fillStyle = `rgb(${v - 6},${v + 2},${v + 6})`;
      ctx.fillRect(col * cell + g, row * cell + g, cell - g * 2, cell - g * 2);
      // 地砖几乎不反光，只给一点极淡的顶部提亮
      const grd = ctx.createLinearGradient(0, row * cell, 0, row * cell + cell);
      grd.addColorStop(0, 'rgba(255,255,255,0.10)');
      grd.addColorStop(1, 'rgba(0,0,0,0.04)');
      ctx.fillStyle = grd;
      ctx.fillRect(col * cell + g, row * cell + g, cell - g * 2, cell - g * 2);
    }
  }
  grainLayer(ctx, size, 0.030, 1.0);
  speckle(ctx, size, 1400, 'rgba(120,130,136,0.16)', 4471);
  return canvasTexture(cv);
}

// 洁具的哑光白：几乎纯色，但要有一点点不均匀，
// 否则在 PBR 里就是一块死白人造板。
function makePorcelainTexture(size = 256) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#f2f4f4';
  ctx.fillRect(0, 0, size, size);
  grainLayer(ctx, size, 0.010, 1.0);
  speckle(ctx, size, 260, 'rgba(200,206,208,0.10)', 8811);
  return canvasTexture(cv);
}

// 镜面：不用真反射（太贵），用一张带竖向渐变的贴图 +
// 高 envMapIntensity。视觉效果是「雾面反射」，在这个尺度下足够。
function makeMirrorTexture(size = 256) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, size);
  g.addColorStop(0, '#c8d8de');
  g.addColorStop(0.45, '#aebfc6');
  g.addColorStop(1, '#94a6ae');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  // 一道斜向的亮带，模拟镜面对光源的反射
  const gl = ctx.createLinearGradient(0, size * 0.2, size, size * 0.7);
  gl.addColorStop(0, 'rgba(255,255,255,0)');
  gl.addColorStop(0.5, 'rgba(255,255,255,0.30)');
  gl.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gl;
  ctx.fillRect(0, 0, size, size);
  return canvasTexture(cv);
}

/* ---------------- 几何 ---------------- */

export function buildBathroom() {
  const group = new THREE.Group();
  group.name = 'bathroom';
  const collider = createColliders();
  const addBox = (minX, maxX, minZ, maxZ) => collider.add(minX, maxX, minZ, maxZ);

  /* ---------- 贴图 ---------- */
  const tileTex = makeBathTileTexture(512, 96);
  const wallTile = tileTex.clone();
  wallTile.repeat.set(W / 0.96, H / 0.96);   // 一张图 = 0.96m（8 块 12cm 砖）
  wallTile.needsUpdate = true;

  const sideTile = tileTex.clone();
  sideTile.repeat.set(D / 0.96, H / 0.96);
  sideTile.needsUpdate = true;

  const floorTex = makeBathFloorTexture(512);
  floorTex.repeat.set(W / 1.2, D / 1.2);     // 一张图 = 1.2m（4 块 30cm 砖）
  floorTex.needsUpdate = true;

  const porcelainTex = makePorcelainTexture(256);
  const mirrorTex = makeMirrorTexture(256);

  const tileBump = makeBumpTexture(tileTex.image, 2.2);
  tileBump.repeat.copy(wallTile.repeat);
  tileBump.needsUpdate = true;

  const floorBump = makeBumpTexture(floorTex.image, 1.4);
  floorBump.repeat.copy(floorTex.repeat);
  floorBump.needsUpdate = true;

  /* ---------- 材质 ---------- */
  // 瓷砖：釉面，roughness 0.12。这是浴室里最亮的表面，
  // 也是整个场景「硬」的来源——它几乎不吸声，把声音全部弹回去。
  const mWallTile = pbrMaterial(MAT.TILE, {
    color: 0xffffff, map: wallTile, normalMap: tileBump,
    normalScale: new THREE.Vector2(0.30, 0.30),
    envMapIntensity: 0.55, // 釉面反射压住：TILE 预设的 1.05 在小盒子里会把整墙映白
  });
  const mSideTile = pbrMaterial(MAT.TILE, {
    color: 0xffffff, map: sideTile, normalMap: tileBump,
    normalScale: new THREE.Vector2(0.30, 0.30),
    envMapIntensity: 0.55,
  });
  const mFloor = pbrMaterial(MAT.TILE, {
    color: 0xffffff, map: floorTex, normalMap: floorBump,
    normalScale: new THREE.Vector2(0.22, 0.22),
    roughness: 0.42,     // 防滑地砖，比墙砖粗得多
    clearcoat: 0.10,
  });
  // 洁具：哑光白瓷。roughness 0.28 —— 比瓷砖粗、比墙漆细。
  // 这个中间值是「陶瓷」的物理特征：有反光但没有清晰倒影。
  const mPorcelain = pbrMaterial(MAT.PLASTER, {
    color: 0xffffff, map: porcelainTex, roughness: 0.28, envMapIntensity: 0.85,
  });
  const mPorcelainDull = pbrMaterial(MAT.PLASTER, {
    color: 0xeef0f0, map: porcelainTex, roughness: 0.46, envMapIntensity: 0.55,
  });
  const mChrome = pbrMaterial(MAT.METAL_PIPE, { color: 0xd0d8dc, roughness: 0.12 });
  const mMirror = pbrMaterial(MAT.GLASS_WIN, {
    color: 0xffffff, map: mirrorTex, roughness: 0.08, envMapIntensity: 1.5,
    transmission: 0,
  });
  const mCeiling = pbrMaterial(MAT.PLASTER, { color: BATH.ceiling, roughness: 0.90 });
  const mWood = pbrMaterial(MAT.WOOD_DOOR, { color: BATH.wood, roughness: 0.60 });
  const mCurtain = pbrMaterial(MAT.CLOTH, {
    color: BATH.curtain, roughness: 0.88, side: THREE.DoubleSide,
  });
  const mDark = pbrMaterial(MAT.IRON, { color: 0x505a60 });
  const mLampGlow = emissiveSurface(BATH.lampWarm);
  const mWater = pbrMaterial(MAT.WATER, {
    color: BATH.water, transparent: true, opacity: 0.55,
    transmission: 0.6, side: THREE.DoubleSide,
  });

  /* ---------- 房间外壳 ---------- */
  // 地面
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mFloor);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0, 0);
  floor.receiveShadow = true;
  group.add(floor);

  // 天花
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, D), mCeiling);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.set(0, H, 0);
  group.add(ceil);

  // 后墙（z = -D/2）与两侧墙
  const back = new THREE.Mesh(new THREE.PlaneGeometry(W, H), mWallTile);
  back.position.set(0, H / 2, -D / 2);
  back.receiveShadow = true;
  group.add(back);
  // 后墙碰撞：原来只有两侧和前墙，后墙是空的，玩家能直接走出地图
  addBox(-W / 2 - 0.5, W / 2 + 0.5, -D / 2 - 0.5, -D / 2);

  for (const side of [-1, 1]) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(D, H), mSideTile);
    w.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
    w.position.set(side * W / 2, H / 2, 0);
    w.receiveShadow = true;
    group.add(w);
    addBox(side < 0 ? -W / 2 - 0.5 : W / 2, side < 0 ? -W / 2 : W / 2 + 0.5, -D / 2 - 0.5, D / 2 + 0.5);
  }

  // 前墙（进门那面，z = +D/2）——木门 + 一块乳胶漆
  const front = new THREE.Mesh(new THREE.PlaneGeometry(W, H), mCeiling);
  front.rotation.y = Math.PI;
  front.position.set(0, H / 2, D / 2);
  front.receiveShadow = true;
  group.add(front);
  addBox(-W / 2 - 0.5, W / 2 + 0.5, D / 2, D / 2 + 0.5);

  // 门：木色，带门框与把手
  const doorW = 0.72, doorH = 1.96;
  const doorFrame = new THREE.Mesh(
    new THREE.BoxGeometry(doorW + 0.09, doorH + 0.06, 0.03),
    mDark,
  );
  doorFrame.position.set(-0.30, doorH / 2 + 0.03, D / 2 - 0.015);
  group.add(doorFrame);
  const door = new THREE.Mesh(new THREE.BoxGeometry(doorW, doorH, 0.04), mWood);
  door.position.set(-0.30, doorH / 2, D / 2 - 0.035);
  group.add(door);
  // 门上的一道竖线：门框与门板的缝
  const doorSeam = new THREE.Mesh(new THREE.BoxGeometry(0.006, doorH * 0.9, 0.005), mDark);
  doorSeam.position.set(-0.30 + doorW * 0.30, doorH / 2, D / 2 - 0.058);
  group.add(doorSeam);
  const handle = new THREE.Mesh(new THREE.SphereGeometry(0.028, 12, 10), mChrome);
  handle.position.set(-0.30 - doorW / 2 + 0.09, 1.00, D / 2 - 0.075);
  group.add(handle);

  /* ---------- 浴缸（靠后墙，横贯整个宽度） ---------- */
  // 日式浴缸的特点：深、短、直壁，不是西式的椭圆。
  // 尺寸 1.5 × 0.55（深）× 0.72（高）—— 人可以坐着泡到肩。
  const TUB_W = 1.52;
  const TUB_D = 0.74;
  const TUB_H = 0.56;
  const tubZ = -D / 2 + TUB_D / 2 + 0.02;

  // 外壳
  const tubBody = new THREE.Mesh(
    new THREE.BoxGeometry(TUB_W, TUB_H, TUB_D),
    mPorcelain,
  );
  tubBody.position.set(0, TUB_H / 2, tubZ);
  tubBody.castShadow = true;
  tubBody.receiveShadow = true;
  group.add(tubBody);

  // 缸沿：一圈略高出的边，让它读起来是「有厚度」
  const rimGeo = new THREE.BoxGeometry(TUB_W + 0.06, 0.05, TUB_D + 0.06);
  const rim = new THREE.Mesh(rimGeo, mPorcelainDull);
  rim.position.set(0, TUB_H, tubZ);
  rim.castShadow = true;
  group.add(rim);

  // 内壁：一圈比外壳略小的盒子，颜色稍深，制造「凹陷」
  const tubInner = new THREE.Mesh(
    new THREE.BoxGeometry(TUB_W - 0.12, TUB_H - 0.10, TUB_D - 0.12),
    mPorcelainDull,
  );
  tubInner.position.set(0, TUB_H / 2 - 0.02, tubZ);
  group.add(tubInner);

  // 水面：一层半透明
  const waterSurface = new THREE.Mesh(
    new THREE.PlaneGeometry(TUB_W - 0.16, TUB_D - 0.16),
    mWater,
  );
  waterSurface.rotation.x = -Math.PI / 2;
  waterSurface.position.set(0, TUB_H - 0.17, tubZ);
  waterSurface.renderOrder = 2;
  group.add(waterSurface);

  addBox(-TUB_W / 2, TUB_W / 2, -D / 2 - 0.2, -D / 2 + TUB_D + 0.06);

  /* ---------- 浴帘（拉半边，给「有人住」的感觉） ---------- */
  const rodY = 1.92;
  const rod = new THREE.Mesh(
    new THREE.CylinderGeometry(0.014, 0.014, W - 0.06, 10),
    mChrome,
  );
  rod.rotation.z = Math.PI / 2;
  rod.position.set(0, rodY, tubZ + TUB_D / 2 + 0.10);
  group.add(rod);

  // 帘子用分段平面做出褶皱：一条竖直的正弦位移
  const curtainW = 0.95;
  const curtainH = 0.78;
  const curtainGeo = new THREE.PlaneGeometry(curtainW, curtainH, 20, 1);
  {
    const pos = curtainGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      // 褶皱：5 个波，振幅 2.5cm
      pos.setZ(i, Math.sin((x / curtainW) * Math.PI * 5 * 2) * 0.025);
    }
    pos.needsUpdate = true;
    curtainGeo.computeVertexNormals();
  }
  const curtain = new THREE.Mesh(curtainGeo, mCurtain);
  curtain.position.set(-W / 2 + curtainW / 2 + 0.04, rodY - curtainH / 2 - 0.02,
    tubZ + TUB_D / 2 + 0.10);
  curtain.castShadow = true;
  group.add(curtain);

  /* ---------- 洗面台（左侧墙） ---------- */
  const vanityW = 0.62;
  const vanityD = 0.44;
  const vanityH = 0.78;
  const vanityX = -W / 2 + vanityD / 2 + 0.02;
  const vanityZ = 0.30;

  // 柜体
  const vanity = new THREE.Mesh(
    new THREE.BoxGeometry(vanityD, vanityH - 0.10, vanityW),
    mPorcelainDull,
  );
  vanity.position.set(vanityX, (vanityH - 0.10) / 2, vanityZ);
  vanity.castShadow = true;
  group.add(vanity);

  // 台面
  const counter = new THREE.Mesh(
    new THREE.BoxGeometry(vanityD + 0.04, 0.06, vanityW + 0.04),
    mPorcelain,
  );
  counter.position.set(vanityX, vanityH, vanityZ);
  counter.castShadow = true;
  group.add(counter);

  // 台盆：一个内凹的盒子（用略小的深色盒叠在台面上）
  const basin = new THREE.Mesh(
    new THREE.BoxGeometry(vanityD * 0.62, 0.10, vanityW * 0.52),
    mPorcelainDull,
  );
  basin.position.set(vanityX, vanityH + 0.02, vanityZ);
  group.add(basin);
  const basinInner = new THREE.Mesh(
    new THREE.BoxGeometry(vanityD * 0.46, 0.07, vanityW * 0.38),
    pbrMaterial(MAT.PLASTER, { color: 0xd8dee0, roughness: 0.30 }),
  );
  basinInner.position.set(vanityX, vanityH + 0.035, vanityZ);
  group.add(basinInner);

  // 水龙头：L 形，两段圆柱
  const tapBase = new THREE.Mesh(
    new THREE.CylinderGeometry(0.018, 0.020, 0.13, 12),
    mChrome,
  );
  tapBase.position.set(vanityX - 0.02, vanityH + 0.10, vanityZ);
  group.add(tapBase);
  const tapArm = new THREE.Mesh(
    new THREE.CylinderGeometry(0.013, 0.013, 0.12, 10),
    mChrome,
  );
  tapArm.rotation.z = Math.PI / 2;
  tapArm.position.set(vanityX + 0.04, vanityH + 0.165, vanityZ);
  group.add(tapArm);
  const tapHandle = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.014, 0.014),
    mChrome,
  );
  tapHandle.position.set(vanityX - 0.02, vanityH + 0.175, vanityZ);
  group.add(tapHandle);

  addBox(-W / 2 - 0.2, -W / 2 + vanityD + 0.06, vanityZ - vanityW / 2 - 0.06, vanityZ + vanityW / 2 + 0.06);

  /* ---------- 镜子（洗面台上方） ---------- */
  const mirrorW = vanityW * 0.92;
  const mirrorH = 0.72;
  const mirrorFrame = new THREE.Mesh(
    new THREE.BoxGeometry(0.03, mirrorH + 0.05, mirrorW + 0.05),
    mPorcelainDull,
  );
  mirrorFrame.position.set(-W / 2 + 0.015, 1.52, vanityZ);
  group.add(mirrorFrame);
  const mirror = new THREE.Mesh(
    new THREE.PlaneGeometry(mirrorW, mirrorH),
    mMirror,
  );
  mirror.rotation.y = Math.PI / 2;
  mirror.position.set(-W / 2 + 0.032, 1.52, vanityZ);
  group.add(mirror);

  /* ---------- 镜前灯 ---------- */
  // 浴室唯一的光源之一。放在镜子上方，暖白，
  // 这样瓷砖的高光会集中在上半部，下半部落到阴影里。
  const lampY = 1.98;
  const lampBar = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.05, mirrorW * 0.86),
    mChrome,
  );
  lampBar.position.set(-W / 2 + 0.05, lampY, vanityZ);
  group.add(lampBar);
  const lampTube = new THREE.Mesh(
    new THREE.BoxGeometry(0.035, 0.035, mirrorW * 0.78),
    mLampGlow,
  );
  lampTube.position.set(-W / 2 + 0.075, lampY - 0.02, vanityZ);
  lampTube.userData.noOutline = true;
  group.add(lampTube);

  // 灯罩：一片贴在墙上的柔光，让灯泡不是裸的
  const shade = new THREE.Mesh(
    new THREE.PlaneGeometry(mirrorW * 0.9, 0.16),
    glowMat(0xfff4e0, 0.35),
  );
  shade.rotation.y = Math.PI / 2;
  shade.position.set(-W / 2 + 0.045, lampY + 0.02, vanityZ);
  shade.userData.noOutline = true;
  group.add(shade);

  /* ---------- 天花灯（主光） ---------- */
  const ceilLamp = new THREE.Mesh(
    new THREE.CylinderGeometry(0.14, 0.16, 0.06, 20),
    mLampGlow,
  );
  ceilLamp.position.set(0, H - 0.05, -0.1);
  ceilLamp.userData.noOutline = true;
  group.add(ceilLamp);
  const ceilRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.16, 0.012, 8, 24),
    mChrome,
  );
  ceilRing.rotation.x = Math.PI / 2;
  ceilRing.position.set(0, H - 0.05, -0.1);
  group.add(ceilRing);

  /* ---------- 小物件：让空间有「住人」的痕迹 ---------- */
  // 毛巾架（右侧墙）
  const towelBar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.010, 0.010, 0.52, 8),
    mChrome,
  );
  towelBar.rotation.x = Math.PI / 2;
  towelBar.position.set(W / 2 - 0.06, 1.28, 0.15);
  group.add(towelBar);
  for (const dz of [-0.20, 0.20]) {
    const bracket = new THREE.Mesh(
      new THREE.BoxGeometry(0.05, 0.02, 0.02),
      mChrome,
    );
    bracket.position.set(W / 2 - 0.035, 1.28, 0.15 + dz);
    group.add(bracket);
  }
  // 毛巾：一条带褶皱的布，垂在杆上
  const towelGeo = new THREE.PlaneGeometry(0.30, 0.44, 12, 1);
  {
    const pos = towelGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      pos.setZ(i, Math.sin((x / 0.30) * Math.PI * 6) * 0.012);
    }
    pos.needsUpdate = true;
    towelGeo.computeVertexNormals();
  }
  const towel = new THREE.Mesh(towelGeo, pbrMaterial(MAT.CLOTH, {
    color: 0xdce8ec, roughness: 0.90, side: THREE.DoubleSide,
  }));
  towel.rotation.y = -Math.PI / 2;
  towel.position.set(W / 2 - 0.09, 1.14, 0.05);
  group.add(towel);

  // 洗发水瓶（浴缸沿上），两个不同高度
  const bottleGeo = new THREE.CylinderGeometry(0.035, 0.032, 0.19, 12);
  const b1 = new THREE.Mesh(bottleGeo, pbrMaterial(MAT.PLASTER, {
    color: 0xd8e0e8, roughness: 0.35,
  }));
  b1.position.set(W / 2 - 0.22, TUB_H + 0.12, tubZ + TUB_D / 2 - 0.20);
  b1.castShadow = true;
  group.add(b1);
  const b2 = new THREE.Mesh(
    new THREE.CylinderGeometry(0.030, 0.028, 0.15, 12),
    pbrMaterial(MAT.PLASTER, { color: 0xc8b8a0, roughness: 0.40 }),
  );
  b2.position.set(W / 2 - 0.34, TUB_H + 0.10, tubZ + TUB_D / 2 - 0.22);
  b2.castShadow = true;
  group.add(b2);

  // 地漏：一块深色方板 + 十字格
  const drainPlate = new THREE.Mesh(
    new THREE.BoxGeometry(0.11, 0.008, 0.11),
    mDark,
  );
  drainPlate.position.set(0.30, 0.006, -0.35);
  group.add(drainPlate);
  for (let i = 0; i < 2; i++) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.004, 0.095), mChrome);
    bar.position.set(0.30, 0.011 + i * 0.004, -0.35);
    bar.rotation.y = i * Math.PI / 2;
    group.add(bar);
  }

  // 墙上的水渍：靠近浴缸的两角，证明「用了很久」
  const stainGeo = new THREE.PlaneGeometry(0.26, 0.6);
  const stainMat = new THREE.MeshBasicMaterial({
    color: 0xa8b8bc, transparent: true, opacity: 0.10,
    depthWrite: false, toneMapped: false,
  });
  for (const [x, z, ry] of [
    // 2.5cm 离墙（audit §1.2 的 2cm 线）：贴太近几米外就会和墙 z-fight
    [-W / 2 + 0.025, -D / 2 + 0.42, Math.PI / 2],
    [W / 2 - 0.025, -D / 2 + 0.42, -Math.PI / 2],
  ]) {
    const s = new THREE.Mesh(stainGeo, stainMat);
    s.rotation.y = ry;
    s.position.set(x, 1.35, z);
    s.userData.noOutline = true;
    group.add(s);
  }

  /* ---------- 分区 ---------- */
  // 坐标必须与 zones_v4 里 recv 的 x/z 对应（那边是房间局部坐标，
  // 以左下前角为原点；这边以房间中心为原点）。
  // 转换：x_local = recv_x - W/2，z_local = recv_z - D/2
  // 坐标必须与 zone_rir_v4.py 里该分区的 recv 逐一对上，
  // 否则「走到哪里听哪里的混响」就错位了。
  // 换算：local = recv - (W/2, ·, D/2)
  const zones = [
    {
      id: 'center',
      label: '中间',
      // recv (0.90, 1.55, 1.10) → local (0.00, ·, 0.00)
      position: [0.0, 0, 0.0],
      radius: 0.62,
      influence: 1.0,
    },
    {
      id: 'tub',
      label: '浴缸边',
      // recv (0.90, 1.55, 0.90) → local (0.00, ·, -0.20)
      position: [0.0, 0, -0.20],
      radius: 0.58,
      influence: 1.0,
    },
  ];

  const spawn = [0.0, 1.55, 0.62];
  const yaw = Math.PI;   // 面向 -Z，也就是朝向浴缸

  /* ---------- 动效 ---------- */
  // 水面极缓慢的起伏 + 灯光轻微呼吸。
  // 幅度必须非常小：浴室是一个静止的空间，任何明显的动都会破坏「小」。
  function update(time) {
    mWater.opacity = 0.52 + 0.04 * Math.sin(time * 0.9);
    const breathe = 1 + 0.012 * Math.sin(time * 0.6);
    mLampGlow.color.setHex(BATH.lampWarm).multiplyScalar(breathe);
  }

  /* ---------- 灯光 ---------- */
  // 浴室的光照特点：只有一个主光（天花灯）+ 一个镜前灯，
  // 都是暖白。小空间里光源少、衰减快，所以对比强烈。
  // 注意：applyLighting 里的 key/rim/bounce/accent 都是 DirectionalLight
  // （用 .target 定位），distance/decay 会被静默忽略。
  // 小空间靠「方向 + 强度 + 环境光」三层来搭，不靠点光源衰减。
  const lighting = {
    vignette: 0.36,
    env: 'bathroom-night',
    envIntensity: 0.55,
    exposure: 1.12,
    background: 0x1e2428,
    // 小空间的环境光不能给满：四面墙都是近距表面，ambient 一高
    // 整个盒子均匀发白。压到 0.9，让 key 的方向感立起来。
    ambient: { sky: 0xc8d8e2, ground: 0x6e7c86, intensity: 0.62 },
    // 主光：天花灯，从正上方稍偏后打下来
    key: {
      color: 0xfff4e0, intensity: 1.55,
      position: [0.1, H + 0.5, -0.4], target: [0, 0.3, 0.2],
    },
    // 镜前灯：从左后上方斜下来，给瓷砖一层釉面高光
    rim: {
      color: 0xfff0d8, intensity: 0.70,
      position: [-W / 2 - 0.4, 2.15, 0.30], target: [0.3, 0.8, -0.2],
    },
    // 地面反射：从下方极弱地补一层，避免浴缸底面全黑
    bounce: {
      color: 0xd8e8ec, intensity: 0.18,
      position: [0, -0.6, 0.4], target: [0, 1.2, -0.5],
    },
    winR: { color: 0xe8f4f8, intensity: 0.10 },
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
