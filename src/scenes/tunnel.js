import * as THREE from 'three';
import { PALETTE } from '../core/contract.js';
import {
  grainLayer, speckle, scratchLayer, dripLayer,
  makeBumpTexture, finishColorTexture, canvasTexture,
  toon, glowMat, instanced, createColliders,
} from './shared.js';
import { pbrMaterial, emissiveSurface, MAT } from './materials.js';

/* ============================================================
   地下通道 · 日系动画风室内
   断面：宽 8m(x ±4)，直墙到 2.7m，上方半圆拱顶升到 6.7m
   长度：z -23..23（46m），两端开口
   三个声区：隧道口(z 14) / 中段(z 0) / 深处(z -16)

   和教堂的区别在于「重复」：日光灯每 5.5m 一盏，墙上瓷砖等距，
   整条通道是同一种语言不停重复——这正是隧道听感的视觉对应物。
   ============================================================ */

const HALF_W = 4.0;        // 半宽
const SPRING_Y = 2.7;      // 拱脚高度（瓷砖与拱顶分界）
const APEX_Y = SPRING_Y + HALF_W;  // 拱顶 = 6.7m
const Z_NEAR = 23;         // 近端开口
const Z_FAR = -23;         // 远端开口
const LIGHT_Z = [];        // 灯具 z 坐标
for (let z = 19; z >= -19; z -= 5.5) LIGHT_Z.push(z);

// 隧道调色：冷灰混凝土 + 淡青瓷砖 + 钨丝灯暖点。
// 教堂靠暖光，隧道靠冷光里的一两点暖，这是两种空间最直观的颜色差。
const TUN = {
  // 底色比「真实地下」亮一档：动画里的隧道是冷而亮，不是真的暗。
  // 但也不能给近白（会和 toon 光照乘成纯白），留出提亮余量。
  concrete: 0xd6d4e2,
  concreteDark: 0xa8a5ba,
  tile: 0xdfeaee,
  tileDark: 0x8098a2,
  capRail: 0x5a6779,
  floor: 0x9a98a8,
  floorDark: 0x71707f,
  pipe: 0xa4acba,
  pipeRust: 0xb07c5c,
  light: 0xe8faf8,
  warm: 0xffcf9a,
  exitGlow: 0x63e0a8,
  water: 0x394054,
};

/* ---------------- 贴图 ---------------- */

// 开口外的光晕：不能用纯色板，一块 4×6.7 的全亮面在画面里占比太大，
// 会把亮部比例拉到 0.6，整个画面失去层次。改成中心亮、边缘落回雾色的径向渐变。
function makeOpeningGlow(size = 256, inner = 'rgba(232,242,250,1)', outer = 'rgba(70,66,94,1)') {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size * 0.42, 0, size / 2, size * 0.42, size * 0.62);
  g.addColorStop(0, inner);
  g.addColorStop(0.42, inner.replace(/,1\)$/, ',0.72)'));
  g.addColorStop(0.78, outer.replace(/,1\)$/, ',0.55)'));
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = canvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeConcreteTexture(size = 1024) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#d6d4e2';
  ctx.fillRect(0, 0, size, size);

  // 大块修补色差：混凝土从来不是一整片
  const patches = [
    ['rgba(184,182,198,0.32)', 0.16],
    ['rgba(224,222,236,0.30)', 0.22],
    ['rgba(166,162,182,0.24)', 0.12],
  ];
  let seed = 4242;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  patches.forEach(([color, alpha]) => {
    ctx.fillStyle = color;
    for (let i = 0; i < 14; i++) {
      const x = rnd() * size;
      const y = rnd() * size;
      const w = size * (0.08 + rnd() * 0.3);
      const h = size * (0.05 + rnd() * 0.22);
      ctx.globalAlpha = alpha * (0.5 + rnd() * 0.9);
      ctx.beginPath();
      ctx.ellipse(x, y, w / 2, h / 2, rnd() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
  });
  ctx.globalAlpha = 1;

  // 模板缝：现浇混凝土的分格痕迹
  ctx.strokeStyle = 'rgba(148,146,166,0.28)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 4; i++) {
    const x = (i + 0.5) * (size / 4);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }

  grainLayer(ctx, size, 0.052, 1.0);
  // speckle 圆点在掠射角下被拉成随机高度的竖条（46m 视线方向的极端
  // 各向异性采样），四轮实测截图排除了贴图过滤/bump/水渍后确认是它。
  // 混凝土的「脏」感由 grainLayer 的逐像素噪声 + 修补色差承担。
  // 竖向水渍与划痕同理不进贴图。
  return canvasTexture(cv);
}

