import * as THREE from 'three';

/* ============================================================
   材质库 · PBR 数值表
   ============================================================

   为什么从 Toon 换到 PBR，以及为什么这些数字长这样：

   调研了 101 个高质量程序化 three.js 风格（az9713/fable-5.2-3d-animations，
   Fable 5.2 设计 + Opus 5.5 实现），统计结果是：
     MeshStandardMaterial 出现在 90 / 101 个风格里
     roughness            出现在 91 / 101
     bumpMap              只有  4 / 101
     MeshToonMaterial     只有  1 / 101

   结论：决定「像不像真材质」的核心参数是 roughness（表面粗糙度），
   它决定高光是聚成一点还是摊成一片。MeshToonMaterial 根本没有这个参数，
   所以调到头也就是一块均匀的色。这是「塑料感」的根因。

   下面的数字是按真实材料的物理量给的（roughness 0=镜面, 1=全漫反射）：
     石灰岩磨光        0.55-0.65
     石灰岩粗糙        0.75-0.85
     胡桃木抛光        0.45-0.55
     老木头            0.70-0.80
     铸金              0.25-0.35（配合 metalness 0.9-1.0）
     铁（锻打）        0.45-0.55（metalness 0.85）
     玻璃              0.02-0.08
     旧瓷砖釉面        0.10-0.18
     混凝土            0.80-0.90

   贴图策略：按调研结果，83% 的好案例用代码程序化生成（canvasTex），
   而不是下载写实照片贴图。原因写在 shared.js 的注释里。
   ============================================================ */

/* 材质编号：给每种表面一个稳定 id，便于检查流程按 id 出报告 */
export const MAT = {
  STONE_WALL:   'stone-wall',
  STONE_FLOOR:  'stone-floor',
  STONE_TRIM:   'stone-trim',
  STONE_DARK:   'stone-dark',
  WOOD_PEW:     'wood-pew',
  WOOD_DOOR:    'wood-door',
  WOOD_DARK:    'wood-dark',
  GOLD:         'gold',
  IRON:         'iron',
  GLASS_WIN:    'glass-window',
  CLOTH:        'cloth',
  PLASTER:      'plaster',
  CONCRETE:     'concrete',
  TILE:         'tile',
  METAL_PIPE:   'metal-pipe',
  RUST:         'rust',
  WATER:        'water',
  EMISSIVE:     'emissive',
};

/* ------------------------------------------------------------------
   数值表。key 是表面类型，value 是 PBR 参数。
   所有值都是「起点」，允许在检查流程里按参考图调整，但调整要写回这里，
   不要在场景文件里散落魔法数字。
   ------------------------------------------------------------------ */
export const PBR = {
  // 教堂
  [MAT.STONE_WALL]:  { roughness: 0.82, metalness: 0.0, envMapIntensity: 0.35 },
  [MAT.STONE_FLOOR]: { roughness: 0.62, metalness: 0.0, envMapIntensity: 0.45 },
  [MAT.STONE_TRIM]:  { roughness: 0.68, metalness: 0.0, envMapIntensity: 0.40 },
  [MAT.STONE_DARK]:  { roughness: 0.78, metalness: 0.0, envMapIntensity: 0.30 },
  [MAT.WOOD_PEW]:    { roughness: 0.52, metalness: 0.0, envMapIntensity: 0.30, clearcoat: 0.18, clearcoatRoughness: 0.55 },
  [MAT.WOOD_DOOR]:   { roughness: 0.58, metalness: 0.0, envMapIntensity: 0.28 },
  [MAT.WOOD_DARK]:   { roughness: 0.72, metalness: 0.0, envMapIntensity: 0.22 },
  [MAT.GOLD]:        { roughness: 0.30, metalness: 1.0, envMapIntensity: 1.10 },
  [MAT.IRON]:        { roughness: 0.50, metalness: 0.85, envMapIntensity: 0.75 },
  [MAT.GLASS_WIN]:   { roughness: 0.06, metalness: 0.0, envMapIntensity: 1.30, transmission: 0.92, ior: 1.52, thickness: 0.04 },
  [MAT.CLOTH]:       { roughness: 0.92, metalness: 0.0, envMapIntensity: 0.18 },
  [MAT.PLASTER]:     { roughness: 0.88, metalness: 0.0, envMapIntensity: 0.25 },

  // 隧道
  [MAT.CONCRETE]:    { roughness: 0.86, metalness: 0.0, envMapIntensity: 0.30 },
  [MAT.TILE]:        { roughness: 0.14, metalness: 0.0, envMapIntensity: 1.05, clearcoat: 0.55, clearcoatRoughness: 0.12 },
  [MAT.METAL_PIPE]:  { roughness: 0.34, metalness: 0.90, envMapIntensity: 0.90 },
  [MAT.RUST]:        { roughness: 0.88, metalness: 0.15, envMapIntensity: 0.35 },
  [MAT.WATER]:       { roughness: 0.05, metalness: 0.0, envMapIntensity: 1.40, transmission: 0.85, ior: 1.33, thickness: 0.10 },
};

