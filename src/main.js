import * as THREE from 'three';
import { CAMERA } from './core/contract.js';
import { createAvatar } from './core/avatar.js';
import { createRenderer, createLightShafts, createDust } from './core/renderer.js';
import { buildCathedral } from './scenes/cathedral.js';
import { buildTunnel } from './scenes/tunnel.js';
import { buildBathroom } from './scenes/bathroom.js';
import { buildBedroom } from './scenes/bedroom.js';
import { buildStudio } from './scenes/studio.js';
import { buildRing } from './scenes/ring.js';
import { createOrbitAudio } from './audio/orbit.js';
import { createSoundVis } from './audio/soundvis.js';
import { saveTrack, loadTrack } from './audio/memory.js';
import { createAudioEngine } from './audio/engine.js';
import { createAmbience } from './audio/ambience.js';
import { createHUD } from './ui/hud.js';

const canvas = document.querySelector('#scene');
if (!canvas) throw new Error('#scene canvas is missing');

const runtimeErrors = [];
window.addEventListener('error', (e) => runtimeErrors.push(String(e.error || e.message)));
window.addEventListener('unhandledrejection', (e) => runtimeErrors.push(String(e.reason || e)));

/* ============================================================
   场景登记表。加新场景只改这里：build() 返回场景契约，
   subtitle 是 HUD 上的副标题，icon 是切换按钮上的字。
   ============================================================ */
const SCENES = [
  {
    id: 'cathedral',
    label: '大教堂',
    subtitle: 'SPATIAL REVERB STUDY / 01 CATHEDRAL',
    icon: '堂',
    caption: '石头与彩窗，余响最长的地方',
    build: buildCathedral,
  },
  {
    id: 'tunnel',
    label: '地下通道',
    subtitle: 'SPATIAL REVERB STUDY / 02 UNDERGROUND',
    icon: '隧',
    caption: '瓷砖、管线与日光灯，声音一路撞回来',
    build: buildTunnel,
  },
  {
    id: 'bathroom',
    label: '浴室',
    subtitle: 'SPATIAL REVERB STUDY / 03 BATHROOM',
    icon: '浴',
    caption: '九立方米的硬壳，声音还没散开就撞回来',
    build: buildBathroom,
  },
  {
    id: 'bedroom',
    label: '小房间',
    subtitle: 'SPATIAL REVERB STUDY / 04 BEDROOM',
    icon: '室',
    caption: '地毯与窗帘把高频吃干净，只剩低频在嗡嗡',
    build: buildBedroom,
  },
  {
    id: 'studio',
    label: '录音棚',
    subtitle: 'SPATIAL REVERB STUDY / 05 STUDIO',
    icon: '棚',
    caption: '每一面墙都在跟声音作对，这里安静得像不存在',
    build: buildStudio,
  },
  {
    id: 'ring',
    label: '星环厅',
    subtitle: 'SPATIAL REVERB STUDY / 06 ORBIT',
    icon: '环',
    caption: '坐好别动，让声音绕着你飞——8D 环绕的舞台',
    build: buildRing,
  },
];

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(CAMERA.fov, innerWidth / innerHeight, CAMERA.near, CAMERA.far);
const engine = createRenderer(canvas, scene, camera);

let authored = null;     // 当前场景的构建产物
let shafts = null;       // 光柱
let dust = null;         // 尘埃
let controller = null;   // 第一人称控制器
let audio = null;
let ambience = null;     // 空间环境声层
let orbit = null;        // 8D 环绕音源（星环厅主角，任意场景可用）
let soundVis = null;     // 声音路径可视化（开关+透明度由 HUD 控制）
let bgPlayEnabled = false; // 后台播放许可：默认关（切后台/切窗口即暂停）
let started = false;
let activeZone = '';
let elapsed = 0;
let sceneIndex = 0;
let switching = false;
let crossed = false;
let uiMode = false;   // ESC 暂停后进入「可操作 UI」模式
let audioOnly = false; // 纯听觉模式（跳过渲染）
let tour = null;       // 导览状态 { index, timer, wait }
let compare = null;    // 对比状态 { index, timer, savedPos }