// 纯砖缝结构图：只给 makeBumpTexture 用。
// 颜色贴图里的水渍（dripLayer）、颗粒（grainLayer）、径向高光都不能进
// bump——它们求梯度后就是满墙竖条纹（第二次截图实测）。bump 只该有
// 砖与缝的高低差，与教堂的 makeStoneStructureCanvas 同一思路。
function makeTileStructureCanvas(size = 1024, cell = 128) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff';      // 砖面 = 高
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#404040';      // 缝 = 低
  const cols = Math.round(size / cell);
  const g = 6;
  for (let row = 0; row < cols; row++) {
    for (let col = 0; col < cols; col++) {
      ctx.fillRect(col * cell, row * cell, cell, g);                    // 横缝
      ctx.fillRect(col * cell, row * cell, g, cell);                    // 竖缝
    }
  }
  // 每块砖中心极轻的凸起（径向渐变），让法线有弧度而不是平面
  for (let row = 0; row < cols; row++) {
    for (let col = 0; col < cols; col++) {
      const cx = col * cell + cell / 2, cy = row * cell + cell / 2;
      const grd = ctx.createRadialGradient(cx, cy, cell * 0.1, cx, cy, cell * 0.7);
      grd.addColorStop(0, 'rgba(255,255,255,0.25)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grd;
      ctx.fillRect(col * cell, row * cell, cell, cell);
    }
  }
  return cv;
}

// 混凝土纯结构图：模板缝 + 大块修补色差的高低差，无水渍无颗粒。
// 颜色贴图里 dripLayer 的 22 条竖向水渍进 bump 后，掠射角下就是
// 满墙的竖亮条——隧道的摩尔纹两段根因之一（另一段是瓷砖高光带，已改）。
function makeConcreteStructureCanvas(size = 1024) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#e8e6ee';
  ctx.fillRect(0, 0, size, size);
  // 大块修补凹凸
  let seed = 4242;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let i = 0; i < 14; i++) {
    const x = rnd() * size, y = rnd() * size;
    const w = size * (0.08 + rnd() * 0.3), h = size * (0.05 + rnd() * 0.22);
    const grd = ctx.createRadialGradient(x, y, 0, x, y, Math.max(w, h) / 2);
    grd.addColorStop(0, 'rgba(120,118,138,0.30)');
    grd.addColorStop(1, 'rgba(120,118,138,0)');
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.ellipse(x, y, w / 2, h / 2, rnd() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  // 模板缝
  ctx.strokeStyle = 'rgba(90,88,108,0.55)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    const x = (i + 0.5) * (size / 4);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }
  return cv;
 }

function makeTileTexture(size = 1024, cell = 128) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  // 瓷砖缝底色。缝和砖的对比度不能拉满：掠射角下每条缝被压缩成
  // 亚像素线，对比度越高摩尔纹越凶。把缝压浅（原来 #63788a 对 226 的砖
  // 差 60+ 灰阶），配合 canvasTexture 的 anisotropy=16 才压得住。
  ctx.fillStyle = '#74848f';
  ctx.fillRect(0, 0, size, size);

  const cols = Math.round(size / cell);
  for (let row = 0; row < cols; row++) {
    for (let col = 0; col < cols; col++) {
      // 每块砖明度微差，否则整面墙像贴了同一张图。
      // 砖色压到 196-220：隧道 ambient 2.50 很高，砖色再亮整墙就顶到白。
      const v = 196 + ((row * 13 + col * 29 + 7) % 9) * 3;
      ctx.fillStyle = `rgb(${v - 16},${v - 2},${v + 6})`;
      const g = 6; // 缝隙宽度
      ctx.fillRect(col * cell + g, row * cell + g, cell - g * 2, cell - g * 2);

      // 砖面高光：径向柔光斑，居中。不能用左上→右下的方向性渐变——
      // 1024 张贴图 ×36 次重复，每块砖一条斜亮线就是 288 条周期性亮线，
      // 掠射角 mipmap 下互相干涉成竖向摩尔纹（实测截图验证过）。
      // 径向柔斑没有方向性，放大糊化后只是轻微的明度起伏，不出纹。
      const cx = col * cell + cell / 2, cy = row * cell + cell / 2;
      const grd = ctx.createRadialGradient(cx, cy, cell * 0.08, cx, cy, cell * 0.62);
      grd.addColorStop(0, 'rgba(255,255,255,0.16)');
      grd.addColorStop(0.55, 'rgba(255,255,255,0.04)');
      grd.addColorStop(1, 'rgba(64,86,100,0.18)');
      ctx.fillStyle = grd;
      ctx.fillRect(col * cell + g, row * cell + g, cell - g * 2, cell - g * 2);

      // 个别砖有缺口/污渍
      const mark = (row * 31 + col * 17) % 23;
      if (mark === 0) {
        ctx.fillStyle = 'rgba(118,106,92,0.26)';
        ctx.fillRect(col * cell + g + cell * 0.55, row * cell + g + cell * 0.1, cell * 0.3, cell * 0.5);
      } else if (mark === 7) {
        ctx.strokeStyle = 'rgba(150,148,160,0.5)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(col * cell + cell * 0.3, row * cell + cell * 0.2);
        ctx.lineTo(col * cell + cell * 0.55, row * cell + cell * 0.62);
        ctx.lineTo(col * cell + cell * 0.44, row * cell + cell * 0.9);
        ctx.stroke();
      }
    }
  }
  grainLayer(ctx, size, 0.020, 1.0);
  return canvasTexture(cv);
}

