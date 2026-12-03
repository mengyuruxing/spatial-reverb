import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/* ============================================================
   环境光照（IBL）
   ============================================================

   为什么 PBR 必须配环境光：

   MeshToonMaterial 只吃「光照方向 × 法线」的量化结果，所以它能只用几盏
   平行光就撑起来。MeshStandardMaterial 不是——它的高光和环境反射来自
   一张预先滤波的立方体贴图（PMREM）。没有 env 贴图时：
     - 金属会看着像黑塑料（metalness 高但没有东西可反射）
     - 玻璃没有折射内容，等同一块灰片
     - 所有光滑面都死板

   这就是为什么换 PBR 之后必须同时上 environment，否则会比 Toon 更难看。

   三种预设：
     cathedral-day  教堂：冷天光 + 暖墙反弹（对应美术方向 #14 的「亮色反弹光」）
     tunnel-night    隧道：冷日光灯 + 低频湿气
     neutral        中间态，调试用
   ============================================================ */

const PRESETS = {
  'cathedral-day': {
    // 主色：冷蓝天光（从上），暖石地（从下）。
    // 教堂内部的真实光照是「高窗进来的冷天光 + 石头墙暖反弹」，
    // 冷上暖下这个梯度就是空间感的来源。
    sky: 0xc8dbf5,
    horizon: 0xdde4f2,
    ground: 0xb5a894,
    intensity: 1.0,
    backgroundBlurriness: 1,
  },
  'tunnel-night': {
    sky: 0x4a5068,
    horizon: 0x5c6280,
    ground: 0x2e3048,
    intensity: 0.72,
    backgroundBlurriness: 1,
  },
  // 浴室：暖白灯泡 + 釉面砖的冷反弹。镜面砖会把天花灯的暖色
  // 反得到处都是，所以上半球偏暖、下半球偏瓷砖的青灰。
  'bathroom-night': {
    sky: 0xf2e6cf,
    horizon: 0xe4e0d2,
    ground: 0x9aa8ac,
    intensity: 0.85,
    backgroundBlurriness: 1,
  },
  // 卧室：夜戏。窗外街灯的冷蓝主导，床头灯的暖色只在很低的位置
  // 给一点地板反弹——色温对比是这个房间的空间感来源。
  'bedroom-night': {
    sky: 0x46587a,
    horizon: 0x52668c,
    ground: 0x6a4f38,
    intensity: 0.55,
    backgroundBlurriness: 1,
  },
  // 录音棚：几乎无环境反射。吸音材料把所有方向的反弹都吃掉，
  // 只留极低强度的深蓝灰，让「不反光」本身成为这个空间的特征。
  'studio-night': {
    sky: 0x2c2c38,
    horizon: 0x24242e,
    ground: 0x16161c,
    intensity: 0.30,
    backgroundBlurriness: 1,
  },
  neutral: {
    sky: 0xb8c4d8,
    horizon: 0xc8ccd4,
    ground: 0x9098a8,
    intensity: 1.0,
    backgroundBlurriness: 1,
  },
};

/* 用 RoomEnvironment 生成一个 PMREM 环境贴图。
 *
 * 为什么不全自己造：three.js 的 RoomEnvironment 是一间"烘焙好的摄影棚"，
 * 有顶灯、侧窗、地面反光，几秒钟生成，比手搓渐变立方体贴图真实得多。
 * 我只需要把它按场景重新染色。
 */
export function createEnvironment(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  // 基础环境（只用一次，之后靠染色复用）
  const roomEnv = new RoomEnvironment();
  const baseRT = pmrem.fromScene(roomEnv, 0.04);
  const baseTex = baseRT.texture;

  // 缓存染色结果，避免每次切场景都重新生成
  const cache = new Map();

  /* 给环境贴图重新染色。
   *
   * 做法：把 PMREM 结果画到一个离屏 canvas 上，乘上预设的色偏，
   * 再用 PMREMGenerator 重新滤波一次。听起来绕，但它保证：
   *   - 保留了 RoomEnvironment 的高低频细节（这是真实感的来源）
   *   - 只在颜色上做调整（这是风格控制的入口）
   */
  function tinted(tex, preset) {
    const key = preset.sky + ':' + preset.ground;
    if (cache.has(key)) return cache.get(key);

    // 用一个小场景承载色偏：一个大球内表面 + 三色渐变
    const scene = new THREE.Scene();
    const geo = new THREE.SphereGeometry(10, 24, 16);
    const colors = [];
    const pos = geo.attributes.position;
    const top = new THREE.Color(preset.sky);
    const mid = new THREE.Color(preset.horizon);
    const bot = new THREE.Color(preset.ground);
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 10; // -1..1
      const c = new THREE.Color();
      if (y >= 0) c.copy(mid).lerp(top, y);
      else c.copy(mid).lerp(bot, -y);
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
    scene.add(new THREE.Mesh(geo, mat));
    const rt = pmrem.fromScene(scene, 0.04);
    geo.dispose();
    mat.dispose();
    cache.set(key, rt.texture);
    return rt.texture;
  }

  return {
    /** 应用某个预设，返回 envMap 供材质使用 */
    apply(presetName) {
      const preset = PRESETS[presetName] || PRESETS.neutral;
      const tex = tinted(baseTex, preset);
      tex.userData = tex.userData || {};
      tex.userData.intensity = preset.intensity;
      return tex;
    },
    /** 把 envMap 铺给场景里所有 PBR 材质。
     *
     * 关键：必须记住「原始 intensity」，每次从原始值重算。
     * 否则反复调用会累积放大——第一版就是这样：applyLighting 绑一次、
     * applyEnvironment 又绑一次，第二次读到的是已经被乘过的值，
     * 结果 envMapIntensity 翻倍，整个画面曝成纯白。
     */
    bindTo(scene, envMap, intensityScale = 1) {
      scene.traverse((o) => {
        if (!o.isMesh) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (!m || !('envMapIntensity' in m)) continue;
          // 首次见到这个材质时，把当前值记成"原始值"
          if (m.userData.baseEnvIntensity == null) {
            m.userData.baseEnvIntensity = m.envMapIntensity ?? 0.4;
          }
          m.envMap = envMap;
          m.envMapIntensity = m.userData.baseEnvIntensity * intensityScale;
          m.needsUpdate = true;
        }
      });
    },
    get presetNames() { return Object.keys(PRESETS); },
    preset(name) { return PRESETS[name] || PRESETS.neutral; },
    dispose() {
      for (const t of cache.values()) t.dispose();
      baseRT.dispose();
      pmrem.dispose();
    },
  };
}