const ZONE_HINTS = {
  cathedral: {
    entrance: '门外的光还很亮，声音先碰到远处的石墙',
    nave: '站在中殿，四面八方都是缓慢落下的余响',
    side_aisle: '靠近侧廊，声音变窄，也更贴近墙面',
    altar: '祭坛前，余响沉到低频里，久久不散',
  },
  tunnel: {
    entrance: '隧道口，声音还能往外面的开阔处跑掉',
    middle: '中段，两侧平行的瓷砖把声音来回弹',
    deep: '越往深处，低频越厚，脚步声都拖出尾巴',
  },
  bathroom: {
    center: '站在中间，声音在四面瓷砖上撞得又急又亮',
    tub: '贴到浴缸边，三面墙把声音围住，几乎不往外跑',
  },
  bedroom: {
    bed: '床边，被子和地毯把高频吃光，只剩一点低频在屋里转',
    door: '门边，硬墙和空地板，是这间屋最响的位置',
    window: '窗边，厚窗帘后面是整个房间最安静的一角',
  },
  studio: {
    mic: '话筒前，声音像被房间吞掉，连一点尾巴都不还给你',
    drums: '鼓位，木墙还回来一点活声，是这间屋子最响的角落',
  },
  ring: {
    center: '圆心，声音在你四周转圈，混响从四面八方均匀地落',
    tiers: '台阶上，小球飞向墙面时声音变远变湿，掠过头顶时高音压下来',
    gallery: '外廊，离环绕轨道最远，拖尾最长',
  },
};

/* 每个场景的物理量（提案「量化呈现」承诺的显示数据）。
 * volume/material 是房间的固定属性；rt60 由音频权重实时混合。 */
const SCENE_PHYSICS = {
  cathedral: { volume: 2900, material: '石灰岩' },
  tunnel: { volume: 880, material: '釉面瓷砖' },
  bathroom: { volume: 9.1, material: '釉面砖' },
  bedroom: { volume: 34, material: '织物与木板' },
  studio: { volume: 68.6, material: '吸音棉与玻璃' },
  ring: { volume: 998, material: '扩散面与织物' },
};

/* 每个场景的空间环境声定义（契约的 ambience 字段）。
 * position 与场景几何对齐：钟在祭坛上方、滴水在管道处、
 * 街声在窗口、排风扇在墙上——耳朵要能对着看过去。 */
const SCENE_AMBIENCE = {
  cathedral: [
    { id: 'bell', audio: 'bell.wav', position: [0, 6, 12], gain: 0.55, maxDistance: 40 },
  ],
  tunnel: [
    { id: 'drip', audio: 'tunnel-drip.wav', position: [1.8, 0.3, -6], gain: 0.5, maxDistance: 18 },
    { id: 'drip2', audio: 'drip-alt.wav', position: [-1.6, 0.3, 9], gain: 0.4, maxDistance: 18 },
  ],
  bathroom: [],
  bedroom: [
    { id: 'street', audio: 'street.wav', position: [0, 1.6, 1.98], gain: 0.5, maxDistance: 10 },
  ],
  ring: [],
  studio: [
    // 空调低鸣在天花上（HVAC 是录音棚唯一的持续声源），
    // 设备电流嗡在控制室方向——隔着玻璃应该能听到那边的机器在响
    { id: 'hvac', audio: 'studio-hvac.wav', position: [0, 2.7, 0.5], gain: 0.35, maxDistance: 9 },
    { id: 'amp', audio: 'studio-amp.wav', position: [-0.4, 1.2, -3.4], gain: 0.4, maxDistance: 8 },
  ],
};

/* 导览路径：每站一个 { pos, say }。pos 避开碰撞体，say 是到站解说。 */
const TOUR_PATHS = {
  cathedral: [
    { pos: [0, 0, -12], say: '入口：门外的光还很亮，声音先碰到远处的石墙' },
    { pos: [0, 0, -1], say: '中殿：四面八方都是缓慢落下的余响' },
    { pos: [4.6, 0, 1.5], say: '侧廊：靠近侧墙，声音变窄变亮' },
    { pos: [0, 0, 12], say: '祭坛：余响沉到低频里，久久不散' },
  ],
  tunnel: [
    { pos: [0, 0, 14], say: '隧道口：声音还能往外面的开阔处跑掉' },
    { pos: [0, 0, 0], say: '中段：两侧平行的瓷砖把声音来回弹' },
    { pos: [0, 0, -16], say: '深处：低频变厚，脚步都拖出尾巴' },
  ],
  bathroom: [
    { pos: [0, 0, 0.4], say: '中间：声音在四面瓷砖上撞得又急又亮' },
    { pos: [0, 0, -0.2], say: '浴缸边：三面墙把声音围住' },
  ],
  bedroom: [
    { pos: [0.95, 0, -0.9], say: '床边：织物把高频吃光' },
    { pos: [-1.3, 0, 1.55], say: '门边：硬墙和空地板，最响的位置' },
    { pos: [0, 0, 1.55], say: '窗边：窗帘后面是全屋最安静的角落' },
  ],
  ring: [
    { pos: [0, 0, 4.6], say: '台阶上：站好，看那颗小球把声音带起来' },
    { pos: [0, 0, 1.2], say: '靠近轨道：小球掠过头顶的瞬间注意听高频' },
    { pos: [-4.2, 0, 0], say: '外廊：离轨道远了，混响把尾巴拖得很长' },
  ],
  studio: [
    { pos: [-0.2, 0, 1.5], say: '进门：观察窗后面是控制室的冷光' },
    { pos: [-1.5, 0, 0.0], say: '话筒前：声音被吸音棉吞掉，安静得像不存在' },
    { pos: [0.9, 0, 0.9], say: '鼓位：木墙还回来一点活声' },
  ],
};