function makeFloorTexture(size = 1024) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#9a98a8';
  ctx.fillRect(0, 0, size, size);

  let seed = 1717;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  // 沥青/水磨石的不规则色块
  for (let i = 0; i < 70; i++) {
    const x = rnd() * size, y = rnd() * size;
    const r = size * (0.02 + rnd() * 0.09);
    ctx.fillStyle = `rgba(${100 + rnd() * 40 | 0},${98 + rnd() * 38 | 0},${112 + rnd() * 40 | 0},0.30)`;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * (0.5 + rnd()), rnd() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  // 伸缩缝：把地面切成 2m 见方的格子
  ctx.strokeStyle = 'rgba(98,96,114,0.60)';
  ctx.lineWidth = 4;
  for (let i = 0; i <= 2; i++) {
    const p = i * (size / 2);
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
  }
  // 缝两边加一条亮边，制造凹槽的体积
  ctx.strokeStyle = 'rgba(212,210,228,0.24)';
  ctx.lineWidth = 1.5;
  for (let i = 0; i <= 2; i++) {
    const p = i * (size / 2) + 4;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
  }

  grainLayer(ctx, size, 0.048, 1.0);
  speckle(ctx, size, 3000, 'rgba(96,94,110,0.22)', 5533);
  speckle(ctx, size, 1200, 'rgba(206,204,218,0.18)', 7744);
  return canvasTexture(cv);
}

