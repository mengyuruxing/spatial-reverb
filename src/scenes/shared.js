import * as THREE from 'three';

/* ============================================================
   场景共用工具：程序化贴图、材质、几何辅助、重复物件
   教堂与隧道共用，避免两套场景各抄一份。
   ============================================================ */

/* ---------------- 确定性噪声 ---------------- */

// 线性同余：不用 Math.random，保证每次构建纹理一致（否则每次刷新墙都不一样）
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

/* ---------------- 贴图层 ---------------- */

// 统一颗粒层。没有它，平涂色块在 toon 光下就是塑料。
//
// 频率必须随 size 缩放、周期数取整数（audit §2.5）：早期版本用固定像素
// 频率 sin(x*0.11)，贴图从 512 提到 2048 后周期数翻 4 倍，变成高频干涉纹，
// 掠射角下是一圈圈同心波纹。改法：粗颗粒固定「整除 512/1024/2048 的周期数」，
// 细颗粒用逐像素随机（它没有周期结构，放大只是变细腻，不会出纹）。
export function grainLayer(ctx, size, amount, scale = 1) {
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  const rnd = lcg(1337);
  // 粗颗粒：9 个周期，任何 2 的幂尺寸都整除，平铺接缝不会跳
  const kx = (Math.PI * 2 * 9) / size;
  const ky = (Math.PI * 2 * 6) / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const coarse = Math.sin(x * kx + Math.sin(y * ky * 0.78) * 3.1) * Math.sin(y * ky);
      const n = (rnd() - 0.5) * amount + coarse * amount * 0.55;
      const i = (y * size + x) * 4;
      d[i] += n * 255;
      d[i + 1] += n * 255;
      d[i + 2] += n * 255 * scale;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// 细密风化点，让表面有「用久了」的脏感
export function speckle(ctx, size, count, color, seed = 90210) {
  const rnd = lcg(seed);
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

// 方向性划痕：隧道、混凝土这类表面靠它摆脱「塑料布」
export function scratchLayer(ctx, size, count, color, seed = 555) {
  const rnd = lcg(seed);
  ctx.strokeStyle = color;
  for (let i = 0; i < count; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const len = 6 + rnd() * size * 0.28;
    const ang = rnd() < 0.72 ? Math.PI * 0.5 + (rnd() - 0.5) * 0.22 : rnd() * Math.PI;
    ctx.lineWidth = 0.5 + rnd() * 1.1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    ctx.stroke();
  }
}

// 由上向下流出的水渍（隧道必备：没有水渍就不像地下）
export function dripLayer(ctx, size, count, color, seed = 719) {
  const rnd = lcg(seed);
  for (let i = 0; i < count; i++) {
    const x = rnd() * size;
    const y0 = rnd() * size * 0.55;
    const len = size * (0.12 + rnd() * 0.35);
    const w = 1.5 + rnd() * 5.5;
    const g = ctx.createLinearGradient(0, y0, 0, y0 + len);
    g.addColorStop(0, color);
    g.addColorStop(0.45, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x, y0, w, len);
  }
}

/* ---------------- 贴图工厂 ---------------- */

// 由亮度生成法线贴图：把贴图自身的明暗当高度场，求梯度。
// 这样墙面在掠射光下会显出凹凸，而不是一块平板。
export function makeBumpTexture(sourceCanvas, strength = 2.4) {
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

// 统一收尾：颜色贴图必须标 sRGB，法线贴图不能标
export function finishColorTexture(tex, repeatX = 1, repeatY = 1) {
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.repeat.set(repeatX, repeatY);
  tex.needsUpdate = true;
  return tex;
}

export function canvasTexture(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  // 掠射角下（长走廊看侧墙）mipmap 会被压到 1×N 像素，砖缝互相干涉
  // 出竖向摩尔纹。anisotropy 拉到硬件上限把它压掉；makeBumpTexture/
  // finishColorTexture 里的 anisotropy=8 是同一目的，这里补齐工厂默认。
  tex.anisotropy = 16;
  return tex;
}

/* ---------------- 材质 ---------------- */

export function toon(color, opts = {}) {
  return new THREE.MeshToonMaterial({ color, ...opts });
}

// 自发光面板（窗、灯、发光标识）。用 Basic 材质，不受室内灯影响，
// 保证它是画面里最亮的东西，否则整个室内没有光源、读起来是平的。
export function glowMat(color, opacity = 0.65) {
  return new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/* ---------------- 几何 ---------------- */

// 尖拱轮廓点：从左拱脚 (-hw) 经顶点到右拱脚 (+hw)
export function archPoints(hw, springY, apexY, segs = 14) {
  const h = apexY - springY;
  const c = (h * h - hw * hw) / (2 * hw);
  const R = hw + c;
  const pts = [];
  const a0 = Math.PI;
  const a1 = Math.atan2(h, -c);
  for (let i = 0; i <= segs; i++) {
    const a = a0 + (a1 - a0) * (i / segs);
    pts.push(new THREE.Vector2(c + Math.cos(a) * R, springY + Math.sin(a) * R));
  }
  const b0 = Math.atan2(h, c);
  for (let i = 1; i <= segs; i++) {
    const a = b0 + (0 - b0) * (i / segs);
    pts.push(new THREE.Vector2(-c + Math.cos(a) * R, springY + Math.sin(a) * R));
  }
  return pts;
}

// 尖拱带（拱券截面），厚度向上生长
export function archBandShape(hw, springY, apexY, thickness, segs = 14) {
  const lower = archPoints(hw, springY, apexY, segs);
  const upper = archPoints(hw, springY + thickness, apexY + thickness, segs);
  const s = new THREE.Shape();
  s.moveTo(lower[0].x, lower[0].y);
  for (const p of lower) s.lineTo(p.x, p.y);
  for (let i = upper.length - 1; i >= 0; i--) s.lineTo(upper[i].x, upper[i].y);
  s.closePath();
  return s;
}

// 圆拱轮廓（隧道的拱顶更接近半圆，不是尖拱）
// 从 (-hw, springY) 抬升到顶点再落回 (+hw, springY)
export function roundArchPoints(hw, springY, riseSegs = 18) {
  const pts = [];
  for (let i = 0; i <= riseSegs; i++) {
    const a = Math.PI - (Math.PI * i) / riseSegs;
    pts.push(new THREE.Vector2(Math.cos(a) * hw, springY + Math.sin(a) * hw));
  }
  return pts;
}

// 圆拱截面墙体：一个带半圆洞口的矩形外墙轮廓
export function archWallShape(width, height, hw, springY) {
  const s = new THREE.Shape();
  s.moveTo(-width / 2, 0);
  s.lineTo(width / 2, 0);
  s.lineTo(width / 2, height);
  s.lineTo(-width / 2, height);
  s.closePath();
  const hole = new THREE.Path();
  hole.moveTo(-hw, 0);
  hole.lineTo(hw, 0);
  hole.lineTo(hw, springY);
  // 从右拱脚经顶点回到左拱脚
  for (let i = 1; i <= 18; i++) {
    const a = (Math.PI * i) / 18;
    hole.lineTo(Math.cos(a) * hw, springY + Math.sin(a) * hw);
  }
  hole.closePath();
  s.holes.push(hole);
  return s;
}

// 圆角矩形：给方盒加倒角，避免 90° 锐边在 toon 下彻底失去体积
export function roundedBox(w, h, d, r = 0.06) {
  const geo = new THREE.BoxGeometry(w, h, d, 1, 1, 1);
  if (r <= 0) return geo;
  // 手动倒角代价太高，用缩放法向量的近似：保留 BoxGeometry 的 UV，
  // 靠几何顶点微调把 8 个角各推一点，视觉上毁掉纯直角。
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  const hw = w / 2, hh = h / 2, hd = d / 2;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const nx = Math.abs(v.x) > hw - 1e-6 ? Math.sign(v.x) : 0;
    const ny = Math.abs(v.y) > hh - 1e-6 ? Math.sign(v.y) : 0;
    const nz = Math.abs(v.z) > hd - 1e-6 ? Math.sign(v.z) : 0;
    if (nx && ny && nz) continue; // 顶点不动
    if (nx && ny) { v.x -= nx * r * 0.5; v.y -= ny * r * 0.5; }
    if (ny && nz) { v.y -= ny * r * 0.5; v.z -= nz * r * 0.5; }
    if (nx && nz) { v.x -= nx * r * 0.5; v.z -= nz * r * 0.5; }
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

// 按世界尺度重写 BoxGeometry 的 UV。
//
// 为什么需要：BoxGeometry 的六个面都是 0..1 的 UV，一根 0.28×10.5×0.62 的
// 柱子竖向会被拉长 37 倍（10.5 / 0.28），贴图糊成一片。
// 这个函数按每个面的真实尺寸（米）重算 UV，配合材质上「一张图铺 X 米」的
// repeat，就能保证所有构件的纹理密度一致——不管它多高多窄。
//
// 传入 metersPerTile：一张贴图代表多少米。UV 直接写成「米 / metersPerTile」，
// 材质侧把 repeat 设成 1，避免二次缩放。
export function boxUVBySize(geo, metersPerTile = 3) {
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  const uv = geo.attributes.uv;
  // BoxGeometry 的顶点顺序是固定的 6 个面 × 4 顶点：
  // +x, -x, +y, -y, +z, -z
  const k = 1 / metersPerTile;
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nor.getX(i));
    const ny = Math.abs(nor.getY(i));
    const nz = Math.abs(nor.getZ(i));
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    let u, v;
    if (nx > 0.5) {         // 左右面：用 z / y
      u = z * k; v = y * k;
    } else if (ny > 0.5) {  // 顶底面：用 x / z
      u = x * k; v = z * k;
    } else {                // 前后面：用 x / y
      u = x * k; v = y * k;
    }
    uv.setXY(i, u, v);
  }
  uv.needsUpdate = true;
  return geo;
}

// 同上但接受任意尺寸，直接生成带正确 UV 的 Box
export function boxWithUV(w, h, d, metersPerTile = 3) {
  const geo = new THREE.BoxGeometry(w, h, d);
  return boxUVBySize(geo, metersPerTile);
}

// 重复物件统一用 InstancedMesh 控制 draw call
export function instanced(geo, mat, count, place, opts = {}) {
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const d = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    d.position.set(0, 0, 0);
    d.rotation.set(0, 0, 0);
    d.scale.set(1, 1, 1);
    place(d, i);
    d.updateMatrix();
    mesh.setMatrixAt(i, d.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;

  // 关键：必须重算包围球/包围盒。
  //
  // three.js 对 InstancedMesh 做视锥剔除时用的是 geometry 的包围球，
  // 而那个包围球是按几何体「单个实例在原点」算的。我们把每个实例
  // 用 setMatrixAt 挪到别处之后，包围球还停在原点附近——相机一转，
  // 整批实例就被判定为「不在视野内」而整体消失，
  // 表现就是移动视角时闪出一片黑块（缺了那批网格，露出背景色）。
  //
  // 这一步不做了 17 次（教堂）+ 2 次（隧道），就是黑块闪烁的根因。
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();

  // 默认不投影：外壳类构件不能挡住室外平行光，只有实体家具才投影
  mesh.castShadow = opts.castShadow === true;
  mesh.receiveShadow = opts.receiveShadow !== false;
  if (opts.noOutline) mesh.userData.noOutline = true;
  return mesh;
}

// 碰撞体辅助
export function createColliders() {
  const list = [];
  return {
    list,
    add(minX, maxX, minZ, maxZ) {
      list.push({ minX, maxX, minZ, maxZ });
      return list;
    },
  };
}
