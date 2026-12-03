import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { PALETTE } from './contract.js';
import { createEnvironment } from '../scenes/environment.js';

/* ============================================================
   渲染器 · PBR 管线
   ============================================================

   从 Toon 换到 PBR 之后，整个后处理链也跟着换了。依据是两份调研：

   world-taste（20+ 个已发布浏览器世界的经验）明确写：
     「Only three post effects: tone mapping, light bloom on real light
       sources, fog. No painterly filters, film grain, chromatic
       aberration, motion blur, vignette crush.」

   101 个高质量程序化风格里，只有 1 个用 toon。所以描边去掉了——
   它是 toon 风格的标记，配 PBR 会变成「照片加黑线」的怪东西。

   保留的三样 + 一样：
     1. ACES Filmic 色调映射（PBR 必须有，否则高光直接切掉）
     2. GTAO 屏幕空间环境光遮蔽（three.js 自带，让墙角柱脚有接触阴影）
     3. UnrealBloom，threshold 0.92，只对真实光源起作用
     4. FogExp2 大气
   ============================================================ */

export function createRenderer(canvas, scene, camera) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    // 对数深度缓冲：解决共面几何的 z-fighting。
    //
    // 这是「走着走着闪出方块」的主因之一。透视投影下，深度值的精度
    // 在近处最高、远处迅速恶化，精度大致 ∝ 1/z²。
    // 原来 near=0.06 far=110，比值 1833:1，在几米远处两个相差 1cm
    // 的面就会互相穿插（地毯离地 6mm、水面离地 12mm、背光板离窗 2mm）。
    //
    // 对数深度把精度按指数重新分配，整段距离上的相对精度都是均匀的。
    // 代价是它在某些老 GPU 上略慢，但对这个规模（4710 三角面）无所谓。
    logarithmicDepthBuffer: true,
  });
  // pixelRatio 上限 1.5。
  //
  // world-taste 的建议是上限 2，但它做的是野外大场景（几何便宜、像素贵）；
  // 这个项目相反：几何只有 1400-4700 个三角面，但后处理链有 4 个全屏 pass。
  // 在 2x 的 4K 屏上是 3840×2160 × 4 遍 ≈ 3300 万像素/帧，Edge 的 D3D11
  // ANGLE 路径扛不住（Chrome 的路径更短所以没事）。
  // 1.5 在视觉上看不出差别，像素数却少 44%。
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // ACES：PBR 的标准选择。窗口、灯这些高动态范围的东西靠它压进 0-1。
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  scene.background = new THREE.Color(PALETTE.sky);
  scene.fog = new THREE.FogExp2(PALETTE.sky, 0.0075);

  /* ---------- 环境光照（PBR 的命门） ---------- */
  const env = createEnvironment(renderer);
  let envMap = env.apply('cathedral-day');

  /* ---------- 灯光 ---------- */

  // 主光：从高窗方向来的日光。PBR 下 intensity 的语义和 Toon 不同——
  // Toon 只要"乘出正确的色阶"，PBR 是物理量，室内需要更高的值。
  const key = new THREE.DirectionalLight(PALETTE.light, 2.2);
  key.position.set(-14, 11, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  // 阴影相机必须完整覆盖整个建筑，否则超出范围的区域没有阴影，
  // 会在边界处切出一条硬线（地面那条贯穿的斜带就是它）。
  // 教堂是 14 × 34 米（x -7..7，z -16..18），加 4 米余量，
  // 并且因为光源是斜的，投影范围要比建筑本身更大。
  Object.assign(key.shadow.camera, { left: -30, right: 30, top: 34, bottom: -30, near: 0.5, far: 90 });
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.028;
  scene.add(key);

  // 天光：冷上暖下。PBR 下 HemisphereLight 只是廉价的补光，
  // 真正的环境反射来自 PMREM envMap，两者叠加。
  const fill = new THREE.HemisphereLight(0xb9ccf5, 0x6e6390, 0.9);
  scene.add(fill);

  const winL = new THREE.DirectionalLight(0xfff2d6, 1.6);
  winL.position.set(-19, 13, -6);
  winL.target.position.set(2, 1, 1);
  scene.add(winL, winL.target);

  const winR = new THREE.DirectionalLight(0xdae6ff, 0.8);
  winR.position.set(20, 12, 8);
  winR.target.position.set(-2, 1, -2);
  scene.add(winR, winR.target);

  const bounce = new THREE.DirectionalLight(PALETTE.fill, 0.5);
  bounce.position.set(8, 2, -12);
  scene.add(bounce);

  const accent = new THREE.DirectionalLight(0xfff0d8, 0);
  accent.position.set(9, 6, 4);
  accent.target.position.set(6, 1, 2);
  scene.add(accent, accent.target);

  // 窗光点光源：光斑的来源。平行光没有距离衰减，整面墙亮度一样，
  // 看着像贴了张纸；点光源带 decay，才有"光落下来"的感觉。
  const windowLights = [];
  for (let i = 0; i < 4; i++) {
    const l = new THREE.PointLight(0xfff0d0, 0, 20, 2);
    l.castShadow = i === 0;
    if (l.castShadow) {
      l.shadow.mapSize.set(1024, 1024);
      l.shadow.bias = -0.002;
      l.shadow.camera.near = 0.5;
      l.shadow.camera.far = 26;
    }
    scene.add(l);
    windowLights.push(l);
  }

  /* ---------- 每个场景的灯光方案 ---------- */
  function applyLighting(preset) {
    if (!preset) return;
    if (preset.background != null) scene.background.setHex(preset.background);
    if (preset.fog) {
      scene.fog.color.setHex(preset.fog.color);
      scene.fog.density = preset.fog.density;
    }
    if (preset.ambient) {
      fill.color.setHex(preset.ambient.sky);
      fill.groundColor.setHex(preset.ambient.ground);
      fill.intensity = preset.ambient.intensity;
    }
    const setDir = (light, cfg) => {
      if (!cfg) return;
      if (cfg.color != null) light.color.setHex(cfg.color);
      if (cfg.intensity != null) light.intensity = cfg.intensity;
      if (cfg.position) light.position.set(...cfg.position);
      if (cfg.target) {
        light.target.position.set(...cfg.target);
        light.target.updateMatrixWorld();
      }
      if (cfg.shadow) {
        Object.assign(light.shadow.camera, cfg.shadow);
        light.shadow.camera.updateProjectionMatrix();
      }
    };
    setDir(key, preset.key);
    setDir(winL, preset.rim);
    setDir(bounce, preset.bounce);
    accent.intensity = 0;
    setDir(accent, preset.accent);
    winR.intensity = preset.winR?.intensity ?? 0;
    if (preset.winR?.color != null) winR.color.setHex(preset.winR.color);

    const list = Array.isArray(preset.windowLights) ? preset.windowLights : [];
    windowLights.forEach((l, i) => {
      const cfg = list[i];
      if (!cfg) { l.intensity = 0; return; }
      l.color.setHex(cfg.color ?? 0xfff0d0);
      l.intensity = cfg.intensity ?? 0;
      if (cfg.position) l.position.set(...cfg.position);
      l.distance = cfg.distance ?? 20;
      l.decay = cfg.decay ?? 2;
    });

    // 环境贴图跟着场景换
    if (preset.env) {
      envMap = env.apply(preset.env);
      env.bindTo(scene, envMap, preset.envIntensity ?? 1);
    }
    if (preset.exposure != null) renderer.toneMappingExposure = preset.exposure;
    // 调色：场景可用 vignette/saturation/contrast 覆盖默认值
    gradePass.enabled = true;
    gradePass.uniforms.uVignette.value = preset.vignette ?? 0.28;
    gradePass.uniforms.uSaturation.value = preset.saturation ?? 1.06;
    gradePass.uniforms.uContrast.value = preset.contrast ?? 1.03;
    // 每个场景自己声明要不要 bloom（默认开，省得改两处）
    setBloomEnabled(preset.bloom !== false);
  }

  // 场景装进来之后重新绑一遍 envMap（新材质需要拿到它）
  function applyEnvironment() {
    env.bindTo(scene, envMap, 1);
  }

  /* ---------- 后处理链 ---------- */
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));

  // GTAO：屏幕空间环境光遮蔽。三个作用：
  //   - 柱脚、墙角、家具与地面的交界有接触阴影
  //   - 缝隙变暗，几何的体积感立起来
  //   - 这是 PBR 场景「不像玩具」的关键之一
  let gtao = null;
  try {
    // GTAO 是这套管线里最贵的一步：16 次采样 + 降噪，每帧整屏算两遍。
    // 降到 12 次采样、内部半分辨率——环境光遮蔽本来就是低频信号，
    // 半分辨率完全看不出来（Unity/UE 的 SSAO 也普遍这么做）。
    gtao = new GTAOPass(scene, camera,
      Math.max(1, Math.floor(window.innerWidth * 0.5)),
      Math.max(1, Math.floor(window.innerHeight * 0.5)));
    gtao.updateGtaoMaterial({
      radius: 0.50,
      distanceExponent: 1.5,
      thickness: 1.0,
      scale: 1.6,
      samples: 12,
    });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, rings: 2 });
    gtao.blendIntensity = 0.95;
    composer.addPass(gtao);
  } catch (err) {
    console.warn('[renderer] GTAO 不可用，跳过：', err?.message || err);
    gtao = null;
  }

  // Bloom：只给真实光源。
  // threshold 0.92 是线性 HDR 空间的值——只有超过这个亮度的像素才发光。
  // 这个数字不能低，低了整个画面会糊上一层雾，变成"廉价 AI 图"。
  // Bloom 是这套管线里第二贵的一步：UnrealBloomPass 会建 5 级 mip 金字塔，
  // 每级两遍高斯模糊，合计 10 遍全屏采样。在 Edge 的 D3D11 路径上直接掉一半帧。
  //
  // 处理办法：把 bloom 分辨率降到 1/2（光是低频效果，半分辨率看不出差别），
  // 并且只在场景显式声明需要时才加（教堂的彩窗、隧道的日光灯需要）。
  // OutputPass 必须在链尾：它做 sRGB 编码和 ACES tone mapping 的最终输出。
  // 保存对象引用而不是靠类名查找——构建会 minify 类名，`.constructor.name`
  // 在生产包里变成 'gs' 之类，靠名字匹配会静默失败。
  // 这个坑已经踩过一次：bloom 被插到 OutputPass 之后，绕过了色调映射，
  // 结果 artifact 页面比 dev 亮了 33%、亮部像素多 11 倍。
  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  // 暗角 + 饱和度调色 pass（链尾，OutputPass 之后——它在 sRGB 空间工作，
  // 拿最终画面做边缘压暗和饱和度微调，不参与 HDR/tone mapping）。
  // 只有两个 uniform 在运行时被改：uVignette（各场景灯光预设可给
  // vignette 字段覆盖默认值）、uSaturation。夜景压暗角、白日放开。
  const gradePass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uVignette: { value: 0.28 },
      uSaturation: { value: 1.06 },
      uContrast: { value: 1.03 },
    },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      varying vec2 vUv;
      uniform sampler2D tDiffuse;
      uniform float uVignette, uSaturation, uContrast;
      void main(){
        vec4 c = texture2D(tDiffuse, vUv);
        // 饱和度：从亮度重心外推
        float luma = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
        c.rgb = mix(vec3(luma), c.rgb, uSaturation);
        // 对比度围绕中灰
        c.rgb = (c.rgb - 0.5) * uContrast + 0.5;
        // 暗角：椭圆径向衰减，中心 1.0 不动，边缘最多压到 (1-uVignette)
        vec2 d = vUv - 0.5;
        float vig = 1.0 - uVignette * smoothstep(0.35, 0.95, dot(d, d) * 2.4);
        c.rgb *= vig;
        gl_FragColor = c;
      }`,
  });
  composer.addPass(gradePass);
  gradePass.enabled = false;   // 纯渲染开销极小，但 intro 前无需开启

  let bloom = null;
  function setBloomEnabled(on) {
    if (!on) {
      if (bloom) { composer.removePass(bloom); bloom.dispose?.(); bloom = null; }
      return;
    }
    if (bloom) return;
    try {
      bloom = new UnrealBloomPass(
        new THREE.Vector2(Math.floor(window.innerWidth * 0.5), Math.floor(window.innerHeight * 0.5)),
        0.42,  // strength
        0.55,  // radius
        0.92,  // threshold：只让真正亮的东西发光
      );
      // 用对象引用定位，不用类名
      const outIdx = composer.passes.indexOf(outputPass);
      composer.insertPass(bloom, outIdx >= 0 ? outIdx : composer.passes.length);
    } catch (err) {
      console.warn('[renderer] Bloom 不可用，跳过：', err?.message || err);
      bloom = null;
    }
  }

  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    if (gtao) gtao.setSize(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
    if (bloom) bloom.setSize(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  return {
    renderer, scene, camera, composer, env, gtao,
    // bloom 在运行时会增删，必须用 getter，否则外部拿到的是构造时的 null 快照
    get bloom() { return bloom; },
    lights: { key, fill, bounce, winL, winR },
    setFogDensity(v) { scene.fog.density = v; },
    setExposure(v) { renderer.toneMappingExposure = v; },
    setBloomEnabled,
    applyEnvironment,
    applyLighting,
    resize,
    render(dt, time) { composer.render(dt); },
    dispose() {
      window.removeEventListener('resize', resize);
      env.dispose();
      composer.dispose();
      renderer.dispose();
    },
  };
}

/* ============================================================
   光柱（丁达尔效应）
   ============================================================ */
/* 体积光（丁达尔）。
 *
 * 旧版的三个问题，都在这张截图里露馅了：
 *   1. 用 CylinderGeometry 做的「光锥」，几何体的边界就是光的边界，
 *      于是画面上出现一条边缘笔直的白色楔子，一眼看出是个物体。
 *   2. facing = pow(1-|N·V|, 1.6) 让它边缘亮、中间暗，反了——
 *      真实的体积光是中间厚、边缘柔地散掉。
 *   3. 它穿墙而过不做遮挡，光柱落在墙外面也照样亮。
 *
 * 新做法：用一个「面片朝向相机」的软四边形，配多层 fbm 噪声，
 * 中间浓、边缘用 radial falloff 散开，并且整体透明度压得很低。
 * 它不是体积光解算，但在动画风格的室内里，把「空气里有光」这件事
 * 表达对就够了，而且不会有几何体的硬边。
 */
export function createLightShafts(scene, specs) {
  const group = new THREE.Group();
  const planes = [];
  for (const s of specs) {
    const from = new THREE.Vector3(...s.position);
    const to = new THREE.Vector3(...s.target);
    const dir = to.clone().sub(from);
    const len = dir.length();
    dir.normalize();

    const geo = new THREE.PlaneGeometry(s.width ?? 2.6, len, 1, 1);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(s.color ?? 0xfff1ce) },
        uOpacity: { value: s.opacity ?? 0.055 },
        uTime: { value: 0 },
        uSeed: { value: Math.random() * 10 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main(){
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        varying vec2 vUv;
        uniform vec3 uColor;
        uniform float uOpacity, uTime, uSeed;

        // 便宜的 2D 值噪声，够用
        float hash(vec2 p){
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float noise(vec2 p){
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1,0)), u.x),
                     mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), u.x), u.y);
        }
        float fbm(vec2 p){
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 4; i++){ v += a * noise(p); p *= 2.03; a *= 0.5; }
          return v;
        }

        void main(){
          // 长度方向：从窗口（v=1）到地面（v=0）逐渐散掉
          float alongFade = smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.62, vUv.y);

          // 横向：中间浓、两侧柔（高斯，不是硬边）
          float cx = (vUv.x - 0.5) * 2.0;
          float across = exp(-cx * cx * 2.6);

          // 缓慢流动的尘埃密度，让它像空气而不是一块板
          vec2 p = vec2(vUv.x * 3.2, vUv.y * 4.6 - uTime * 0.06 + uSeed);
          float dust = 0.72 + 0.55 * fbm(p);

          float a = uOpacity * alongFade * across * dust;
          gl_FragColor = vec4(uColor, a);
        }`,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(from).add(to).multiplyScalar(0.5);

    // 让面片立起来对着「入射方向与竖直之间的平面」，再每帧转向相机
    const up = new THREE.Vector3(0, 1, 0);
    const side = new THREE.Vector3().crossVectors(dir, up).normalize();
    const normal = new THREE.Vector3().crossVectors(side, dir).normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);

    mesh.userData.noOutline = true;
    mesh.userData.billboardAxis = dir.clone();
    mesh.renderOrder = 3;
    mesh.frustumCulled = false;
    group.add(mesh);
    planes.push(mesh);
  }
  scene.add(group);

  return {
    group,
    update(time, camera) {
      for (const m of planes) {
        m.material.uniforms.uTime.value = time;
        // 绕光轴转到「面片正面朝相机」，这样从任何角度看都是最大面积，
        // 但不会像纯 billboard 那样在近处突然放大
        if (camera) {
          const axis = m.userData.billboardAxis;
          const toCam = camera.position.clone().sub(m.position);
          // 把 toCam 投影到垂直于 axis 的平面上
          const proj = toCam.sub(axis.clone().multiplyScalar(toCam.dot(axis)));
          if (proj.lengthSq() > 1e-4) {
            proj.normalize();
            m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), proj);
          }
        }
      }
    },
  };
}