// 地面光斑：日光灯在湿地面上的一团椭圆光。
// 每盏灯配一块，比真的做点光源便宜得多，视觉上就是隧道的呼吸感来源。
function makePoolTexture(size = 256) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(240,252,250,0.72)');
  g.addColorStop(0.30, 'rgba(214,242,242,0.42)');
  g.addColorStop(0.62, 'rgba(172,214,222,0.16)');
  g.addColorStop(1, 'rgba(150,190,200,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = canvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ---------------- 几何 ---------------- */

// 沿 z 方向挤出的拱形内表面（含侧墙 + 拱顶），UV 用世界尺度，方便统一贴图密度
function buildBarrel(halfW, springY, z0, z1, wallSegs = 6, archSegs = 26) {
  const positions = [];
  const uvs = [];
  const indices = [];

  // 断面轮廓：从地面左墙脚 → 左墙顶 → 拱顶 → 右墙顶 → 地面右墙脚
  const profile = [];
  for (let i = 0; i <= wallSegs; i++) {
    profile.push([-halfW, (springY * i) / wallSegs]);       // 左墙
  }
  for (let i = 1; i <= archSegs; i++) {
    const a = Math.PI - (Math.PI * i) / archSegs;
    profile.push([Math.cos(a) * halfW, springY + Math.sin(a) * halfW]);
  }
  for (let i = 1; i <= wallSegs; i++) {
    profile.push([halfW, springY - (springY * i) / wallSegs]); // 右墙
  }

  // 累积弧长做 u
  const us = [0];
  for (let i = 1; i < profile.length; i++) {
    const dx = profile[i][0] - profile[i - 1][0];
    const dy = profile[i][1] - profile[i - 1][1];
    us.push(us[i - 1] + Math.hypot(dx, dy));
  }
  const totalU = us[us.length - 1];

  const rows = 2;
  for (let r = 0; r < rows; r++) {
    const z = z0 + ((z1 - z0) * r) / (rows - 1);
    for (let i = 0; i < profile.length; i++) {
      positions.push(profile[i][0], profile[i][1], z);
      // UV 用世界尺度（米），不归一化：归一化会让贴图沿拱周长只铺一张，
      // 而在 z 方向铺 46 张，两个方向的纹理密度差 10 倍以上，看上去像被拉长。
      uvs.push(us[i], z);
    }
  }
  const N = profile.length;
  // 断面轮廓从「左墙脚」沿左墙向上、过拱顶、再沿右墙落到「右墙脚」，
  // 也就是顺时针方向（从 +z 看向 -z 时）。要让法线朝内（朝走廊中心），
  // 三角面必须按反方向绕：a, b, c 的叉积才对得上。
  for (let i = 0; i < N - 1; i++) {
    const a = i, b = i + 1, c = N + i, d = N + i + 1;
    indices.push(a, b, c, b, d, c);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // 用 DoubleSide 兜底：拱顶内表面在贴图与绕序之外还依赖观察方向，
  // 单面渲染一旦绕序反了整块拱顶就会消失（这次已经踩过一次）。
  geo.userData.doubleSide = true;
  return geo;
}

// 拱顶的肋：一圈凸出的拱架，把长隧道切成有节奏的段落
function buildRib(halfW, springY, depth = 0.16, thickness = 0.22, segs = 26) {
  const shape = new THREE.Shape();
  const inner = [];
  for (let i = 0; i <= segs; i++) {
    const a = Math.PI - (Math.PI * i) / segs;
    inner.push([Math.cos(a) * halfW, springY + Math.sin(a) * halfW]);
  }
  shape.moveTo(inner[0][0], inner[0][1]);
  for (const p of inner) shape.lineTo(p[0], p[1]);
  for (let i = inner.length - 1; i >= 0; i--) {
    const p = inner[i];
    const dx = p[0], dy = p[1] - springY;
    const l = Math.hypot(dx, dy) || 1;
    shape.lineTo(p[0] + (dx / l) * thickness, p[1] + (dy / l) * thickness);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 6 });
  geo.translate(0, 0, -depth / 2);
  return geo;
}

// 端盖：把「侧墙 + 拱顶」的断面封成一个实心面，用来堵住隧道两端。
// 轮廓和 buildBarrel 完全一致，这样端盖边缘和拱顶严丝合缝。
function buildBarrelEnd(halfW, springY, wallSegs = 6, archSegs = 26) {
  const shape = new THREE.Shape();
  shape.moveTo(-halfW, 0);
  shape.lineTo(-halfW, springY);
  for (let i = 1; i <= archSegs; i++) {
    const a = Math.PI - (Math.PI * i) / archSegs;
    shape.lineTo(Math.cos(a) * halfW, springY + Math.sin(a) * halfW);
  }
  shape.lineTo(halfW, springY);
  shape.lineTo(halfW, 0);
  shape.closePath();
  return new THREE.ShapeGeometry(shape, 1);
}

/* ============================================================ */

export function buildTunnel() {
  const group = new THREE.Group();
  group.name = 'tunnel';
  const collider = createColliders();
  const addBox = (minX, maxX, minZ, maxZ) => collider.add(minX, maxX, minZ, maxZ);

  /* ---------- 贴图 ---------- */
  const concreteTex = makeConcreteTexture(1024);
  const vaultTex = concreteTex.clone();
  vaultTex.repeat.set(1 / 3.2, 1 / 3.2);   // UV 是世界米，3.2m 铺一张
  vaultTex.needsUpdate = true;

  const tileTex = makeTileTexture(1024, 128);
  const wallTileTex = tileTex.clone();
  // 墙面是 PlaneGeometry(46, 2.7)，UV 是 0..1，所以 repeat 要用「墙宽 / 一张图覆盖的米数」。
  // 一张图 8×8 块 16cm 砖 = 1.28m；46/1.28 ≈ 36，2.7/1.28 ≈ 2.1。
  //
  // repeat 必须取整数（36 × 2）：非整数 repeat 让平铺接缝两侧的砖相位
  // 漂移半个砖，远处密集砖缝互相干涉，掠射角下就是截图里那片竖向
  // 摩尔纹。取整后单块砖尺寸微变（1.28→1.278），肉眼不可见，纹路消失。
  const wallW = Z_NEAR - Z_FAR;
  wallTileTex.repeat.set(36, 2);
  wallTileTex.needsUpdate = true;

  const floorTex = makeFloorTexture(1024);
  // PlaneGeometry 的 UV 是 0..1，repeat 是「整块面铺几张」。
  // 地板想要 4m 一组伸缩缝，所以 repeat = 尺寸 / 4。
  floorTex.repeat.set((HALF_W * 2) / 4, (Z_NEAR - Z_FAR) / 4);
  floorTex.needsUpdate = true;

  const concreteBump = makeBumpTexture(makeConcreteStructureCanvas(1024), 1.9);
  concreteBump.repeat.set(1 / 3.2, 1 / 3.2);
  concreteBump.needsUpdate = true;
  // bump 必须从「只有砌块结构」的图生成，不能从带水渍/颗粒的颜色贴图
  // （audit §2.5，教堂同款坑）：颜色贴图里 dripLayer 的竖向水渍和颗粒
  // 噪点求梯度后放大成满墙竖亮条——第二次截图里的摩尔纹就是它，
  // 不是贴图过滤也不是几何细分。结构图 = 纯砖缝网格，无水渍无颗粒。
  const tileStruct = makeTileStructureCanvas(1024, 128);
  const tileBump = makeBumpTexture(tileStruct, 1.5);
  tileBump.repeat.copy(wallTileTex.repeat);
  tileBump.needsUpdate = true;
  const floorBump = makeBumpTexture(floorTex.image, 1.1);
  floorBump.repeat.copy(floorTex.repeat);
  floorBump.needsUpdate = true;

  const poolTex = makePoolTexture(256);

  /* ---------- 材质（PBR） ---------- */
  // 隧道和教堂的材质语言完全不同：教堂是「粗糙 + 高吸收」（石头吃掉光），
  // 隧道是「光滑 + 高反射」（釉面瓷砖、金属管、湿地面）。
  // 在 PBR 里这个差别就是 roughness 的差别，不需要换材质类型。
  const mConcrete = pbrMaterial(MAT.CONCRETE, {
    color: 0xffffff, map: concreteTex, normalMap: concreteBump,
    normalScale: new THREE.Vector2(0.55, 0.55),
  });
  const mVault = pbrMaterial(MAT.CONCRETE, {
    color: 0xffffff, map: vaultTex, normalMap: concreteBump,
    normalScale: new THREE.Vector2(0.50, 0.50),
    side: THREE.DoubleSide,
  });
  // 瓷砖：釉面，roughness 0.14 + clearcoat。这是隧道里最"亮"的表面，
  // 也是地面上那些光斑的主要反射来源。
  const mTile = pbrMaterial(MAT.TILE, {
    color: 0xffffff, map: wallTileTex, normalMap: tileBump,
    normalScale: new THREE.Vector2(0.40, 0.40),
  });
  const mFloor = pbrMaterial(MAT.CONCRETE, {
    // 地板 albedo 压到 0x8a8898：原色 #9a98a8 × ambient 2.50 + additive
    // 光斑叠出来是 167 的亮度均值（截图实测），水磨石应该更沉。
    color: 0x8a8898, map: floorTex, normalMap: floorBump,
    normalScale: new THREE.Vector2(0.35, 0.35),
    envMapIntensity: 0.25,
  });
  const mFloorDark = pbrMaterial(MAT.CONCRETE, { color: 0x6a6878 });
  const mRail = pbrMaterial(MAT.IRON, { color: 0x5a6672 });
  const mRib = pbrMaterial(MAT.CONCRETE, {
    color: 0xc0bccc, map: vaultTex, normalMap: concreteBump,
    normalScale: new THREE.Vector2(0.45, 0.45),
  });
  const mPipe = pbrMaterial(MAT.METAL_PIPE, { color: 0xa8b0c0 });
  const mPipeRust = pbrMaterial(MAT.RUST, { color: 0xa87a58 });
  const mDark = pbrMaterial(MAT.IRON, { color: 0x44424e });
  const mLampBody = pbrMaterial(MAT.IRON, { color: 0xc8d0dc });
  const mLampGlow = emissiveSurface(TUN.light);
  const mPool = new THREE.MeshBasicMaterial({
    map: poolTex, transparent: true, depthWrite: false,
    blending: THREE.AdditiveBlending, toneMapped: false,
  });
  // 水：真玻璃态材质。transmission 让它透出底下的地面，
  // envMap 给它反射瓷砖和灯。
  const mWater = pbrMaterial(MAT.WATER, {
    color: TUN.water, transparent: true, opacity: 1, side: THREE.DoubleSide,
  });
  // 出口标识：降到 bloom 阈值下（0.92）并去透明——MeshBasic 纯色 +
  // transparent 在运动中与 bloom 阈值互相越过，产生像素级闪烁。
  // 改成不透明 + 稍暗的绿，bloom 不再抓它，稳定且依然醒目。
  const mExit = new THREE.MeshBasicMaterial({ color: 0x4cc08a, toneMapped: false });

  /* ---------- 地面 ---------- */
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(HALF_W * 2, Z_NEAR - Z_FAR), mFloor);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0, (Z_NEAR + Z_FAR) / 2);
  floor.receiveShadow = true;
  group.add(floor);

  // 排水沟：沿中线偏右一条深色凹槽，走位时给一个纵向参考
  const drain = new THREE.Mesh(new THREE.PlaneGeometry(0.34, Z_NEAR - Z_FAR), mFloorDark);
  drain.rotation.x = -Math.PI / 2;
  drain.position.set(1.9, 0.020, (Z_NEAR + Z_FAR) / 2);   // 2cm
  drain.receiveShadow = true;
  group.add(drain);

  /* ---------- 侧墙（瓷砖墙裙） ---------- */
  for (const side of [-1, 1]) {
    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(Z_NEAR - Z_FAR, SPRING_Y),
      mTile,
    );
    wall.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
    // 内移 2cm：拱壳 buildBarrel 的墙段与这面瓷砖墙在 x=±HALF_W 完全共面，
    // 深度打架的图案就是满墙随视角变化的竖条纹（六轮截图排查的最终根因，
    // 与贴图无关）。2cm 也正好是 audit §1.2 的贴面偏移下限。
    wall.position.set(side * (HALF_W - 0.02), SPRING_Y / 2, (Z_NEAR + Z_FAR) / 2);
    wall.receiveShadow = true;
    group.add(wall);
    // 墙裙压顶：一条实心横条，瓷砖到此为止。没有它瓷砖和混凝土是硬切，
    // 视觉上会像两张图贴在一起。
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, Z_NEAR - Z_FAR), mRail);
    rail.position.set(side * (HALF_W - 0.05), SPRING_Y, (Z_NEAR + Z_FAR) / 2);
    rail.receiveShadow = true;
    group.add(rail);

    addBox(side < 0 ? -HALF_W - 0.6 : HALF_W, side < 0 ? -HALF_W : HALF_W + 0.6, Z_FAR - 1, Z_NEAR + 1);
  }

  // 踢脚线：地面与墙面交界处压暗，补一点假的接触阴影
  for (const side of [-1, 1]) {
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.14, Z_NEAR - Z_FAR), mFloorDark);
    skirt.position.set(side * (HALF_W - 0.03), 0.07, (Z_NEAR + Z_FAR) / 2);
    group.add(skirt);
  }

  /* ---------- 拱顶 ---------- */
  const barrel = new THREE.Mesh(buildBarrel(HALF_W, SPRING_Y, Z_FAR, Z_NEAR), mVault);
  barrel.receiveShadow = true;
  group.add(barrel);

  // 拱架：每 5.5m 一圈，和灯具对齐，把 46m 切成 8 段有节奏的「间」
  const ribZs = [];
  for (let z = 22; z >= -22; z -= 5.5) ribZs.push(z);
  // 半径必须比拱顶内表面小一点，否则会和拱顶完全重合、被剔除掉
  // （第一版就是这样，8 圈拱架一个都看不见）。
  const ribGeo = buildRib(HALF_W - 0.14, SPRING_Y, 0.22, 0.16, 26);
  const ribs = instanced(ribGeo, mRib, ribZs.length, (d, i) => {
    d.position.set(0, 0, ribZs[i]);
  });
  group.add(ribs);

  /* ---------- 日光灯 ---------- */
  const lampGroup = new THREE.Group();
  const lampBodyGeo = new THREE.BoxGeometry(0.18, 0.1, 1.5);
  const lampTubeGeo = new THREE.BoxGeometry(0.13, 0.09, 1.36);
  for (let i = 0; i < LIGHT_Z.length; i++) {
    const z = LIGHT_Z[i];
    const hanger = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.5, 0.03), mDark);
    hanger.position.set(0, APEX_Y - 0.25, z);
    lampGroup.add(hanger);

    const body = new THREE.Mesh(lampBodyGeo, mLampBody);
    body.position.set(0, APEX_Y - 0.54, z);
    lampGroup.add(body);

    const tube = new THREE.Mesh(lampTubeGeo, mLampGlow);
    tube.position.set(0, APEX_Y - 0.60, z);
    tube.userData.noOutline = true;
    lampGroup.add(tube);

    // 灯管外的一圈柔光：专用灯晕贴图（横长椭圆径向渐变），不能用
    // poolTex（地面光斑贴图）——从侧面看 halo 就是方块亮斑。透明度
    // 0.7→0.4：过亮的 additive 面片在运动中会产生像素级闪烁。
    const haloCv = document.createElement('canvas');
    haloCv.width = 128; haloCv.height = 64;
    const haloCtx = haloCv.getContext('2d');
    const hg = haloCtx.createRadialGradient(64, 32, 2, 64, 32, 62);
    hg.addColorStop(0, 'rgba(240,252,250,0.55)');
    hg.addColorStop(0.35, 'rgba(214,242,242,0.22)');
    hg.addColorStop(1, 'rgba(150,190,200,0)');
    haloCtx.fillStyle = hg;
    haloCtx.fillRect(0, 0, 128, 64);
    const haloTex = new THREE.CanvasTexture(haloCv);
    haloTex.colorSpace = THREE.SRGBColorSpace;
    const halo = new THREE.Mesh(
      new THREE.PlaneGeometry(2.6, 3.4),
      new THREE.MeshBasicMaterial({
        map: haloTex, transparent: true, depthWrite: false,
        blending: THREE.AdditiveBlending, toneMapped: false, opacity: 0.4,
      }),
    );
    halo.position.set(0, APEX_Y - 0.62, z);
    halo.userData.noOutline = true;
    halo.renderOrder = 3;
    lampGroup.add(halo);

    // 地面光斑
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(8.2, 9.6), mPool);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(0, 0.026, z);   // 2.6cm
    pool.userData.noOutline = true;
    pool.renderOrder = 2;
    group.add(pool);
  }
  group.add(lampGroup);

  /* ---------- 管线 ---------- */
  // 两根主管沿左墙走，一根电缆管沿右墙。管线和瓷砖是隧道里最好的尺度参照。
  const pipeGeo = new THREE.CylinderGeometry(0.09, 0.09, Z_NEAR - Z_FAR, 10, 1, true);
  pipeGeo.rotateX(Math.PI / 2);
  for (const [x, y, mat] of [
    [-HALF_W + 0.3, SPRING_Y + 0.42, mPipe],
    [-HALF_W + 0.3, SPRING_Y + 0.68, mPipeRust],
    [HALF_W - 0.3, SPRING_Y + 0.55, mPipe],
  ]) {
    const pipe = new THREE.Mesh(pipeGeo, mat);
    pipe.position.set(x, y, (Z_NEAR + Z_FAR) / 2);
    pipe.receiveShadow = true;
    group.add(pipe);
  }
  // 管卡：每隔 5.5m 一个，和拱架、灯具同一节奏
  const clampGeo = new THREE.BoxGeometry(0.06, 0.5, 0.14);
  const clamps = instanced(clampGeo, mDark, ribZs.length * 2, (d, i) => {
    const side = i < ribZs.length ? -1 : 1;
    const z = ribZs[i % ribZs.length];
    d.position.set(side * (HALF_W - 0.3), SPRING_Y + 0.55, z);
  });
  group.add(clamps);

  /* ---------- 地面水洼 ---------- */
  // 4 处积水，位置错开，走位时脚下会亮一下
  const puddles = [
    [-1.4, 0.028, 12.5, 3.4, 2.2],
    [1.1, 0.028, 2.0, 2.6, 3.8],
    [-0.7, 0.028, -8.5, 4.0, 2.6],
    [1.6, 0.028, -17.0, 2.8, 3.0],
  ];
  for (const [x, y, z, w, h] of puddles) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mWater);
    p.rotation.x = -Math.PI / 2;
    p.position.set(x, y, z);
    p.userData.noOutline = true;
    p.renderOrder = 1;
    group.add(p);
    // 水洼边缘的湿痕：比水面大一圈、更暗，让水洼不是浮在地面上的一块色
    const edge = new THREE.Mesh(
      new THREE.PlaneGeometry(w + 0.7, h + 0.7),
      new THREE.MeshBasicMaterial({ color: 0x5f5f74, transparent: true, opacity: 0.24, depthWrite: false }),
    );
    edge.rotation.x = -Math.PI / 2;
    edge.position.set(x, y - 0.010, z);   // 湿痕压在水面下 1cm
    edge.userData.noOutline = true;
    group.add(edge);
  }

  /* ---------- 排水井盖 ---------- */
  const grateGeo = new THREE.BoxGeometry(0.5, 0.03, 0.5);
  const grateMat = pbrMaterial(MAT.IRON, { color: 0x5a5868 });
  for (const z of [8, -3, -13]) {
    const g = new THREE.Mesh(grateGeo, grateMat);
    g.position.set(1.9, 0.034, z);
    group.add(g);
  }

  /* ---------- 两端 ---------- */
  // 近端：开口朝外，外面是亮的。用渐变而不是纯色板，
  // 否则一块全亮的矩形会把亮部像素占比推到 0.6，画面没有层次。
  const nearGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(HALF_W * 2, APEX_Y),
    new THREE.MeshBasicMaterial({
      map: makeOpeningGlow(256, 'rgba(236,244,252,1)', 'rgba(58,54,82,1)'),
      transparent: true, depthWrite: false, toneMapped: false,
    }),
  );
  nearGlow.position.set(0, APEX_Y / 2, Z_NEAR - 0.02);
  nearGlow.rotation.y = Math.PI;
  nearGlow.userData.noOutline = true;
  group.add(nearGlow);

  // 远端：用一整面拱形端墙封住断面，而不是一块矩形板。
  // 矩形板比拱断面小，四周会露出一圈天空，看上去像「通道断在半空」。
  const farWall = new THREE.Mesh(buildBarrelEnd(HALF_W, SPRING_Y), mRib);
  farWall.position.set(0, 0, Z_FAR + 0.04);
  farWall.rotation.y = Math.PI;
  group.add(farWall);

  // 端墙中央的一块暗面：远处没有灯，只有一点冷光和出口标识。
  // 用竖向渐变（上暗下微亮）代替平涂色块——平涂在屏幕上就是一块
  // 分辨率级别的死色，和瓷砖/混凝土的纹理放一起特别假。
  const farCv = document.createElement('canvas');
  farCv.width = 2; farCv.height = 256;
  const farCtx = farCv.getContext('2d');
  const fg = farCtx.createLinearGradient(0, 0, 0, 256);
  fg.addColorStop(0, '#232838');
  fg.addColorStop(0.55, '#2c3244');
  fg.addColorStop(1, '#3a4258');
  farCtx.fillStyle = fg;
  farCtx.fillRect(0, 0, 2, 256);
  const farTex = new THREE.CanvasTexture(farCv);
  farTex.colorSpace = THREE.SRGBColorSpace;
  const farGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(HALF_W * 1.1, APEX_Y * 0.46),
    new THREE.MeshBasicMaterial({ map: farTex, toneMapped: false }),
  );
  farGlow.position.set(0, APEX_Y * 0.24, Z_FAR + 0.12);
  farGlow.userData.noOutline = true;
  group.add(farGlow);

  const exitSign = new THREE.Mesh(new THREE.PlaneGeometry(0.66, 0.26), mExit);
  exitSign.position.set(0, 2.9, Z_FAR + 0.12);
  exitSign.userData.noOutline = true;
  group.add(exitSign);
  const exitFrame = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.36, 0.06), mDark);
  exitFrame.position.set(0, 2.9, Z_FAR + 0.09);
  group.add(exitFrame);

  // 两端封墙的碰撞，但不封住通路（走廊尽头能走到开口处）
  addBox(-HALF_W, HALF_W, Z_FAR - 1.2, Z_FAR - 0.1);
  addBox(-HALF_W, HALF_W, Z_NEAR + 0.1, Z_NEAR + 1.2);
  // 两侧拱壳轴向碰撞兜底：原来只挡下半墙（SPRING_Y 以下的 x=±HALF_W），
  // 玩家沿对角线走向角落时能从拱壳方向绕出。整个断面全部封住。
  addBox(-HALF_W - 0.6, -HALF_W, Z_FAR - 1, Z_NEAR + 1);
  addBox(HALF_W, HALF_W + 0.6, Z_FAR - 1, Z_NEAR + 1);

  /* ---------- 悬挂标牌 ---------- */
  // 一块印着出口方向的牌子，中段和入口各一块
  const signMat = pbrMaterial(MAT.IRON, { color: 0x3e6f8e, emissive: 0x0e1a22, emissiveIntensity: 1 });
  const signPoleGeo = new THREE.BoxGeometry(0.04, 0.8, 0.04);
  for (const z of [13.5, -1.5]) {
    for (const sx of [-0.34, 0.34]) {
      const pole = new THREE.Mesh(signPoleGeo, mDark);
      pole.position.set(sx, APEX_Y - 1.5, z);
      group.add(pole);
    }
    const board = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.42, 0.04), signMat);
    board.position.set(0, APEX_Y - 1.95, z);
    board.rotation.y = z > 0 ? Math.PI : 0;
    group.add(board);
    // 牌子上的浅色字条（不写字，只做一条亮带）
    const strip = new THREE.Mesh(
      new THREE.PlaneGeometry(0.56, 0.07),
      new THREE.MeshBasicMaterial({ color: 0xdfeaf2, toneMapped: false }),
    );
    strip.position.set(0, APEX_Y - 1.95, z + (z > 0 ? -0.025 : 0.025));
    strip.rotation.y = z > 0 ? Math.PI : 0;
    strip.userData.noOutline = true;
    group.add(strip);
  }

  /* ---------- 两侧的检修门 ---------- */
  const doorMat = pbrMaterial(MAT.IRON, { color: 0x5d6b78, emissive: 0x0a1014, emissiveIntensity: 1 });
  for (const [side, z] of [[-1, 5.5], [1, -9]]) {
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.9, 0.94), mRail);
    frame.position.set(side * (HALF_W - 0.02), 0.95, z);
    group.add(frame);
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.74, 0.8), doorMat);
    door.position.set(side * (HALF_W - 0.06), 0.95, z);
    group.add(door);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 6), mPipe);
    knob.position.set(side * (HALF_W - 0.11), 0.98, z + 0.28);
    group.add(knob);
  }

  /* ---------- 分区 ---------- */
  const zones = [
    { id: 'entrance', label: '隧道口', position: [0, 0, 14], radius: 5, influence: 0.9 },
    { id: 'middle', label: '中段', position: [0, 0, 0], radius: 7, influence: 1 },
    { id: 'deep', label: '深处', position: [0, 0, -16], radius: 7, influence: 1.15 },
  ];

  /* ---------- 光柱（灯具向下的短锥） ---------- */
  // 隧道的灯是垂直向下的，单张竖直面片会侧看变成一条线，
  // 所以每盏灯放两片，绕竖直轴转 90 度，从任何水平方向看都有面。
  const shafts = [];
  for (const z of LIGHT_Z) {
    for (const rot of [0, Math.PI / 2]) {
      shafts.push({
        position: [0, APEX_Y - 0.62, z],
        target: [rot === 0 ? 0.001 : 0, 0, z + (rot === 0 ? 0 : 0.001)],
        color: 0xdaf2f0,
        width: 1.9,
        opacity: 0.032,
      });
    }
  }

  /* ---------- 动效：灯光轻微频闪 + 水面波动 ---------- */
  function update(time) {
    // 老式日光灯有不稳定的闪烁，频率很低，不能用正的 sin——会出现明显呼吸
    const flicker = 1
      + 0.035 * Math.sin(time * 7.3)
      + 0.02 * Math.sin(time * 23.7 + 1.1)
      + (Math.sin(time * 0.7) > 0.97 ? -0.16 : 0); // 偶尔一下明显跳闪
    mLampGlow.color.setHex(TUN.light).multiplyScalar(flicker);
    mPool.opacity = 0.52 * flicker; // additive 光斑压低：0.86 时叠上高 ambient 冲白地板
    mWater.opacity = 0.66 + 0.06 * Math.sin(time * 1.3);
  }

  const spawn = [0, 1.62, 19.5];
  const yaw = Math.PI; // 面向 -Z，也就是走向深处

  // 灯光方案：隧道没有室外光，全靠灯具。但完全按物理来会很暗——
  // 动画里的地下通道从来不是真的暗，是「冷而亮」。所以天光给得比真实高。
  const lighting = {
    env: 'tunnel-night',
    envIntensity: 0.85,
    exposure: 1.25,
    background: 0x241f38,
    // 雾很淡：隧道里真正的纵深感来自「灯具向远处收缩成一条线」，
    // 不来自雾。雾给浓了会把 46 米压成一片灰，所有拱架和瓷砖都糊掉。
    fog: { color: 0x2e2946, density: 0.0058 },
    ambient: { sky: 0xd2e2f8, ground: 0x5e5880, intensity: 2.50 },
    key: { color: 0xeefcfb, intensity: 1.36, position: [0, APEX_Y - 0.6, 6], target: [0, 0, -4] },
    rim: { color: 0xffd8ac, intensity: 0.76, position: [0, 3.4, Z_FAR + 0.4], target: [0, 1.2, 0] },
    bounce: { color: 0x8fb0cc, intensity: 0.38, position: [2.6, 0.4, 10], target: [0, 1, 3] },
    // 主光是纵向的（沿隧道轴），横向补光压到 0.1 线以下，
    // 不然两侧墙的亮度梯度会和主光方向打架
    winR: { color: 0xd8e8fa, intensity: 0.10 },
  };

  return { group, colliders: collider.list, zones, spawn, yaw, shafts, update, lighting };
}
