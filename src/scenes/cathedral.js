import * as THREE from 'three';
import { PALETTE } from '../core/contract.js';
import { boxWithUV, boxUVBySize, instanced } from './shared.js';
import { pbrMaterial, emissiveSurface, MAT } from './materials.js';

/* ============================================================
   大教堂 · 日系动画风室内
   总体：宽 14m(x -7..7) 长 34m(z -16..18) 墙高 10.5m
   中殿净宽 6.8m(x ±3.4)，两侧走廊各 3.4m
   ============================================================ */

const HALL_X = 6.8;        // 侧墙内表面
const WALL_T = 0.2;        // 侧墙厚
const WALL_H = 10.5;       // 墙高
const Z_FRONT = -15.7;     // 入口墙内表面
const Z_BACK = 17.7;       // 祭坛墙内表面
const NAVE_X = 3.4;        // 中殿半宽（柱列线）
const AISLE_CEIL = 9.0;    // 侧廊顶棚高度
const ARCADE_SPRING = 6.0; // 连拱起拱高度
const ARCADE_APEX = 7.4;
const VAULT_SPRING = 7.4;  // 中殿拱顶起拱
const VAULT_APEX = 10.1;
const COL_Z = [-11, -7, -3, 1, 5, 9, 13];      // 柱子 z（每 4m）
const WIN_Z = [-6, 3, 12];                        // 侧窗 z（与光柱出射位置对齐）
const PEW_Z = Array.from({ length: 8 }, (_, i) => -7 + i * 2.2); // 长椅排
const SANCTUARY_Z = 13.55;                      // 祭坛台前缘

// 彩窗用色（金/青来自调色板，蓝/粉为同族补充色）
const GLASS = {
  blue: 0x5b86c9,
  deep: 0x3f5fa8,
  cyan: PALETTE.window,
  pink: 0xe7a8bd,
  gold: PALETTE.gold,
  glow: 0xfff6e2,
};

/* ---------------- 程序化贴图 ---------------- */

// 统一的程序化颗粒层。没有它，平涂色块在 toon 光下就是塑料。
// 用确定性伪随机（不用 Math.random），保证每次构建纹理一致、不会闪烁。
function grainLayer(ctx, size, amount, scale) {
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  // 频率必须随尺寸缩放，并且周期整除 size，否则：
  //  - 512 的贴图放大到 2048 后周期数翻 4 倍，变成高频干涉纹
  //  - 周期不整除尺寸时，平铺接缝处会跳变
  // 用「每张贴图固定 N 个周期」把这两点一起解决。
  const cyclesX = 9;   // 横向 9 个周期，整除 512/1024/2048
  const cyclesY = 7;
  const kx = (Math.PI * 2 * cyclesX) / size;
  const ky = (Math.PI * 2 * cyclesY) / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 两档频率叠加：粗颗粒（低频干涉）+ 细颗粒（逐像素噪声）
      const coarse = Math.sin(x * kx + Math.sin(y * ky * 0.78) * 3.1) * Math.sin(y * ky);
      const n = (rnd() - 0.5) * amount + coarse * amount * 0.42;
      const i = (y * size + x) * 4;
      d[i] += n * 255;
      d[i + 1] += n * 255;
      d[i + 2] += n * 255 * (scale || 1);
    }
  }
  ctx.putImageData(img, 0, 0);
}

// 细密的风化点，让石头有"用了几百年"的脏感
function speckle(ctx, size, count, color) {
  let seed = 90210;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  ctx.fillStyle = color;
  for (let i = 0; i < count; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const r = 0.6 + rnd() * 1.8;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

// 柔光面板：中心亮、向边缘衰减。用来做门外的光、彩窗的溢出光。
// 纯色面板在画面里占的像素太多会把整个画面的亮部比例拉崩。
function makeSoftGlow(size = 256, inner = 'rgba(255,252,244,1)', outer = 'rgba(214,222,240,1)') {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size * 0.44, 0, size / 2, size * 0.44, size * 0.66);
  g.addColorStop(0, inner);
  g.addColorStop(0.40, inner.replace(/,1\)$/, ',0.80)'));
  g.addColorStop(0.76, outer.replace(/,1\)$/, ',0.40)'));
  g.addColorStop(1, outer.replace(/,1\)$/, ',0.02)'));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// 专供 bump 贴图的结构底图：只有砌块轮廓和灰缝，没有颗粒。
// 从带颗粒的颜色贴图直接求梯度，会把逐像素噪点放大成波纹（掠射角下是
// 肉眼可见的一层层条纹，侧墙那片就是）。法线贴图只表达几何高低差。
function makeStoneStructureCanvas(size = 1024, cell = 256) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);
  for (let row = 0; row < size / cell; row++) {
    const off = (row % 2) * cell * 0.5;
    for (let col = -1; col <= size / cell; col++) {
      const x = col * cell + off;
      const y = row * cell;
      // 每块石头略高一点（亮），灰缝处低（暗）
      ctx.fillStyle = '#8e8e8e';
      ctx.fillRect(x + 5, y + 5, cell - 10, cell - 10);
      // 石块中心微凸：中心最亮，边缘回落，模拟磨圆的顶面
      const g = ctx.createRadialGradient(x + cell / 2, y + cell / 2, cell * 0.06,
                                         x + cell / 2, y + cell / 2, cell * 0.52);
      g.addColorStop(0, 'rgba(255,255,255,0.30)');
      g.addColorStop(0.7, 'rgba(255,255,255,0.04)');
      g.addColorStop(1, 'rgba(0,0,0,0.16)');
      ctx.fillStyle = g;
      ctx.fillRect(x + 5, y + 5, cell - 10, cell - 10);
    }
  }
  // 灰缝：深色凹槽
  ctx.strokeStyle = '#5a5a5a';
  ctx.lineWidth = 7;
  for (let i = 0; i <= size / cell; i++) {
    const p = i * cell;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
  }
  return cv;
}