/* 创建标准材质。
 *
 * 用 MeshStandardMaterial 而不是 MeshPhysicalMaterial：
 * 除玻璃、水面、釉面瓷砖这三种需要 transmission/clearcoat 的，其余都不需要，
 * Physical 会多跑一遍 shader，白花性能。需要时用 physical: true 打开。
 *
 * map / normalMap 由调用方传入（都是程序化 canvas 生成的，见 shared.js）。
 */
export function pbrMaterial(kind, opts = {}) {
  const base = PBR[kind] || {};
  const {
    map = null,
    normalMap = null,
    bumpMap = null,
    emissive = null,
    emissiveIntensity = 1,
    color = 0xffffff,
    physical = needsPhysical(base, opts),
    side = THREE.FrontSide,
    transparent = false,
    opacity = 1,
    clearcoat,
    clearcoatRoughness,
    transmission,
    ...rest
  } = opts;

  const params = {
    color,
    map,
    normalMap,
    roughness: base.roughness ?? 0.7,
    metalness: base.metalness ?? 0,
    envMapIntensity: base.envMapIntensity ?? 0.4,
    side,
    transparent,
    opacity,
    ...rest,
  };
  // bumpMap 只在不冲突时给（调研里只有 4/101 用它，属于辅助手段）
  if (bumpMap && !normalMap) {
    params.bumpMap = bumpMap;
    params.bumpScale = opts.bumpScale ?? 0.01;
  }
  // 少量表面需要 clearcoat（木头、釉面砖）
  if (physical) {
    params.clearcoat = opts.clearcoat ?? base.clearcoat ?? 0;
    params.clearcoatRoughness = opts.clearcoatRoughness ?? base.clearcoatRoughness ?? 0.3;
    // transmission 允许从 opts 覆盖（场景里为了性能主动关掉时要能压到 0）
    const trans = opts.transmission !== undefined ? opts.transmission : base.transmission;
    if (trans != null) {
      params.transmission = trans;
      params.ior = opts.ior ?? base.ior ?? 1.5;
      params.thickness = opts.thickness ?? base.thickness ?? 0.1;
    }
  }
  if (emissive != null) {
    params.emissive = emissive;
    params.emissiveIntensity = emissiveIntensity;
  }

  const m = physical
    ? new THREE.MeshPhysicalMaterial(params)
    : new THREE.MeshStandardMaterial(params);
  m.name = kind;
  m.userData.pbrKind = kind;
  return m;
}

function needsPhysical(base, opts) {
  return base.clearcoat != null || base.transmission != null
    || opts.clearcoat != null || opts.clearcoatRoughness != null || opts.transmission != null;
}

/* 自发光面（灯、彩窗、出口标识）。
 * 用 MeshBasicMaterial 而不是 emissive 材质：它不受光照影响，
 * 保证画面里最亮的东西确实是光源本身（world-taste 的规则：
 * bloom 只能给真实光源，不能给「所有东西加一层光晕」）。 */
export function emissiveSurface(color, opts = {}) {
  const m = new THREE.MeshBasicMaterial({
    color,
    toneMapped: false,
    side: opts.side ?? THREE.FrontSide,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    depthWrite: opts.depthWrite !== false,
  });
  m.name = 'emissive';
  return m;
}

/* 把所有材质的名字和参数导出，供检查流程写报告用。 */
export function describeMaterial(m) {
  const kind = m.userData?.pbrKind;
  return {
    name: m.name || '?',
    kind: kind || (m.isMeshBasicMaterial ? 'basic' : 'other'),
    roughness: m.roughness,
    metalness: m.metalness,
    envMapIntensity: m.envMapIntensity,
    hasMap: !!m.map,
    hasNormalMap: !!m.normalMap,
  };
}