const hud = createHUD(document.querySelector('#hud'), {
  onStart: start,
  onVolume: v => audio?.setMaster(v),
  onWet: v => audio?.setWet(v),
  onTogglePlay: togglePlay,
  onSwitchScene: () => switchScene((sceneIndex + 1) % SCENES.length),
  onPickScene: (i) => switchScene(i),
  onFile: async file => {
    if (!audio) return;
    try {
      hud.setStatus(`正在载入 ${file.name}`);
      const buf = await file.arrayBuffer();
      await audio.loadUserFile(file);
      // 上传完直接开播：之前只载入不播放，用户点播放没反应（st.playing
      // 状态在 loadUserFile 内部没起来，togglePlay 以为在播走了 pause 分支）
      await audio.play();
      hud.setPlaying(true);
      hud.setStatus(`${file.name} · 播放中 · 已记住`, 'ok');
      // 本地记住：存访客自己的 IndexedDB，服务器零占用
      saveTrack(file.name, buf);
    } catch (e) { hud.showError(`音乐载入失败：${e.message}`); }
  },
  onMove: (direction, active) => controller?.setMoveOverride(direction, active),
});

hud.setStatus('正在准备空间');
hud.setSceneList(SCENES.map((s, i) => ({ id: s.id, label: s.label, icon: s.icon, caption: s.caption, index: i })));
hud.showIntro();
document.body.classList.add('is-intro');

/* ------------------------------------------------------------ 场景装卸 */

// 把当前场景从 scene 图里摘干净。几何和材质都要 dispose，
// 否则来回切几次显存就满了（每个场景几十张贴图）。
function teardownScene() {
  if (shafts) { scene.remove(shafts.group); shafts = null; }
  if (dust) { scene.remove(dust.points); dust = null; }
  if (authored) {
    scene.remove(authored.group);
    const killed = new Set();
    authored.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats) {
        if (killed.has(m)) continue;
        killed.add(m);
        for (const key of ['map', 'bumpMap', 'normalMap', 'alphaMap', 'emissiveMap']) {
          if (m[key]) m[key].dispose();
        }
        m.dispose();
      }
    });
  }
  authored = null;
  if (controller) { controller.dispose(); controller = null; }
}

// 装载一个场景：几何、光柱、尘埃、控制器、灯光方案
function mountScene(entry) {
  authored = entry.build();
  scene.add(authored.group);
  scene.updateMatrixWorld(true);

  engine.applyLighting(authored.lighting);
  // 新材质需要拿到 envMap（PBR 的金属/玻璃全靠它）
  engine.applyEnvironment();
  // 触屏起步档（关 bloom）在场景挂载时立即生效，不等首次降档
  applyQuality();

  shafts = createLightShafts(scene, authored.shafts || []);
  // 尘埃体积跟着房间尺寸走：小房间里撒 200 颗尘埃会很脏，
  // 大教堂里撒 60 颗又看不见。按各自的尺寸给。
  const dustBox = {
    cathedral: { x: 12, y: 9, z: 30, n: 200 },
    tunnel: { x: 7, y: 5.5, z: 44, n: 200 },
    bathroom: { x: 1.6, y: 2.0, z: 2.0, n: 60 },
    bedroom: { x: 3.2, y: 2.1, z: 3.6, n: 80 },
    studio: { x: 4.8, y: 2.8, z: 4.0, n: 70 },
    ring: { x: 12, y: 5.5, z: 12, n: 120 },
  }[entry.id] || { x: 10, y: 8, z: 20, n: 150 };
  dust = createDust(scene, dustBox.n, dustBox);

  if (soundVis) { soundVis.dispose(); soundVis = null; }
  controller = createAvatar(canvas, camera, authored.colliders, authored.spawn, authored.yaw);
  controller.setEnabled(started);
  // 化身放进场景图（发光小球 + 底环）
  authored.group.add(controller.group);

  hud.setSubtitle(entry.subtitle, entry.id);
  hud.setZones(authored.zones.map((z) => ({ id: z.id, label: z.label })));
  // 声音可视化：随场景重建（分区不同弧线不同）
  soundVis = createSoundVis(scene, authored.zones,
    () => controller.position,
    () => camera.position);
  hud.setWeights({});
  activeZone = '';
}

/* ------------------------------------------------------------ 启动与切换 */