export function createDust(scene, count = 220, box = { x: 12, y: 9, z: 30 }) {
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (Math.random() - 0.5) * box.x;
    positions[i * 3 + 1] = Math.random() * box.y;
    positions[i * 3 + 2] = (Math.random() - 0.5) * box.z;
    seeds[i] = Math.random();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: Math.min(devicePixelRatio, 2) } },
    vertexShader: `attribute float aSeed; uniform float uTime,uPixelRatio; varying float vAlpha;
      void main(){vec3 p=position; p.y=mod(p.y+uTime*(0.018+aSeed*0.025),9.0); p.x+=sin(uTime*0.18+aSeed*30.0)*0.14;
      vec4 mv=modelViewMatrix*vec4(p,1.0); gl_PointSize=(1.2+aSeed*2.1)*uPixelRatio; gl_Position=projectionMatrix*mv;
      vAlpha=(0.20+aSeed*0.50)*smoothstep(24.0,2.0,-mv.z);}`,
    fragmentShader: `varying float vAlpha; void main(){float d=length(gl_PointCoord-0.5); gl_FragColor=vec4(1.0,0.94,0.80,vAlpha*smoothstep(0.5,0.1,d));}`,
  });
  const points = new THREE.Points(geometry, material);
  points.userData.noOutline = true;
  points.renderOrder = 4;
  scene.add(points);
  return { points, update(t) { material.uniforms.uTime.value = t; } };
}