function makeStoneTexture() {
  // 2048 而不是 512：实测贴图密度 512px/6m = 85 px/m，而 1440 宽的屏幕在
  // 2 米处是 334 px/m，欠采样 3.9 倍——近处看墙只能从不到 0.3 个纹素里取色，
  // 无论怎么调 bump 和对比度都补不回来，因为细节不在贴图里。
  // 2048px/3m = 683 px/m，配合下面的 repeat 刚好覆盖屏幕密度。
  const size = 2048, cell = 512;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  // 底色用中明度灰紫（不是近白）。贴图会和材质的 color 相乘，
  // 贴图太白 → 乘积回到近白 → 受光即饱和成纯白。留出提亮余量。
  ctx.fillStyle = '#cbc5d2';
  ctx.fillRect(0, 0, size, size);
  // 错缝砌块，每块色值略有差别 + 烘焙 AO
  //
  // 这一步是「塑料感」的真正解药。日系 toon 渲染的贴图里，明暗是**画死的**，
  // 不是引擎算的——因为 4 阶量化会把引擎算出的微妙过渡全部毁掉。
  // 每块石头：上缘亮（迎光面）、下缘暗（积灰和自阴影）、右缘暗（侧向转折），
  // 中心再叠一层极淡的径向渐变。这样光照系数乘上去时，一个色块就变成了
  // 「有厚度、有缝隙、有年头」的石头。
  for (let row = 0; row < 4; row++) {
    const off = (row % 2) * cell * 0.5;
    for (let col = -1; col < 5; col++) {
      const x = col * cell + off;
      const y = row * cell;
      const v = 196 + ((row * 7 + col * 13 + 4) % 6) * 5;
      ctx.fillStyle = `rgb(${v},${v - 4},${v - 12})`;
      ctx.fillRect(x + 6, y + 6, cell - 12, cell - 12);

      // 石块中心微凸：极淡的径向渐变，中心亮边缘沉
      const rad = ctx.createRadialGradient(
        x + cell / 2, y + cell * 0.42, cell * 0.08,
        x + cell / 2, y + cell / 2, cell * 0.56,
      );
      rad.addColorStop(0, 'rgba(255,252,255,0.12)');
      rad.addColorStop(0.55, 'rgba(255,255,255,0.02)');
      rad.addColorStop(1, 'rgba(58,50,72,0.16)');
      ctx.fillStyle = rad;
      ctx.fillRect(x + 6, y + 6, cell - 12, cell - 12);

      // 上缘迎光：一条 3px 的亮线
      ctx.fillStyle = 'rgba(255,250,244,0.26)';
      ctx.fillRect(x + 6, y + 6, cell - 12, 3);
      // 左缘也略亮
      ctx.fillStyle = 'rgba(255,250,244,0.14)';
      ctx.fillRect(x + 6, y + 6, 3, cell - 12);
      // 下缘积灰：从下往上衰减的暗带，比一条硬线自然
      const sh = ctx.createLinearGradient(0, y + cell - 34, 0, y + cell - 6);
      sh.addColorStop(0, 'rgba(52,44,66,0)');
      sh.addColorStop(1, 'rgba(52,44,66,0.30)');
      ctx.fillStyle = sh;
      ctx.fillRect(x + 6, y + cell - 34, cell - 12, 28);
      // 右缘转折：同样的软衰减
      const shR = ctx.createLinearGradient(x + cell - 34, 0, x + cell - 6, 0);
      shR.addColorStop(0, 'rgba(52,44,66,0)');
      shR.addColorStop(1, 'rgba(52,44,66,0.24)');
      ctx.fillStyle = shR;
      ctx.fillRect(x + cell - 34, y + 6, 28, cell - 12);
    }
  }
  // 灰缝：深色凹槽，两侧各加一条亮边做出「缝是凹的」
  ctx.strokeStyle = 'rgba(72,66,86,0.72)';
  ctx.lineWidth = 6;
  for (let i = 0; i <= 4; i++) {
    ctx.beginPath(); ctx.moveTo(i * cell, 0); ctx.lineTo(i * cell, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * cell); ctx.lineTo(size, i * cell); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(214,208,224,0.20)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 4; i++) {
    const p = i * cell + 5;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
  }

  // 整面墙的低频明暗：模拟几百年积下来的灰和水痕。
  // 这是「不干净」的来源，纯色墙永远显得假。
  const blotchRnd = (() => { let sd = 8899; return () => { sd = (sd * 1103515245 + 12345) & 0x7fffffff; return sd / 0x7fffffff; }; })();
  for (let i = 0; i < 26; i++) {
    const cx = blotchRnd() * size, cy = blotchRnd() * size;
    const r = size * (0.05 + blotchRnd() * 0.16);
    const dark = blotchRnd() < 0.62;
    const g2 = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    const a = 0.05 + blotchRnd() * 0.09;
    g2.addColorStop(0, dark ? `rgba(76,68,92,${a})` : `rgba(226,220,236,${a * 0.8})`);
    g2.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g2;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }

  // 关键：石材颗粒
  grainLayer(ctx, size, 0.062, 1.05);
  speckle(ctx, size, 1400, 'rgba(80,72,96,0.20)');
  speckle(ctx, size, 400, 'rgba(240,236,248,0.24)');

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// 由亮度生成法线贴图：凸起处偏亮的地方给一个朝外的法线。
// 这样墙面在掠射光下会显出石块的凹凸，而不是一块平板。
function makeBumpTexture(sourceCanvas, strength = 2.4) {
  const size = sourceCanvas.width;
  const src = sourceCanvas.getContext('2d').getImageData(0, 0, size, size).data;
  const out = document.createElement('canvas');
  out.width = out.height = size;
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const lum = (x, y) => {
    const xx = (x + size) % size;
    const yy = (y + size) % size;
    const i = (yy * size + xx) * 4;
    return (src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114) / 255;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (lum(x + 1, y) - lum(x - 1, y)) * strength;
      const dy = (lum(x, y + 1) - lum(x, y - 1)) * strength;
      // 归一化到 0..1，Z 分量固定朝外
      const len = Math.sqrt(dx * dx + dy * dy + 1);
      const i = (y * size + x) * 4;
      d[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      d[i + 1] = ((-dy / len) * 0.5 + 0.5) * 255;
      d[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(out);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

// 木纹：长椅、门、讲坛都靠它摆脱「一整块橙色盒子」。
// 关键是年轮线要有疏密变化，等距条纹一眼就假。
function makeWoodTexture(size = 1024) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#9a6b4a';
  ctx.fillRect(0, 0, size, size);

  // 年轮：一条条竖向的长弧，相位随 y 缓慢漂移
  for (let i = 0; i < 46; i++) {
    const baseX = (i / 46) * size + (i % 3) * 2.5;
    const dark = i % 2 === 0;
    ctx.strokeStyle = dark ? 'rgba(96,64,42,0.34)' : 'rgba(186,142,104,0.30)';
    ctx.lineWidth = dark ? 1.8 + (i % 4) * 0.7 : 1.2;
    ctx.beginPath();
    for (let y = 0; y <= size; y += 8) {
      // 两频叠加的漂移，避免年轮变成平行直线
      const drift = Math.sin(y * 0.019 + i * 1.7) * 7 + Math.sin(y * 0.006 + i * 0.5) * 13;
      const x = baseX + drift;
      if (y === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // 木节
  let seed = 6161;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let i = 0; i < 3; i++) {
    const kx = rnd() * size, ky = rnd() * size;
    for (let r = 3; r < 22; r += 2.6) {
      ctx.strokeStyle = `rgba(88,58,38,${0.30 - r * 0.008})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(kx, ky, r * 0.6, r, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  grainLayer(ctx, size, 0.038, 1.0);
  speckle(ctx, size, 340, 'rgba(88,58,38,0.16)');
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeFloorTexture() {
  // 地板石板一块 6.4m，整张贴图铺 12.8m。
  // 2048px 只有 160 px/m，低于验收线 167（audit §2.2），站近了石板缝发糊。
  // 4096px 每边 = 320 px/m。代价是显存 ×4（64MB），单场景可承受；
  // 颗粒层已经按整数周期缩放（见 shared.js grainLayer），大尺寸不会再出波纹。
  const size = 4096, cell = 2048;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ccc6d4';
  ctx.fillRect(0, 0, size, size);
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 2; col++) {
      const v = 204 + ((row * 5 + col * 11) % 4) * 4;
      ctx.fillStyle = `rgb(${v},${v - 3},${v - 11})`;
      ctx.fillRect(col * cell + 4, row * cell + 4, cell - 8, cell - 8);
    }
  }
  // 地板缝
  ctx.strokeStyle = 'rgba(126,118,138,0.58)';
  ctx.lineWidth = 5;
  for (let i = 0; i <= 2; i++) {
    ctx.beginPath(); ctx.moveTo(i * cell, 0); ctx.lineTo(i * cell, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * cell); ctx.lineTo(size, i * cell); ctx.stroke();
  }
  // 少量色斑
  ctx.fillStyle = 'rgba(138,130,150,0.20)';
  for (let i = 0; i < 90; i++) {
    const x = (i * 97) % size, y = (i * 151) % size;
    ctx.fillRect(x, y, 6, 6);
  }
  // 石板也有颗粒：磨光过但不是玻璃
  grainLayer(ctx, size, 0.046, 1.02);
  speckle(ctx, size, 420, 'rgba(112,106,124,0.16)');
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/* ---------------- 几何工具 ---------------- */

// 尖拱轮廓点：从左拱脚 (-hw) 经顶点到右拱脚 (+hw)
function archPoints(hw, springY, apexY, segs = 14) {
  const h = apexY - springY;
  const c = (h * h - hw * hw) / (2 * hw); // 圆心横向偏移
  const R = hw + c;
  const pts = [];
  const a0 = Math.PI, a1 = Math.atan2(h, -c);
  for (let i = 0; i <= segs; i++) {
    const a = a0 + (a1 - a0) * (i / segs);
    pts.push(new THREE.Vector2(c + Math.cos(a) * R, springY + Math.sin(a) * R));
  }
  const b0 = Math.atan2(h, c), b1 = 0;
  for (let i = 1; i <= segs; i++) {
    const a = b0 + (b1 - b0) * (i / segs);
    pts.push(new THREE.Vector2(-c + Math.cos(a) * R, springY + Math.sin(a) * R));
  }
  return pts;
}

// 尖拱带（拱券截面），厚度向上生长
function archBandShape(hw, springY, apexY, thickness, segs = 14) {
  const lower = archPoints(hw, springY, apexY, segs);
  const upper = archPoints(hw, springY + thickness, apexY + thickness, segs);
  const s = new THREE.Shape();
  s.moveTo(lower[0].x, lower[0].y);
  for (const p of lower) s.lineTo(p.x, p.y);
  for (let i = upper.length - 1; i >= 0; i--) s.lineTo(upper[i].x, upper[i].y);
  s.closePath();
  return s;
}

// 尖拱实心轮廓（用于窗玻璃、墙面开洞）
function archFillShape(hw, sill, springY, apexY, segs = 12) {
  const pts = archPoints(hw, springY, apexY, segs);
  const s = new THREE.Shape();
  s.moveTo(-hw, sill);
  s.lineTo(-hw, springY);
  for (const p of pts) s.lineTo(p.x, p.y);
  s.lineTo(hw, sill);
  s.closePath();
  return s;
}

// 尖拱高度采样（供对角肋用）
function archY(x, hw, springY, apexY) {
  const h = apexY - springY;
  const c = (h * h - hw * hw) / (2 * hw);
  const R = hw + c;
  const px = x < 0 ? c : -c;
  const dx = x - px;
  return springY + Math.sqrt(Math.max(0, R * R - dx * dx));
}

/* ---------------- 材质工具 ---------------- */

// Stained glass has to be the brightest thing in the room, or the whole interior
// has no light source and reads as flat. Basic material + a strong colour means
// it is unaffected by the (deliberately dim) interior lights, and the bloom pass
// in the grade chain picks it up.
// instanced 统一走 shared.js 的版本：它做了包围球重算（audit §1.1）。
// 本文件原先有一份漏掉 computeBoundingSphere 的副本——相机一转，
// 一整批柱子/窗棂被视锥剔除整体消失，就是「黑块闪烁」的根因之一。

/* ============================================================ */

// 真实贴图（ambientCG CC0）与程序化贴图的混合方案。
//
// 为什么两者都要：
// - 真实 PBR 贴图有程序化噪声给不了的东西：几百年的风化、不规则的块石
//   边缘、真实的积灰分布。这些是「像不像石头」的核心。
// - 但纯粹贴一张写实图，在 toon 光照下会显得脏、发灰——写实贴图的高频
//   细节和 4 阶量化冲突。
// 做法：用真实贴图当底层，再用程序化层往上叠「toon 化」的处理
// （提饱和、压暗角落、把 AO 乘进颜色）。
const REAL_TEX = {
  stoneColor: 'tex/stone-color.jpg',
  stoneNormal: 'tex/stone-normal.jpg',
  stoneAO: 'tex/stone-ao.jpg',
};

let realTexturesPromise = null;
function loadRealTextures() {
  if (realTexturesPromise) return realTexturesPromise;
  const loader = new THREE.TextureLoader();
  const load = (url, srgb) => new Promise((resolve) => {
    loader.load(
      url,
      (tex) => {
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = 8;
        if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
        resolve(tex);
      },
      undefined,
      () => resolve(null), // 加载失败就返回 null，走程序化贴图兜底
    );
  });
  realTexturesPromise = Promise.all([
    load(REAL_TEX.stoneColor, true),
    load(REAL_TEX.stoneNormal, false),
    load(REAL_TEX.stoneAO, false),
  ]).then(([color, normal, ao]) => ({ color, normal, ao }));
  return realTexturesPromise;
}

export function buildCathedral() {
  const group = new THREE.Group();
  group.name = 'cathedral';
  const colliders = [];
  const flames = [];
  const addBox = (minX, maxX, minZ, maxZ) => colliders.push({ minX, maxX, minZ, maxZ });

  // ---------- 贴图 ----------
  const stoneTex = makeStoneTexture();
  const wallTex = stoneTex.clone();
  wallTex.repeat.set(1 / 3, 1 / 3);   // 2048px 铺 3 米 = 683 px/m
  wallTex.needsUpdate = true;
  const floorTex = makeFloorTexture();
  floorTex.repeat.set(13.6 / 12.8, 33.4 / 12.8);  // 2048px 铺 12.8m
  floorTex.needsUpdate = true;
  const pathTex = floorTex.clone();
  pathTex.repeat.set(2.6 / 12.8, 29.3 / 12.8);
  pathTex.needsUpdate = true;

  // 由贴图直接生成凹凸图，让石块在掠射光下有体积
  // bump 从「结构图」生成，不是从颜色贴图。颜色贴图里有颗粒层的逐像素
  // 噪点，求梯度后会被放大成一层波纹，掠射角下是一圈圈条纹。
  // 法线贴图只该表达砌块的高低差，颗粒属于反照率。
  const stoneStruct = makeStoneStructureCanvas(1024, 256);
  const stoneBump = makeBumpTexture(stoneStruct, 1.6);
  stoneBump.repeat.copy(wallTex.repeat);
  stoneBump.needsUpdate = true;
  const floorBump = makeBumpTexture(floorTex.image, 0.55);
  floorBump.repeat.copy(floorTex.repeat);
  floorBump.needsUpdate = true;

  // ---------- 材质（PBR） ----------
  // 从 Toon 换到 MeshStandardMaterial：roughness 这个参数决定「像不像真材质」，
  // 而 Toon 材质根本没有它。数值表在 materials.js 里，这里只负责传贴图。
  //
  // bumpMap 只给墙面和地面（少量），调研里 101 个风格只有 4 个用它——
  // 高频手法是靠 roughness 变化和法线贴图，不是靠 bump。
  const mWall = pbrMaterial(MAT.STONE_WALL, {
    color: 0xffffff, map: wallTex, normalMap: stoneBump,
    normalScale: new THREE.Vector2(0.55, 0.55),
  });
  const mStone = pbrMaterial(MAT.STONE_TRIM, {
    color: 0xffffff, map: stoneTex, normalMap: stoneBump,
    normalScale: new THREE.Vector2(0.50, 0.50),
  });
  const mStoneSmall = pbrMaterial(MAT.STONE_TRIM, {
    color: 0xffffff, map: stoneTex, normalMap: stoneBump,
    normalScale: new THREE.Vector2(0.45, 0.45),
  });
  // 地板单独压暗：它面积最大、法线朝上，被环境光洗得最狠。
  // color 给 0xb0aac0 相当于乘一个中性灰，把地板从"一块纯白"拉回来。
  const mFloor = pbrMaterial(MAT.STONE_FLOOR, {
    color: 0xa09ab2, map: floorTex, normalMap: floorBump,
    normalScale: new THREE.Vector2(0.30, 0.30),
  });
  const mStoneDark = pbrMaterial(MAT.STONE_DARK, { color: 0x8e88a0 });
  const mMortar = pbrMaterial(MAT.STONE_DARK, { color: 0x8a849c });

  const woodTex = makeWoodTexture(1024);
  woodTex.repeat.set(1 / 1.1, 1 / 1.1);
  woodTex.needsUpdate = true;
  const woodBump = makeBumpTexture(woodTex.image, 0.7);
  woodBump.repeat.copy(woodTex.repeat);

  // 木头用 Physical（需要 clearcoat：抛光木头有一层薄漆的反射）
  const mWood = pbrMaterial(MAT.WOOD_PEW, {
    color: 0xffffff, map: woodTex, normalMap: woodBump,
    normalScale: new THREE.Vector2(0.35, 0.35),
  });
  const mWoodDark = pbrMaterial(MAT.WOOD_DARK, { color: 0x6a5648 });
  const mGold = pbrMaterial(MAT.GOLD, { color: 0xe0b45c });
  const mIron = pbrMaterial(MAT.IRON, { color: 0x5a5a68 });
  const mCloth = pbrMaterial(MAT.CLOTH, { color: 0x7a6480 });
  // 拱顶是抹灰面，不是石头：更亮的 albedo + 更高的 roughness
  // 拱顶必须带纹理。纯色材质在 PBR + 环境光下会烧成一片白，
  // 因为它没有 roughness 变化、没有法线扰动，光照结果完全均匀。
  const mVault = pbrMaterial(MAT.PLASTER, { color: 0xc2c6d2, map: stoneTex, normalMap: stoneBump, normalScale: new THREE.Vector2(0.3, 0.3) });
  const mCeil = pbrMaterial(MAT.PLASTER, { color: 0xb8bcc8, map: stoneTex, normalMap: stoneBump, normalScale: new THREE.Vector2(0.25, 0.25) });

  // 彩窗：真玻璃。transmission 让它透过去，envMap 给它环境反射，
  // 背后再放一块背光板当"外面的天空"。
  // 彩窗玻璃：用简单半透明，不用 transmission。
  //
  // 为什么放弃 transmission：它是物理透射，渲染时要先把整个场景抓成一张
  // 背景图，然后对每个透射面做折射采样。开销是普通材质的数倍，而且——
  // 关键——多个透射面互相重叠时（这里 3 个窗位 × 2 侧 = 6 片，都是
  // InstancedMesh）排序必然出错，走位时闪出黑块。
  //
  // 改用 transparent + 低 opacity：视觉上还是彩色的窗，但在背光板前面
  // 就是"发亮的彩色玻璃"，够用了。depthWrite: false 让它不写深度，
  // 否则会和背后的背光板抢 z。
  const mGlassSide = pbrMaterial(MAT.GLASS_WIN, {
    color: GLASS.cyan, opacity: 0.62, transparent: true,
    side: THREE.DoubleSide, depthWrite: false,
    transmission: 0, thickness: 0,
  });
  const mGlassBig = pbrMaterial(MAT.GLASS_WIN, {
    color: GLASS.blue, opacity: 0.68, transparent: true,
    side: THREE.DoubleSide, depthWrite: false,
    transmission: 0, thickness: 0,
  });
  const mGlow = emissiveSurface(0xffe9b0, { transparent: true, opacity: 0.95, depthWrite: false });
  const mBacklit = emissiveSurface(0xd9e2f2, { side: THREE.DoubleSide, depthWrite: false });
  const mFlame = emissiveSurface(0xffd98a);

  /* ---------- 地面 ---------- */
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(13.6, 33.4), mFloor);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0, 1.0);
  floor.receiveShadow = true;
  group.add(floor);

  const path = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 29.3),
    pbrMaterial(MAT.STONE_FLOOR, { color: 0xbfbac8, map: pathTex, normalMap: floorBump, normalScale: new THREE.Vector2(0.25, 0.25) }));
  path.rotation.x = -Math.PI / 2;
  path.position.set(0, 0.022, -1.05);   // 2.2cm：6mm 在几米外会 z-fighting
  path.receiveShadow = true;
  group.add(path);

  /* ---------- 侧墙（带尖拱高窗洞） ---------- */
  for (const side of [-1, 1]) {
    const sign = side < 0 ? 1 : -1;   // 形状 X = sign * 世界 z
    const shape = new THREE.Shape();
    const xa = sign * Z_FRONT, xb = sign * Z_BACK;
    const xMin = Math.min(xa, xb), xMax = Math.max(xa, xb);
    shape.moveTo(xMin, 0);
    shape.lineTo(xMax, 0);
    shape.lineTo(xMax, WALL_H);
    shape.lineTo(xMin, WALL_H);
    shape.closePath();
    for (const wz of WIN_Z) {
      const cx = sign * wz;
      const hole = new THREE.Path();
      hole.moveTo(cx - 1.1, 5.6);
      hole.lineTo(cx - 1.1, 7.4);
      for (const p of archPoints(1.1, 7.4, 8.6, 12)) hole.lineTo(cx + p.x, p.y);
      hole.lineTo(cx + 1.1, 5.6);
      hole.closePath();
      shape.holes.push(hole);
    }
    const wall = new THREE.Mesh(
      new THREE.ExtrudeGeometry(shape, { depth: WALL_T, bevelEnabled: false, curveSegments: 8 }),
      mWall,
    );
    wall.position.set(side * HALL_X, 0, 0);
    wall.rotation.y = side < 0 ? -Math.PI / 2 : Math.PI / 2;
    wall.receiveShadow = true;
    group.add(wall);
    addBox(side < 0 ? -HALL_X - WALL_T : HALL_X, side < 0 ? -HALL_X : HALL_X + WALL_T, -16, 18);
  }

  /* ---------- 前墙（门洞两侧 + 门楣） ---------- */
  const frontZ = -16;
  for (const side of [-1, 1]) {
    const panel = new THREE.Mesh(new THREE.BoxGeometry(5.5, WALL_H, 0.3), mWall);
    panel.position.set(side * 4.25, WALL_H / 2, frontZ + 0.15);
    panel.receiveShadow = true;
    group.add(panel);
    addBox(side < 0 ? -7 : 1.5, side < 0 ? -1.5 : 7, frontZ, Z_FRONT);
  }
  // 门洞本身也封上：门外的「世界」只是 8 米外的一块布景板（下方 outSky），
  // 角色穿过去就是虚空。门外永远是风景，不是可行走区域。
  addBox(-1.5, 1.5, frontZ - 0.4, Z_FRONT);
  const lintelShape = new THREE.Shape();
  lintelShape.moveTo(-1.5, 3.2);
  for (const p of archPoints(1.5, 3.2, 4.6, 12)) lintelShape.lineTo(p.x, p.y);
  lintelShape.lineTo(1.5, WALL_H);
  lintelShape.lineTo(-1.5, WALL_H);
  lintelShape.closePath();
  const lintel = new THREE.Mesh(
    new THREE.ExtrudeGeometry(lintelShape, { depth: 0.3, bevelEnabled: false }),
    mWall,
  );
  lintel.position.z = frontZ;
  lintel.receiveShadow = true;
  group.add(lintel);

  // 门洞外的世界：不是一块贴片，而是一段真的纵深。
  // 贴片不管怎么调色都解决不了问题——它离相机 2.2 米，在画面里占掉三分之一，
  // 而且没有透视变化，怎么调都是一块平白。改成在地面以下压暗 + 远处拱起的
  // 亮色地面 + 天空带，眼睛读到的是"外面有空间"，亮部占比自然回落到正常。
  const outside = new THREE.Group();
  // 门外的亮地面（比室内地面亮，形成明暗交界）
  const outFloor = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 12),
    new THREE.MeshBasicMaterial({ color: 0xb8c4d6, toneMapped: false }),
  );
  outFloor.rotation.x = -Math.PI / 2;
  outFloor.position.set(0, -0.02, frontZ - 6);
  outFloor.userData.noOutline = true;
  outside.add(outFloor);
  // 远处天空带：一条从暖白向冷蓝过渡的竖直渐变面，放在 8 米外
  const skyCv = document.createElement('canvas');
  skyCv.width = 8; skyCv.height = 128;
  const sctx = skyCv.getContext('2d');
  const sg = sctx.createLinearGradient(0, 0, 0, 128);
  sg.addColorStop(0, '#93a9cc');
  sg.addColorStop(0.55, '#c3cfe0');
  sg.addColorStop(1, '#dfe4ee');
  sctx.fillStyle = sg;
  sctx.fillRect(0, 0, 8, 128);
  const skyTex = new THREE.CanvasTexture(skyCv);
  skyTex.colorSpace = THREE.SRGBColorSpace;
  const outSky = new THREE.Mesh(
    new THREE.PlaneGeometry(14, 7),
    new THREE.MeshBasicMaterial({ map: skyTex, toneMapped: false }),
  );
  outSky.position.set(0, 3.2, frontZ - 8);
  outSky.userData.noOutline = true;
  outside.add(outSky);
  // 门框在室外一侧的阴影边：一条压暗的窄条，让门洞有厚度
  const outShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(3.4, 5.0),
    new THREE.MeshBasicMaterial({ color: 0x6a6478, transparent: true, opacity: 0.34, depthWrite: false }),
  );
  outShadow.position.set(0, 2.4, frontZ - 0.22);
  outShadow.userData.noOutline = true;
  outside.add(outShadow);
  group.add(outside);

  /* ---------- 双扇木门（向内敞开，留出通行口） ---------- */
  const doorArc = archPoints(1.5, 3.2, 4.6, 12);
  for (const side of [-1, 1]) {
    const leaf = new THREE.Group();
    const freeX = -side * 1.5;          // 自由边（门口中线）在局部的 x
    const off = -side * 1.5;            // 局部 = 世界 - 铰链位置
    const half = (side < 0 ? doorArc.filter((p) => p.x <= 0.001) : doorArc.filter((p) => p.x >= -0.001)).reverse();
    const s = new THREE.Shape();
    s.moveTo(0, 0);
    s.lineTo(freeX, 0);
    for (const p of half) s.lineTo(p.x + off, p.y);
    s.closePath();
    const panel = new THREE.Mesh(
      new THREE.ExtrudeGeometry(s, { depth: 0.1, bevelEnabled: false }),
      mWood,
    );
    panel.castShadow = true;
    leaf.add(panel);
    // 门板分缝
    for (const y of [1.0, 2.1]) {
      const seam = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.07, 0.13), mWoodDark);
      seam.position.set(freeX / 2, y, 0.05);
      leaf.add(seam);
    }
    leaf.position.set(side * 1.5, 0, Z_FRONT - 0.05);
    leaf.rotation.y = side * 1.25;
    group.add(leaf);
    // 敞开的门扇占地
    addBox(side < 0 ? -1.56 : 0.96, side < 0 ? -0.96 : 1.56, -15.8, -14.26);
  }

  // 门框拱
  const doorFrame = new THREE.Mesh(
    new THREE.ExtrudeGeometry(archBandShape(1.5, 3.2, 4.6, 0.22, 12), { depth: 0.34, bevelEnabled: false }),
    mStone,
  );
  doorFrame.position.set(0, 0, Z_FRONT - 0.02);
  doorFrame.castShadow = true;
  group.add(doorFrame);

  /* ---------- 后墙（大彩窗洞） ---------- */
  const backShape = new THREE.Shape();
  backShape.moveTo(-7, 0);
  backShape.lineTo(7, 0);
  backShape.lineTo(7, WALL_H);
  backShape.lineTo(-7, WALL_H);
  backShape.closePath();
  const backHole = new THREE.Path();
  backHole.moveTo(-2.1, 3.0);
  backHole.lineTo(-2.1, 7.0);
  for (const p of archPoints(2.1, 7.0, 8.9, 14)) backHole.lineTo(p.x, p.y);
  backHole.lineTo(2.1, 3.0);
  backHole.closePath();
  backShape.holes.push(backHole);
  const backWall = new THREE.Mesh(
    new THREE.ExtrudeGeometry(backShape, { depth: 0.3, bevelEnabled: false, curveSegments: 10 }),
    mWall,
  );
  backWall.position.z = Z_BACK;
  backWall.receiveShadow = true;
  group.add(backWall);
  addBox(-7, 7, Z_BACK, 18);

  /* ---------- 后墙大彩窗 ---------- */
  const bigGlass = new THREE.Mesh(
    new THREE.ShapeGeometry(archFillShape(2.1, 3.0, 7.0, 8.9, 14)),
    mGlassBig,
  );
  bigGlass.position.z = Z_BACK - 0.04;
  bigGlass.userData.noOutline = true;
  group.add(bigGlass);

  const bigBack = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 6.2), mBacklit);
  bigBack.position.set(0, 5.9, Z_BACK + 0.24);
  bigBack.userData.noOutline = true;
  group.add(bigBack);

  // 圆花窗
  const rosette = new THREE.Mesh(new THREE.CircleGeometry(1.15, 24), pbrMaterial(MAT.GLASS_WIN, { color: GLASS.gold, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide, transmission: 0 }));
  rosette.position.set(0, 5.95, Z_BACK - 0.03);
  rosette.userData.noOutline = true;
  group.add(rosette);

  const petalGeo = new THREE.CircleGeometry(0.42, 12);
  const petals = instanced(petalGeo, pbrMaterial(MAT.GLASS_WIN, { color: GLASS.pink, transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide, transmission: 0 }), 8, (d, i) => {
    const a = (i / 8) * Math.PI * 2;
    d.position.set(Math.cos(a) * 1.75, 5.95 + Math.sin(a) * 1.75, Z_BACK - 0.03);
    d.rotation.z = a;
  }, { noOutline: true, castShadow: false });
  group.add(petals);

  // 石窗棂
  const winBar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 5.4, 0.14), mStone);
  winBar.position.set(0, 5.7, Z_BACK - 0.02);
  group.add(winBar);
  const winBand = new THREE.Mesh(
    new THREE.ExtrudeGeometry(archBandShape(2.1, 7.0, 8.9, 0.2, 14), { depth: 0.16, bevelEnabled: false }),
    mStone,
  );
  winBand.position.set(0, 0, Z_BACK - 0.02);
  group.add(winBand);

  /* ---------- 侧窗（尖拱 · 蓝青玻璃） ---------- */
  const sideGlassGeo = new THREE.ShapeGeometry(archFillShape(1.1, 5.6, 7.4, 8.6, 12));
  const sideGlass = instanced(sideGlassGeo, mGlassSide, WIN_Z.length * 2, (d, i) => {
    const side = i < WIN_Z.length ? -1 : 1;
    const wz = WIN_Z[i % WIN_Z.length];
    d.position.set(side * (HALL_X - 0.02), 0, wz);
    d.rotation.y = side < 0 ? -Math.PI / 2 : Math.PI / 2;
  }, { noOutline: true, castShadow: false });
  group.add(sideGlass);

  const sideBack = instanced(new THREE.PlaneGeometry(2.4, 3.2), mBacklit, WIN_Z.length * 2, (d, i) => {
    const side = i < WIN_Z.length ? -1 : 1;
    const wz = WIN_Z[i % WIN_Z.length];
    d.position.set(side * (HALL_X + 0.12), 7.1, wz);
    d.rotation.y = side < 0 ? -Math.PI / 2 : Math.PI / 2;
  }, { noOutline: true, castShadow: false });
  group.add(sideBack);

  // 竖棂 + 横档
  const mullion = instanced(new THREE.BoxGeometry(0.12, 3.0, 0.12), mStone, WIN_Z.length * 2, (d, i) => {
    const side = i < WIN_Z.length ? -1 : 1;
    d.position.set(side * (HALL_X - 0.06), 7.1, WIN_Z[i % WIN_Z.length]);
  });
  group.add(mullion);
  const transom = instanced(new THREE.BoxGeometry(0.12, 0.1, 2.0), mStone, WIN_Z.length * 6, (d, i) => {
    const side = i % 2 === 0 ? -1 : 1;
    const wz = WIN_Z[(i >> 1) % WIN_Z.length];
    const tier = Math.floor(i / (WIN_Z.length * 2));
    d.position.set(side * (HALL_X - 0.06), 5.9 + tier * 1.1, wz);
  });
  group.add(transom);

  // 窗台
  const sill = instanced(new THREE.BoxGeometry(0.3, 0.14, 2.5), mStoneDark, WIN_Z.length * 2, (d, i) => {
    const side = i < WIN_Z.length ? -1 : 1;
    d.position.set(side * (HALL_X - 0.1), 5.52, WIN_Z[i % WIN_Z.length]);
  });
  group.add(sill);

  /* ---------- 壁柱（扶壁感） ---------- */
  const pilasterZ = [-14.4, -12.0, -9.4, -3.6, -0.8, 0.8, 4.6, 7.8, 15.2];
  const pilaster = instanced(boxWithUV(0.28, WALL_H, 0.62, 3), mStoneSmall, pilasterZ.length * 2, (d, i) => {
    const side = i < pilasterZ.length ? -1 : 1;
    d.position.set(side * (HALL_X - 0.14), WALL_H / 2, pilasterZ[i % pilasterZ.length]);
  });
  pilaster.receiveShadow = true;
  group.add(pilaster);

  /* ---------- 柱子（柱座 / 八角柱身 / 柱头） ---------- */
  const baseGeo = new THREE.BoxGeometry(0.92, 0.36, 0.92);
  const shaftGeo = new THREE.CylinderGeometry(0.38, 0.42, 5.3, 8);
  const capGeo = new THREE.BoxGeometry(0.98, 0.34, 0.98);
  const placeCol = (d, i) => {
    const side = i < COL_Z.length ? -1 : 1;
    d.position.set(side * NAVE_X, 0, COL_Z[i % COL_Z.length]);
  };
  const colBase = instanced(baseGeo, mStoneDark, COL_Z.length * 2, (d, i) => { placeCol(d, i); d.position.y = 0.18; }, { castShadow: true });
  const colShaft = instanced(shaftGeo, mStone, COL_Z.length * 2, (d, i) => { placeCol(d, i); d.position.y = 0.36 + 2.65; }, { castShadow: true });
  const colCap = instanced(capGeo, mStone, COL_Z.length * 2, (d, i) => { placeCol(d, i); d.position.y = 6.0 - 0.17; }, { castShadow: true });
  group.add(colBase, colShaft, colCap);
  for (const side of [-1, 1]) {
    for (const cz of COL_Z) {
      addBox(side * NAVE_X - 0.5, side * NAVE_X + 0.5, cz - 0.5, cz + 0.5);
    }
  }

  /* ---------- 连拱（拱券） ---------- */
  const arcadeGeo = new THREE.ExtrudeGeometry(
    archBandShape(2.0, ARCADE_SPRING, ARCADE_APEX, 0.3, 12),
    { depth: 0.36, bevelEnabled: false },
  );
  const arcade = instanced(arcadeGeo, mStone, (COL_Z.length - 1) * 2, (d, i) => {
    const side = i < COL_Z.length - 1 ? -1 : 1;
    const bay = i % (COL_Z.length - 1);
    d.position.set(side * NAVE_X, 0, COL_Z[bay] + 2 - 0.18);
    d.rotation.y = side < 0 ? -Math.PI / 2 : Math.PI / 2;
  });
  group.add(arcade);

  /* ---------- 中殿拱顶（壳体 + 横向肋 + 脊肋 + 对角肋） ---------- */
  const vaultShell = new THREE.Mesh(
    new THREE.ExtrudeGeometry(
      archBandShape(NAVE_X, VAULT_SPRING, VAULT_APEX, 0.3, 16),
      { depth: Z_BACK - Z_FRONT + 0.6, bevelEnabled: false },
    ),
    mVault,
  );
  vaultShell.position.z = Z_FRONT - 0.3;
  vaultShell.receiveShadow = true;
  group.add(vaultShell);

  const ribGeo = new THREE.ExtrudeGeometry(
    archBandShape(NAVE_X, VAULT_SPRING - 0.28, VAULT_APEX - 0.28, 0.28, 16),
    { depth: 0.3, bevelEnabled: false },
  );
  const ribZ = [-14, ...COL_Z, 15.5];
  const ribs = instanced(ribGeo, mStone, ribZ.length, (d, i) => { d.position.set(0, 0, ribZ[i] - 0.15); });
  group.add(ribs);

  const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.32, Z_BACK - Z_FRONT), mStone);
  ridge.position.set(0, VAULT_APEX - 0.16, 1.0);
  group.add(ridge);

  // 对角肋（每个开间两根，在开间中心交叉）
  const diagPts = [];
  for (let i = 0; i <= 18; i++) {
    const t = i / 18;
    const x = -NAVE_X + NAVE_X * 2 * t;
    diagPts.push(new THREE.Vector3(x, archY(x, NAVE_X, VAULT_SPRING, VAULT_APEX) - 0.16, 4 * t));
  }
  const diagGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(diagPts), 26, 0.11, 6, false);
  const bays = COL_Z.length - 1;
  const diagA = instanced(diagGeo, mStone, bays, (d, i) => { d.position.set(0, 0, COL_Z[i]); });
  const diagB = instanced(diagGeo, mStone, bays, (d, i) => {
    d.position.set(0, 0, COL_Z[i + 1]);
    d.rotation.y = Math.PI;
  });
  group.add(diagA, diagB);

  /* ---------- 侧廊顶棚 ---------- */
  for (const side of [-1, 1]) {
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(3.4, Z_BACK - Z_FRONT + 0.4), mCeil);
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(side * 5.1, AISLE_CEIL, 1.0);
    ceil.receiveShadow = true;
    group.add(ceil);
  }

  /* ---------- 长椅（每排合并为一个 Group） ---------- */
  const seatGeo = new THREE.BoxGeometry(1.16, 0.09, 0.56);
  const backGeo = new THREE.BoxGeometry(1.16, 1.05, 0.07);
  for (const rz of PEW_Z) {
    const row = new THREE.Group();
    row.name = `pew-${rz.toFixed(1)}`;
    for (const side of [-1, 1]) {
      const bench = new THREE.Group();
      const seat = new THREE.Mesh(seatGeo, mWood);
      seat.position.set(side * 1.9, 0.47, rz);
      seat.castShadow = true;
      seat.receiveShadow = true;
      // 靠背用带纹理的木料，并在顶部加一条压边、中段加一条横线。
      // 一整块平面的背板在 toon 下就是一块色块，加两条线才有「椅子」的形状记忆。
      const back = new THREE.Mesh(backGeo, mWood);
      back.position.set(side * 1.9, 0.525, rz - 0.26);
      back.rotation.x = 0.09;
      back.castShadow = true;
      bench.add(seat, back);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.07, 0.12), mWoodDark);
      cap.position.set(side * 1.9, 1.05, rz - 0.30);
      cap.rotation.x = 0.09;
      bench.add(cap);

      const rail = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.05, 0.10), mWoodDark);
      rail.position.set(side * 1.9, 0.78, rz - 0.275);
      rail.rotation.x = 0.09;
      bench.add(rail);

      row.add(bench);
      addBox(side * 1.9 - 0.6, side * 1.9 + 0.6, rz - 0.32, rz + 0.3);
    }
    group.add(row);
  }

  /* ---------- 祭坛台（三级台阶）+ 祭坛桌 + 十字 + 蜡烛 ---------- */
  const stepDefs = [
    { h: 0.15, z0: SANCTUARY_Z, z1: Z_BACK },
    { h: 0.30, z0: SANCTUARY_Z + 0.2, z1: Z_BACK },
    { h: 0.45, z0: SANCTUARY_Z + 0.4, z1: Z_BACK },
  ];
  for (const s of stepDefs) {
    const depth = s.z1 - s.z0;
    const step = new THREE.Mesh(new THREE.BoxGeometry(6.8, s.h, depth), s.h === 0.45 ? mStone : mStoneDark);
    step.position.set(0, s.h / 2, s.z0 + depth / 2);
    step.castShadow = true;
    step.receiveShadow = true;
    group.add(step);
  }
  addBox(-3.4, 3.4, SANCTUARY_Z, Z_BACK);

  const mensa = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.86, 0.86), mStone);
  mensa.position.set(0, 0.88, 15.3);
  mensa.castShadow = true;
  mensa.receiveShadow = true;
  group.add(mensa);
  const mensaTop = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.14, 1.04), mStoneDark);
  mensaTop.position.set(0, 1.37, 15.3);
  mensaTop.castShadow = true;
  group.add(mensaTop);
  addBox(-1.0, 1.0, 14.87, 15.73);

  // 祭坛布
  const clothTop = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.05, 0.68), mCloth);
  clothTop.position.set(0, 1.46, 15.12);
  group.add(clothTop);
  const clothFront = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.82, 0.05), mCloth);
  clothFront.position.set(0, 1.0, 14.85);
  group.add(clothFront);

  // 金色十字
  const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.13, 2.5, 0.13), mGold);
  crossV.position.set(0, 1.7, 16.4);
  crossV.castShadow = true;
  const crossH = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.13, 0.13), mGold);
  crossH.position.set(0, 2.35, 16.4);
  crossH.castShadow = true;
  group.add(crossV, crossH);

  // 两根高烛
  const candleGeo = new THREE.CylinderGeometry(0.06, 0.065, 0.72, 10);
  const holderGeo = new THREE.CylinderGeometry(0.14, 0.17, 0.12, 10);
  const flameGeo = new THREE.ConeGeometry(0.07, 0.22, 8);
  for (const side of [-1, 1]) {
    const holder = new THREE.Mesh(holderGeo, mGold);
    holder.position.set(side * 0.72, 1.5, 15.0);
    holder.castShadow = true;
    const candle = new THREE.Mesh(candleGeo, mStone);
    candle.position.set(side * 0.72, 1.92, 15.0);
    candle.castShadow = true;
    const flame = new THREE.Mesh(flameGeo, mFlame);
    flame.position.set(side * 0.72, 2.37, 15.0);
    flame.userData.noOutline = true;
    flames.push(flame);
    group.add(holder, candle, flame);
  }

  /* ---------- 告解室 ---------- */
  const confBody = new THREE.BoxGeometry(1.1, 2.3, 1.7);
  const confRoof = new THREE.BoxGeometry(1.26, 0.22, 1.86);
  const confPanel = new THREE.BoxGeometry(0.06, 1.1, 0.86);
  for (const side of [-1, 1]) {
    for (const cz of [-6, 6]) {
      const body = new THREE.Mesh(confBody, mWood);
      body.position.set(side * 6.15, 1.15, cz);
      body.castShadow = true;
      body.receiveShadow = true;
      const roof = new THREE.Mesh(confRoof, mWoodDark);
      roof.position.set(side * 6.15, 2.41, cz);
      roof.castShadow = true;
      const panel = new THREE.Mesh(confPanel, mCloth);
      panel.position.set(side * 5.58, 1.3, cz);
      group.add(body, roof, panel);
      addBox(side * 5.58, side * 6.72, cz - 0.93, cz + 0.93);
    }
  }

  /* ---------- 侧廊长凳 ---------- */
  const aisleSeat = new THREE.BoxGeometry(0.5, 0.09, 1.9);
  const aisleBack = new THREE.BoxGeometry(0.07, 0.72, 1.9);
  for (const [side, bz] of [[-1, -2.5], [1, 2.5]]) {
    const seat = new THREE.Mesh(aisleSeat, mWood);
    seat.position.set(side * 6.25, 0.47, bz);
    seat.castShadow = true;
    const back = new THREE.Mesh(aisleBack, mWoodDark);
    back.position.set(side * 6.46, 0.36, bz);
    back.castShadow = true;
    group.add(seat, back);
    addBox(side * 6.0 - 0.28, side * 6.0 + 0.28, bz - 0.95, bz + 0.95);
  }

  /* ---------- 壁灯 ---------- */
  const sconceZ = [-12, -4, 4, 12];
  const bracket = instanced(new THREE.BoxGeometry(0.18, 0.5, 0.16), mWoodDark, sconceZ.length * 2, (d, i) => {
    const side = i < sconceZ.length ? -1 : 1;
    d.position.set(side * (HALL_X - 0.09), 3.4, sconceZ[i % sconceZ.length]);
  });
  const glow = instanced(new THREE.SphereGeometry(0.17, 10, 8), mGlow, sconceZ.length * 2, (d, i) => {
    const side = i < sconceZ.length ? -1 : 1;
    d.position.set(side * (HALL_X - 0.26), 3.52, sconceZ[i % sconceZ.length]);
  }, { noOutline: true, castShadow: false });
  group.add(bracket, glow);

  /* ---------- 区域 / 出生点 / 光柱 ---------- */
  const zones = [
    { id: 'entrance', label: '入口', position: [0, 0, -12], radius: 6, influence: 1 },
    { id: 'nave', label: '中殿', position: [0, 0, -1], radius: 8, influence: 1 },
    { id: 'side_aisle', label: '侧廊', position: [4.6, 0, 1.5], radius: 5.5, influence: 1 },
    { id: 'altar', label: '祭坛', position: [0, 0, 12], radius: 7, influence: 1 },
  ];
  const spawn = [0, 1.62, -13.5];
  const yaw = 0;

  // 灯光方案：教堂有室外光从高窗斜射进来，所以是暖主光 + 冷天光。
  // 与 tunnel.js 的 lighting 同结构，renderer.applyLighting 直接吃。
  //
  // 主光方向唯一（audit §3.2）：key/rim/windowLights 全部从左侧高窗一侧
  // 入射，背光的右半边靠环境光 + 地面反弹照亮。原来还有一盏从右侧
  // 打进侧廊的 accent（0.5），那是「第二个太阳」——影子方向自相矛盾。
  // 侧廊的亮度改用环境强度与反弹补，方向感不被破坏。
  //
  // 侧廊（x≈+5）因为侧墙挡光偏暗，靠 ambient 0.62→0.78、
  // bounce 0.34→0.46 补到「读得出白墙」的水平。
  const lighting = {
    // PBR 必须配环境光：metalness 高的表面没有 envMap 会变成黑塑料。
    // 'cathedral-day' 是冷天光 + 暖石反弹的 PMREM 预设（见 environment.js）。
    env: 'cathedral-day',
    envIntensity: 2.05,
    // ACES 曝光。教堂内部比室外暗，曝光要稍高一点。
    exposure: 1.02,
    background: PALETTE.sky,
    fog: { color: PALETTE.sky, density: 0.0075 },
    // toon 材质是 4 阶量化：光照系数低于 1 的台阶会让整面墙落在暗阶。
    // 提亮必须靠光照强度越过台阶，不能靠调高 baseColor（那会重新撞上纯白）。
    ambient: { sky: 0xa4bce0, ground: 0x9a8a76, intensity: 0.78 },
    key: { color: 0xfff0cc, intensity: 1.25, position: [-16, 9, -4.5], target: [-1, 0, 2] },
    rim: { color: 0xfff2d6, intensity: 0.45, position: [-19, 13, -6], target: [2, 1, 1] },
    bounce: { color: PALETTE.fill, intensity: 0.46, position: [8, 2, -12], target: [0, 0, 0] },
    // 背光侧补光压到 0.08（audit §3.2 的 0.1 线以下）
    winR: { color: 0xdae6ff, intensity: 0.08 },
    // accent 关闭：方向与主光矛盾（见上）
    accent: { color: 0xfff0d8, intensity: 0 },
    // 四盏窗光点光源，位置对应四个高窗的内侧（窗在 x=±6.8，高度约 7）。
    // 它们负责「光斑」——地面和近墙上的亮区、远处迅速衰减的暗区。
    // 平行光负责整体明暗方向，点光源负责空间层次，两者缺一不可。
    // 窗光点光源：只留左侧两扇（同一侧，光向一致）。
    // 右侧的窗不再发光——真实教堂里背着太阳的那一侧就是暗的，
    // 那半边靠环境光和地面反弹照亮，这才是空间感。
    windowLights: [
      { color: 0xfff0d0, intensity: 22, position: [-6.4, 6.9, -4.5], distance: 34, decay: 1.35 },
      { color: 0xfff4e0, intensity: 12, position: [-6.4, 6.9, 4.5], distance: 30, decay: 1.35 },
    ],
  };

  // 光柱：只留一束。
  //
  // 原来有 4 束，分布在两侧墙上——等于这个房间有四个太阳。
  // 真实教堂的光来自一个方向（那一侧的几扇高窗，角度接近平行），
  // 所以只该有一条主光柱进来，其余靠墙面漫反射。
  // 四束光柱还有个副作用：每一束都是 additive 混合，叠起来会把
  // 经过的墙面冲成一片白，也让"影子方向"自相矛盾。
  const shafts = [
    // 光柱：从左侧高窗斜射到侧廊地面。
    // width 是面片宽度（米），opacity 现在很低（新的软边算法里 0.05 已经能看见）。
    // 落点避开中殿走道，不然会在中央地面上划出一条亮带。
    { position: [-6.9, 7.1, -4.6], target: [-4.2, 0, 2.4], color: 0xfff2d6, width: 2.2, opacity: 0.055 },
  ];

  /* ---------- 轻微动效：烛火摇曳 + 彩窗微闪 ---------- */
  function update(time, dt) {
    for (let i = 0; i < flames.length; i++) {
      const f = flames[i];
      const s = 1 + 0.12 * Math.sin(time * 9.1 + i * 2.3) + 0.07 * Math.sin(time * 15.7 + i);
      f.scale.set(0.92 + (s - 1) * 0.5, s, 0.92 + (s - 1) * 0.5);
      f.position.y = 2.37 + (s - 1) * 0.03;
    }
    mGlow.opacity = 0.82 + 0.14 * Math.sin(time * 4.3) + 0.05 * Math.sin(time * 11.9);
    mGlassSide.opacity = 0.64 + 0.035 * Math.sin(time * 0.9);
    mGlassBig.opacity = 0.70 + 0.04 * Math.sin(time * 0.7 + 1.4);
  }

  /* ---------- 真实贴图异步升级 ---------- */
  // 几何先同步建好、程序化贴图先顶上，真实贴图加载完成后再替换。
  // 这样首屏不会因为等 3.8MB 的贴图而卡住，加载完也能立刻看到提升。
  // 替换时按材质的用途分：墙面/地面用带 AO 的，细构件用小密度的。
  function applyRealTextures(real) {
    if (!real || !real.color) {
      console.info('[cathedral] 真实贴图不可用，继续用程序化贴图');
      return false;
    }
    const { color, normal, ao } = real;

    // 主墙面：真实块石 + 真实法线 + 真实 AO
    // repeat 1/3.4：一张 2K 图铺 3.4 米 = 602 px/m，略低于屏幕密度（683），
    // 但真实贴图的细节分布比程序化均匀，这个密度已经能看清石块边缘。
    const wallColor = color.clone();
    wallColor.repeat.set(1 / 3.4, 1 / 3.4);
    wallColor.needsUpdate = true;

    const wallNormal = normal ? normal.clone() : null;
    if (wallNormal) {
      wallNormal.repeat.set(1 / 3.4, 1 / 3.4);
      wallNormal.needsUpdate = true;
    }

    const wallAO = ao ? ao.clone() : null;
    if (wallAO) {
      wallAO.repeat.set(1 / 3.4, 1 / 3.4);
      wallAO.needsUpdate = true;
    }

    // 把 AO 乘进颜色贴图：不这么做的话，AO 只能当 aoMap 用（需要第二套 UV），
    // 而 toon 材质对 aoMap 的支持有限。直接相乘既简单又有效。
    if (wallAO) {
      bakeAOIntoColor(wallColor, wallAO);
    }
    // 写实砂岩偏黄褐，和日系冷紫的调子撞。做一次色相偏移：
    // 把暖黄往冷紫拉，同时压掉过饱和的土黄。不这么做整个场景会从
    // 「日系教堂」变成「中东石堡」。
    retintTowardCool(wallColor, 0.72);

    const realWall = pbrMaterial(MAT.STONE_WALL, {
      color: 0xffffff,
      map: wallColor,
      normalMap: wallNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
    });

    // 细构件（柱子）：同一套贴图，但密度更高
    const smallColor = color.clone();
    smallColor.repeat.set(1 / 1.1, 1 / 1.1);
    smallColor.needsUpdate = true;
    const smallNormal = normal ? normal.clone() : null;
    if (smallNormal) {
      smallNormal.repeat.set(1 / 1.1, 1 / 1.1);
      smallNormal.needsUpdate = true;
    }
    retintTowardCool(smallColor, 0.72);
    const realSmall = pbrMaterial(MAT.STONE_TRIM, {
      color: 0xffffff,
      map: smallColor,
      normalMap: smallNormal,
      normalScale: new THREE.Vector2(0.7, 0.7),
    });

    // 换掉所有引用旧材质的网格
    let swapped = 0;
    group.traverse((o) => {
      if (!o.isMesh) return;
      const m = o.material;
      if (m === mWall) { o.material = realWall; swapped++; }
      else if (m === mStone) { o.material = realWall; swapped++; }
      else if (m === mStoneSmall) { o.material = realSmall; swapped++; }
    });
    console.info(`[cathedral] 真实贴图已应用，替换 ${swapped} 个网格`);
    return true;
  }

  // 把偏黄的写实贴图往冷紫拉。strength 0 = 不动，1 = 完全冷调。
  // 做法：在 HSL 空间把色相往 260°（紫）方向转，同时降饱和、提明度。
  // 直接乘一个冷色向量会把暗部压成灰，改色相更自然。
  function retintTowardCool(tex, strength = 0.55) {
    const img = tex.image;
    if (!img) return;
    const cv = document.createElement('canvas');
    cv.width = img.width;
    cv.height = img.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, cv.width, cv.height);
    const d = data.data;
    const k = Math.max(0, Math.min(1, strength));
    // 目标冷色（紫灰）的色相中心
    const TARGET_H = 265 / 360;
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const l = (mx + mn) / 2;
      const sat = mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1));
      // 算当前色相
      let h = 0;
      if (mx !== mn) {
        if (mx === r) h = ((g - b) / (mx - mn) + (g < b ? 6 : 0)) / 6;
        else if (mx === g) h = ((b - r) / (mx - mn) + 2) / 6;
        else h = ((r - g) / (mx - mn) + 4) / 6;
      }
      // 色相往目标插值（走最短弧）
      let dh = TARGET_H - h;
      while (dh > 0.5) dh -= 1;
      while (dh < -0.5) dh += 1;
      h = (h + dh * k + 1) % 1;
      // 关键：写实砂岩的色相偏红褐，往紫转会变成粉。
      // 正确做法不是转色相，而是**大幅降饱和**，让它变成中性灰，
      // 颜色交给光照和描边去给——这才是日系场景里石头的处理方式。
      const s2 = sat * (1 - 0.42 * k);
      // 明度：写实砂岩贴图平均只有 114/255，是"阴天灰石"的量级。
      // 教堂的墙应该是被光洗过的亮石，所以必须把贴图整体抬上去。
      // 只靠加灯光提不亮——PBR 里贴图亮度是乘数，贴图暗了光再强也是暗的。
      const l2 = Math.min(1, l * (1 + 0.26 * k));
      // HSL → RGB
      const q = l2 < 0.5 ? l2 * (1 + s2) : l2 + s2 - l2 * s2;
      const p2 = 2 * l2 - q;
      const hue2rgb = (pp, qq, t) => {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return pp + (qq - pp) * 6 * t;
        if (t < 1 / 2) return qq;
        if (t < 2 / 3) return pp + (qq - pp) * (2 / 3 - t) * 6;
        return pp;
      };
      d[i] = hue2rgb(p2, q, h + 1 / 3) * 255;
      d[i + 1] = hue2rgb(p2, q, h) * 255;
      d[i + 2] = hue2rgb(p2, q, h - 1 / 3) * 255;
    }
    ctx.putImageData(data, 0, 0);
    const out = new THREE.CanvasTexture(cv);
    out.wrapS = out.wrapT = THREE.RepeatWrapping;
    out.colorSpace = THREE.SRGBColorSpace;
    out.anisotropy = 8;
    out.repeat.copy(tex.repeat);
    out.needsUpdate = true;
    tex.image = cv;
    tex.needsUpdate = true;
  }

  // 把 AO 贴图乘进颜色贴图（逐像素）
  function bakeAOIntoColor(colorTex, aoTex) {
    const c = colorTex.image;
    const a = aoTex.image;
    if (!c || !a) return;
    const W = Math.min(c.width, a.width);
    const H = Math.min(c.height, a.height);
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.drawImage(c, 0, 0, W, H);
    const base = ctx.getImageData(0, 0, W, H);
    // AO 单独画到另一张 canvas 上取灰度
    const acv = document.createElement('canvas');
    acv.width = W; acv.height = H;
    const actx = acv.getContext('2d');
    actx.drawImage(a, 0, 0, W, H);
    const aoData = actx.getImageData(0, 0, W, H).data;
    const d = base.data;
    for (let i = 0; i < d.length; i += 4) {
      // AO 一般落在 0.4-1.0，先映射到 0.62-1.0 再用，避免过暗
      const k = 0.62 + 0.38 * (aoData[i] / 255);
      d[i] *= k;
      d[i + 1] *= k;
      d[i + 2] *= k;
    }
    ctx.putImageData(base, 0, 0);
    const baked = new THREE.CanvasTexture(cv);
    baked.wrapS = baked.wrapT = THREE.RepeatWrapping;
    baked.colorSpace = THREE.SRGBColorSpace;
    baked.anisotropy = 8;
    baked.repeat.copy(colorTex.repeat);
    baked.needsUpdate = true;
    colorTex.image = cv;
    colorTex.needsUpdate = true;
  }

  // 后台加载真实贴图，到位后替换
  loadRealTextures().then((real) => {
    try { applyRealTextures(real); } catch (e) { console.warn('[cathedral] 应用真实贴图失败', e); }
  });

  return { group, colliders, zones, spawn, yaw, shafts, update, lighting };
}