async function start() {
  if (started) return;
  started = true;
  document.body.classList.remove('is-intro');
  hud.hideIntro();

  // 场景还没挂时，先把控制器建好——不然下面 lock() 时 controller 是 null。
  // 这一步必须在任何 await 之前完成：requestPointerLock 需要用户手势的
  // 同步调用栈，一旦跨过 await，授权就失效了。
  if (!authored) mountScene(SCENES[sceneIndex]);

  // 立刻请求指针锁定。
  //
  // 这条顺序是硬要求，也是「Edge 里必须按住左键才能转视角」的根因：
  // 原来这里是先 await hud.fadeOut(220) 再 lock()，await 之后用户手势
  // 已经过期，浏览器的 requestPointerLock 直接拒绝（Edge 严格、
  // Chrome 宽限期更松，所以只有 Edge 出问题）。
  // 现在改成同步调用，黑场动画放到后面。
  controller.setEnabled(true);
  controller.lock();

  // 锁定已发出，现在可以做异步的事（遮屏、音频）
  await hud.fadeOut(220, '');
  hud.fadeIn(420);

  // 给浏览器 350ms 判定时间：如果指针锁定没成功，说明这个环境
  // （通常是 iframe 里没 allow="pointer-lock"）拿不到锁，
  // 直接切到免按住转向，别让玩家摸不着头脑地按住拖。
  setTimeout(() => {
    if (!document.pointerLockElement && !controller?.isFreeLook?.()) {
      pointerMode = 'freelook';
      controller?.setFreeLook(true);
      hud.setStatus('已开启免按住转向 · 直接移动鼠标即可转视角');
    }
  }, 350);

  try {
    if (!audio) {
      audio = await createAudioEngine({ sceneId: SCENES[sceneIndex].id, onStatus: handleAudioStatus });
      audio.setListener(controller.position.x, controller.position.z);
    }
    // 环境声层：跟音频引擎共用上下文与 master，失败不影响音乐
    if (!ambience) {
      ambience = createAmbience({
        getListenerPos: () => controller.position,
        getMasterGain: () => audio.getMasterGain?.() ?? null,
        getCtx: () => audio.getCtx?.() ?? null,
        onStatus: handleAudioStatus,
      });
    }
    if (!orbit) {
      orbit = createOrbitAudio({
        getCtx: () => audio.getCtx?.() ?? null,
        getMasterGain: () => audio.getMasterGain?.() ?? null,
        onStatus: handleAudioStatus,
      });
      orbit.attach(audio.getSourceBus?.() ?? null);
      hud.bindOrbit({
        onToggle: (on) => orbit?.setEnabled(on),
        onSpeed: (v) => orbit?.setParams({ newSpeed: v }),
        onPath: (m) => orbit?.setParams({ newPathMode: m }),
        onDual: (b) => orbit?.setParams({ newDual: b }),
        get: () => orbit?.enabled ?? false,
      });
      // 声束可视化
      hud.bindVis({
        onToggle: (on) => soundVis?.setVisible(on),
        onOpacity: (v) => soundVis?.setOpacity(v),
      });
      // 后台播放许可
      hud.bindBgPlay({
        onToggle: (on) => { bgPlayEnabled = on; },
      });
    }
    await ambience.loadScene(SCENES[sceneIndex].id, SCENE_AMBIENCE[SCENES[sceneIndex].id] || []);
    // 音乐策略（主人拍板）：不再内置默认音频。
    // 有上传记录（本地 IndexedDB）就恢复，没有就静默等上传。
    const saved = await loadTrack();
    if (saved?.data) {
      try {
        await audio.loadUserFile(new File([saved.data], saved.name || 'music'));
        hud.setStatus(`已恢复 ${saved.name} · 建议戴耳机`, 'ok');
        hud.setPlaying(true);
      } catch {
        hud.setStatus('本空间无背景音乐 · 上传你自己的歌更有感觉', 'ok');
        hud.setPlaying(false);
      }
    } else {
      hud.setStatus('本空间无背景音乐 · 在下方上传一首你喜欢的歌', 'ok');
      hud.setPlaying(false);
    }
  } catch (e) {
    console.error(e);
    hud.showError(`音频启动失败：${e.message}`);
  }
}

function handleAudioStatus(s) {
  if (!s || !s.type) return;
  if (s.type === 'error') {
    hud.showError(s.message);
    hud.hideLoading();   // 出错也要关遮罩，不能把人关在加载页里
    return;
  }
  if (s.type === 'ready') {
    // ready = 加载结束：进度归零 + 关掉全屏遮罩（此前漏了这步，
    // 遮罩 88% 不透明盖住整个画面——「一片白光什么都看不见」的根因）
    hud.setProgress(null);
    hud.hideLoading();
    hud.setStatus(s.message, 'ok');
    return;
  }
  if (s.message) {
    hud.setStatus(s.message, 'info');
    if (s.type === 'loading' && s.progress != null) {
      hud.showLoading('正在加载音频');
      hud.setProgress(s.progress);
    }
  }
}

// 切换场景：遮屏盖住 → 换几何 → 换音频 → 揭幕。
// 音频不必等几何，但它要重新拉 IR，所以先在遮屏里起，揭幕时已经就绪。
async function switchScene(nextIndex) {
  if (switching || !started) return;
  if (nextIndex === sceneIndex) return;
  switching = true;
  const next = SCENES[nextIndex];
  const wasPlaying = !!audio?.getState().playing;

  try {
    hud.fadeOut(460, next.label);
    await new Promise((r) => setTimeout(r, 460));

    teardownScene();
    mountScene(next);
    // 新场景进来时清掉 UI 模式：否则还是冻结状态，玩家会以为卡死
    if (uiMode) {
      uiMode = false;
      document.body.classList.remove('is-ui-mode');
    }
    sceneIndex = nextIndex;
    controller.setEnabled(true);
    controller.resume();

    if (audio) {
      hud.setStatus(`正在切换到${next.label}`);
      try {
        await audio.loadScene(next.id);
        audio.setListener(controller.position.x, controller.position.z);
        if (wasPlaying) await audio.play();
      } catch (e) {
        hud.showError(`音频切换失败：${e.message}`);
      }
    }
    // 环境声跟着场景换。任何失败只提示，不打断切换
    if (ambience) {
      try {
        await ambience.loadScene(next.id, SCENE_AMBIENCE[next.id] || []);
      } catch (e) {
        console.warn('[ambience] 切换失败', e);
      }
    }
    // 导览/对比是场景内状态，切场景一律取消
    cancelTour();
    cancelCompare();

    hud.setStatus(next.caption, 'ok');
  } finally {
    await hud.fadeIn(480);
    switching = false;
  }
}

async function togglePlay() {
  if (!audio) return;
  try {
    if (audio.getState().playing) { audio.pause(); hud.setPlaying(false); }
    else { await audio.play(); hud.setPlaying(true); }
  } catch (e) { hud.showError(e.message); }
}

/* 切后台默认暂停：主人拍板——切走就停，想后台听要手动开许可。
 * visibilitychange 覆盖切标签页/锁屏，blur 覆盖切窗口。 */
document.addEventListener('visibilitychange', () => {
  if (document.hidden && !bgPlayEnabled && audio?.getState().playing) {
    audio.pause();
    hud.setPlaying(false);
    hud.setStatus('已暂停（切回了前台）· 想后台听请开「后台播放」');
  }
});
window.addEventListener('blur', () => {
  if (!bgPlayEnabled && audio?.getState().playing) {
    audio.pause();
    hud.setPlaying(false);
  }
});

/* ------------------------------------------------------------ 导览模式 */
/* 沿 TOUR_PATHS 逐站自动行走。任何 WASD 输入即取消（键盘监听里调 cancelTour）。 */

function cancelTour() {
  if (!tour) return;
  clearTimeout(tour.timer);
  tour = null;
  hud.setTourLabel('');
  controller?.setEnabled(true);
}

function startTour() {
  if (!started || switching || !controller) return;
  if (compare) cancelCompare();
  const path = TOUR_PATHS[SCENES[sceneIndex].id];
  if (!path || !path.length) return;
  if (tour) { cancelTour(); return; } // 再按一次 G = 取消
  tour = { index: -1, timer: 0 };
  hud.setTourLabel('导览中 · 按 WASD 退出');
  nextTourStop();
}

function nextTourStop() {
  if (!tour) return;
  tour.index++;
  const path = TOUR_PATHS[SCENES[sceneIndex].id];
  if (tour.index >= path.length) {
    cancelTour();
    hud.setStatus('导览结束', 'ok');
    return;
  }
  const stop = path[tour.index];
  controller.reset([stop.pos[0], controller.position.y, stop.pos[2]], controller.camera.rotation.y);
  hud.setTourLabel(stop.say);
  tour.timer = setTimeout(nextTourStop, 6000); // 每站停 6 秒
}

/* ------------------------------------------------------------ 快速对比 */
/* 依次瞬移到本场景各分区各听 2 秒后回原位。期间禁移动。 */

function cancelCompare() {
  if (!compare) return;
  clearTimeout(compare.timer);
  if (controller && compare.savedPos) {
    controller.reset(compare.savedPos, compare.savedYaw);
  }
  compare = null;
  hud.setCompareIndex('');
  controller?.setEnabled(true);
}

function startCompare() {
  if (!started || switching || !controller) return;
  if (tour) cancelTour();
  if (compare) { cancelCompare(); return; } // 再按一次 C = 取消
  const zones = audio?.zones || [];
  if (!zones.length) return;
  compare = {
    index: 0,
    timer: 0,
    savedPos: controller.position.toArray(),
    savedYaw: controller.camera.rotation.y,
  };
  controller.setEnabled(false); // 期间禁移动
  compareStep();
}

function compareStep() {
  if (!compare) return;
  const zones = audio.zones;
  if (compare.index >= zones.length) {
    cancelCompare();
    hud.setStatus('对比结束', 'ok');
    return;
  }
  const z = zones[compare.index];
  controller.reset([z.position[0], controller.position.y, z.position[2]], controller.camera.rotation.y);
  hud.setCompareIndex(`对比 ${compare.index + 1}/${zones.length} · ${z.label || z.id}`);
  compare.index++;
  compare.timer = setTimeout(compareStep, 2000); // 每站听 2 秒
}

/* ------------------------------------------------------------ 纯听觉 */

function toggleAudioOnly() {
  audioOnly = !audioOnly;
  hud.setAudioOnly(audioOnly);
  // body 同步标记：verify/外部脚本靠它断言模式状态
  document.body.classList.toggle('is-audio-only', audioOnly);
}

/* ------------------------------------------------------------ 每帧 */

function updateZone() {
  if (!audio) return;
  const weights = audio.getState().weights;
  const nearest = Object.entries(weights).sort((a, b) => b[1] - a[1])[0];
  if (nearest && nearest[0] !== activeZone) {
    activeZone = nearest[0];
    const label = audio.zones.find((z) => z.id === activeZone)?.label || activeZone;
    hud.setZone(label, ZONE_HINTS[SCENES[sceneIndex].id]?.[activeZone] || '');
  }
  hud.setWeights(weights);
  // 物理量：RT60 按权重实时混合——这不是摆设，是把「走到哪里听哪里」
  // 的声学事实直接摆在眼前（提案「量化呈现」承诺）。
  const phy = SCENE_PHYSICS[SCENES[sceneIndex].id];
  if (phy) {
    let mixed = 0;
    for (const z of audio.zones) {
      const w = weights[z.id] || 0;
      const rt = z.rt60 ?? (z.def && z.def.rt60);
      if (Number.isFinite(rt)) mixed += w * rt;
    }
    if (!Number.isFinite(mixed)) {
      // zones 对象上没有 rt60 时退回 zones.json 的静态值兜底
      mixed = 0;
      for (const z of audio.zones) mixed += (weights[z.id] || 0) * (z.rtOctave ? z.rt60 : 0);
    }
    hud.setPhysics({ rt60: mixed, volume: phy.volume, material: phy.material });
  }
}

// 重新锁定指针。
// 原来只在 canvas 上监听 click，但 ESC 退出后鼠标可见，玩家往往点在 HUD 面板上，
// 而面板 pointer-events 是 auto，事件被面板吃掉、传不到 canvas，锁定就永远不回来。
// 改到 document 捕获阶段：先让 HUD 处理自己的按钮，剩下的任何点击都去锁指针。
let lastLockAttempt = 0;
function tryRelock() {
  if (!started || switching) return;
  if (document.pointerLockElement === canvas) return;
  if (curtainOpaque()) return; // 遮屏期间不抢指针
  const now = performance.now();
  if (now - lastLockAttempt < 400) return; // 防连点
  lastLockAttempt = now;
  controller?.lock();
}

function curtainOpaque() {
  const c = document.querySelector('.hud-curtain');
  return !!c && c.classList.contains('is-on');
}

// 捕获阶段挂在 document 上：真实按钮（播放/上传/换空间）会先走自己的 handler，
// 我们只在事件没有被标记为「已处理」时才抢锁。
document.addEventListener('click', (e) => {
  if (e.target?.closest?.('.hud-btn, .hud-range, .hud-track, .hud-panel--bar, input, button')) return;
  tryRelock();
}, true);

// 也允许直接点画面中间补锁，覆盖触控板/合成点击
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  if (e.target?.closest?.('.hud-btn, .hud-range, .hud-track, .hud-panel--bar, input, button')) return;
  tryRelock();
}, true);

// 光标状态。
//
// 关键改动：光标一律隐藏（CSS 里 #scene { cursor: none }），不再用
// "手掌 / 箭头" 表达状态。原因：
//   1. 第一人称漫游里光标挡在画面正中，本身就碍事
//   2. 浏览器在 pointer lock 失败时不会给任何视觉反馈，玩家只会看到
//      一个莫名其妙的手掌图标，不知道该怎么办
//   3. CSS 的 cursor 值表达不了"已锁定/未锁定"这个二元状态
// 现在改成：光标永远隐藏，锁定与否靠屏底提示条 + 准星亮度表达。
function setLockVisual(locked) {
  // 光标在所有模式下都隐藏（见 style.css 的 #scene { cursor: none }），
  // 所以不需要再用一个 class 去表达"锁定/未锁定"。
  // 暂停状态的反馈由 is-ui-mode（画面中央显示「已暂停」）承担。
  void locked;
}

// 鼠标模式：
//   'locked'   指针已锁定，移动鼠标即转视角（标准第一人称）
//   'drag'     指针锁定不可用，退化成按住左键拖拽
// 把模式显式告诉用户，避免「为什么我得按住才能转」这种困惑。
let pointerMode = 'drag';
let lockFailCount = 0;

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
  setLockVisual(locked);
  pointerMode = locked ? 'locked' : 'drag';
  if (locked) {
    lockFailCount = 0;
    hud.setStatus('');
  } else if (started) {
    hud.setStatus('鼠标已释放 · 点击画面继续');
  }
});

// 指针锁定失败。
// 有些环境（部分 Edge 版本、嵌入在受限容器里的页面）会持续拒绝 requestPointerLock。
// 连续失败 3 次就承认这个事实，明确告诉用户走拖拽模式，而不是让他一直点。
document.addEventListener('pointerlockerror', () => {
  setLockVisual(false);
  lockFailCount++;
  if (!started) return;

  // 这个环境拿不到指针锁定（典型情况：artifact 页面在 iframe 里，
  // 父页没给 allow="pointer-lock"，浏览器会硬拒绝）。
  // 失败一次就切到「免按住转向」：光标隐藏，移动鼠标即转视角，
  // 靠近窗口边缘自动归位，手感接近指针锁定。
  if (lockFailCount >= 1 && !controller?.isFreeLook?.()) {
    pointerMode = 'freelook';
    controller?.setFreeLook(true);
    hud.setStatus('已开启免按住转向 · 直接移动鼠标即可转视角');
    return;
  }
  pointerMode = 'freelook';
  if (lockFailCount >= 4) {
    hud.setStatus('移动鼠标转视角 · WASD 移动');
  }
});

/* ---------- ESC：暂停转向、放出鼠标 ----------
 *
 * 玩家需要 ESC 做什么：停下来、能看见鼠标、能点 HUD（换场景、调音量、上传音乐）。
 *
 * 两种环境要分开处理：
 *   - 指针锁定成功的环境：ESC 由浏览器自己退出指针锁，我只要同步状态
 *   - 免按住模式（artifact 的 iframe 里）：没有指针锁，ESC 浏览器不管，
 *     必须自己拦
 * 所以统一在这里处理，按一下切换「转向中 ↔ 可操作」。
 */
function enterUiMode() {
  if (uiMode) return;
  uiMode = true;
  controller?.pause();
  controller?.setEnabled(false);   // 同时禁用 WASD，免得调滑块时角色乱跑
  document.body.classList.add('is-ui-mode');
  hud.setStatus('已暂停 · 点画面或再按 Esc 继续');
}

function exitUiMode() {
  if (!uiMode) return;
  uiMode = false;
  controller?.setEnabled(true);
  controller?.resume();
  document.body.classList.remove('is-ui-mode');
  hud.setStatus('');
}

window.addEventListener('keydown', (e) => {
  if (e.code !== 'Escape' || !started) return;
  // 指针锁定时 ESC 会先被浏览器用来退出锁，这里只管非锁定环境
  if (document.pointerLockElement) return;
  e.preventDefault();
  if (uiMode) exitUiMode();
  else enterUiMode();
});

// 模式键位：G 导览 / H 纯听觉 / C 快速对比。intro 卡开着时不响应。
window.addEventListener('keydown', (e) => {
  if (!started || e.repeat) return;
  if (!document.body.classList.contains('is-intro')) {
    if (e.code === 'KeyG') { e.preventDefault(); startTour(); return; }
    if (e.code === 'KeyH') { e.preventDefault(); toggleAudioOnly(); return; }
    if (e.code === 'KeyC') { e.preventDefault(); startCompare(); return; }
    // WASD 任何移动意图取消导览
    if (tour && ['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) cancelTour();
  }
});

// 在 UI 模式里点画面（不是点按钮）就恢复
canvas.addEventListener('click', () => {
  if (uiMode) exitUiMode();
});

// 切场景时如果停在 UI 模式，要清掉，否则新场景进来是冻结的


/* ---------- 画质自适应 ----------
 *
 * 同一个页面在 Chrome 上 60fps、在 Edge 上卡成幻灯片，根因是两个浏览器
 * 的 WebGL 后端路径不同（Chrome 走 ANGLE/D3D11 的直通，Edge 有时落到
 * 更慢的合成路径）。这不是代码 bug，是运行环境差异，只能自适应。
 *
 * 策略：连续 3 秒低于 40fps 就降一档，降到底为止；一直不回升
 * （因为回升会来回抖，玩家看到闪烁比看低画质更难受）。
 *   档 0：全部开启（GTAO 半分辨率 + bloom 半分辨率 + pixelRatio 1.5）
 *   档 1：关 bloom
 *   档 2：关 bloom + GTAO 降到 1/3 分辨率
 *   档 3：关 bloom + 关 GTAO + pixelRatio 1.0
 */
let qualityLevel = 0;
// 触屏设备从「关辉光」起步：手机 GPU 跑 GTAO+bloom 双全屏 pass 太吃力，
// 与其让玩家先经历卡顿再等自动降档，不如直接从档 1 起步（桌面不受影响）。
if (window.matchMedia?.('(hover: none) and (pointer: coarse)').matches) {
  qualityLevel = 1;
}
let lowStreak = 0;
const QUALITY_NAMES = ['全开', '关辉光', '低遮蔽', '最低'];

function adaptQuality() {
  if (!started || switching) return;
  // 页面在后台时 fps 会掉到 1，别误判
  if (document.hidden) { lowStreak = 0; return; }
  if (measuredFPS < 40) lowStreak++;
  else lowStreak = 0;
  if (lowStreak < 3 || qualityLevel >= 3) return;

  qualityLevel++;
  lowStreak = 0;
  applyQuality();
  console.info(`[perf] 帧率偏低（${measuredFPS.toFixed(0)}fps），画质降到「${QUALITY_NAMES[qualityLevel]}」`);
  hud.setStatus(`已自动降低画质以适应本机性能（${QUALITY_NAMES[qualityLevel]}）`);
}

function applyQuality() {
  const r = engine.renderer;
  if (qualityLevel >= 1) engine.setBloomEnabled(false);
  else engine.setBloomEnabled(authored?.lighting?.bloom !== false);

  if (engine.gtao) {
    engine.gtao.enabled = qualityLevel < 3;
    const div = qualityLevel >= 2 ? 3 : 2;
    const w = canvas.clientWidth || innerWidth;
    const h = canvas.clientHeight || innerHeight;
    engine.gtao.setSize(Math.max(1, Math.floor(w / div)), Math.max(1, Math.floor(h / div)));
  }

  r.setPixelRatio(Math.min(devicePixelRatio || 1, qualityLevel >= 3 ? 1.0 : 1.5));
}

const clock = new THREE.Clock();
let fpsFrames = 0;
let fpsElapsed = 0;
let measuredFPS = 0;
function frame() {
  requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;
  fpsFrames++;
  fpsElapsed += dt;
  if (fpsElapsed >= 1) {
    measuredFPS = fpsFrames / fpsElapsed;
    fpsFrames = 0;
    fpsElapsed = 0;
    adaptQuality();
  }
  // 纯听觉模式：跳过控制器与渲染省 GPU，音频/分区逻辑照常
  if (!audioOnly) {
    controller?.update(dt);
  } else {
    controller?.update(0); // 键盘状态不累积，位置冻结
  }
  if (audio && controller) {
    audio.setListener(controller.position.x, controller.position.z);
    ambience?.setListener(controller.position.x, 1.5, controller.position.z);
  }
  // 环绕音源：绕听者飞行 + 发光小球跟随。只有挂上音乐源后才动
  orbit?.update(dt, { x: controller?.position.x ?? 0, y: 1.5, z: controller?.position.z ?? 0 },
    authored?.orbit?.orbA, authored?.orbit?.orbB);
  authored?.update?.(elapsed, dt);
  shafts?.update(elapsed, camera);
  dust?.update(elapsed);
  updateZone();
  // 声音路径可视化：权重直接用音频引擎的实时值
  if (soundVis?.visible && audio) {
    soundVis.update(audio.getState().weights);
  }
  if (!audioOnly) engine.render(dt, elapsed);
}

/* ------------------------------------------------------------ 调试口 */

window.__acousticSpace = {
  scene,
  camera,
  get controller() { return controller; },
  get audio() { return audio; },
  get ambience() { return ambience; },
  get orbit() { return orbit; },
  get sceneData() { return authored; },
  get engine() { return engine; },
  get sceneIndex() { return sceneIndex; },
  scenes: SCENES.map((s) => ({ id: s.id, label: s.label })),
  start,
  switchScene,
  startTour,
  startCompare,
  toggleAudioOnly,
  get audioOnly() { return audioOnly; },
  get tourActive() { return !!tour; },
  get compareActive() { return !!compare; },
  get qualityLevel() { return qualityLevel; },
  get pointerMode() { return pointerMode; },
  adaptQuality,
  inspect() {
    let meshes = 0, triangles = 0;
    const materials = new Set();
    scene.traverse(o => {
      if (!o.isMesh) return;
      meshes++;
      const g = o.geometry;
      triangles += g?.index ? g.index.count / 3 : (g?.attributes?.position?.count || 0) / 3;
      for (const m of (Array.isArray(o.material) ? o.material : [o.material])) materials.add(m.uuid);
    });
    return {
      started,
      sceneId: SCENES[sceneIndex].id,
      switching,
      position: controller?.position.toArray() || null,
      zone: activeZone,
      audio: audio?.getState?.() || null,
      meshes,
      triangles,
      materials: materials.size,
      drawCalls: engine.renderer.info.render.calls,
      fps: measuredFPS,
      runtimeErrors: [...runtimeErrors],
      canvas: [canvas.width, canvas.height],
    };
  },
};
requestAnimationFrame(frame);
