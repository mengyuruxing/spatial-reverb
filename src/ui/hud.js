/**
 * 余响 · HUD
 * 纯 DOM 实现，不依赖任何框架。所有样式集中在 ./style.css。
 */
import './style.css';

// 分区列表由场景传入，不再写死——每个场景的 zone id 各不相同。
const DEFAULT_ZONES = [
  { id: 'entrance', label: '入口' },
  { id: 'nave', label: '中殿' },
  { id: 'side_aisle', label: '侧廊' },
  { id: 'altar', label: '祭坛' },
];

const HINT_HOLD = 8000; // 交互提示停留时长
const HINT_FADE = 900; // 淡出时长
const ERROR_HOLD = 4600; // 错误 toast 停留时长

const ICONS = Object.freeze({
  play:
    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" focusable="false">' +
    '<path d="M8.4 5.4 18 12 8.4 18.6Z" fill="currentColor"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" focusable="false">' +
    '<rect x="8.2" y="5.4" width="2.5" height="13.2" fill="currentColor"/>' +
    '<rect x="13.3" y="5.4" width="2.5" height="13.2" fill="currentColor"/></svg>',
  fullscreen:
    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" focusable="false" ' +
    'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round">' +
    '<path d="M4.5 9.2V4.5h4.7M19.5 9.2V4.5h-4.7M4.5 14.8v4.7h4.7M19.5 14.8v4.7h-4.7"/></svg>',
  up:
    '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false" ' +
    'fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M6 14.5 12 8.5l6 6"/></svg>',
  down:
    '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false" ' +
    'fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M6 9.5 12 15.5l6-6"/></svg>',
  left:
    '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false" ' +
    'fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M14.5 6 8.5 12l6 6"/></svg>',
  right:
    '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false" ' +
    'fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M9.5 6l6 6-6 6"/></svg>',
});

function clamp01(value) {
  const n = typeof value === 'number' ? value : parseFloat(value);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function resolveRoot(root) {
  if (typeof root === 'string') return document.querySelector(root) || document.body;
  if (root && root.nodeType === 1) return root;
  return document.body;
}

/**
 * @param {Element|string} root 挂载点
 * @param {object} callbacks {onStart,onResumeAudio,onVolume,onWet,onFile,onHelp,onFullscreen,onTogglePlay,onMove}
 */
export function createHUD(root, callbacks = {}) {
  const host = resolveRoot(root);
  const cb = callbacks || {};

  const disposers = [];
  const timers = new Set();

  const later = (fn, ms) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
    return id;
  };

  const on = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    disposers.push(() => target.removeEventListener(type, handler, options));
  };

  // ---------- 根容器 ----------
  const hud = el('div', 'hud');
  hud.setAttribute('role', 'region');
  hud.setAttribute('aria-label', '余响 空间音效界面');

  // ---------- 左上：标题 ----------
  const topLeft = el('div', 'hud-panel hud-panel--title');
  const title = el('div', 'hud-title', '余响');
  const subtitle = el('div', 'hud-subtitle', 'SPATIAL REVERB STUDY / 01 CATHEDRAL');
  const status = el('div', 'hud-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  topLeft.append(title, subtitle, status);

  // ---------- 右上：帮助 / 全屏 ----------
  const topRight = el('div', 'hud-panel hud-panel--tools');

  const helpBtn = el('button', 'hud-icon-btn hud-btn', '?');
  helpBtn.type = 'button';
  helpBtn.setAttribute('aria-label', '帮助');
  helpBtn.title = '帮助';

  const fsBtn = el('button', 'hud-icon-btn hud-btn');
  fsBtn.type = 'button';
  fsBtn.setAttribute('aria-label', '切换全屏');
  fsBtn.title = '切换全屏';
  fsBtn.innerHTML = ICONS.fullscreen;

  // 切换场景：点「换空间」弹出列表，点选目标空间后回调 onPickScene。
  // 原来的循环切换（每次下一个）在四个场景下要连点，列表更直接。
  const sceneBtn = el('button', 'hud-btn hud-scene-btn', '换空间');
  sceneBtn.type = 'button';
  sceneBtn.setAttribute('aria-label', '切换空间');
  sceneBtn.title = '切换空间 (Tab)';

  // 场景列表弹层：竖排按钮，逐项回调 onPickScene(序号)
  const sceneMenu = el('div', 'hud-scene-menu');
  sceneMenu.hidden = true;
  sceneMenu.setAttribute('role', 'menu');
  const sceneEntries = [];
  const toggleSceneMenu = (force) => {
    const show = force != null ? force : sceneMenu.hidden;
    sceneMenu.hidden = !show;
    sceneBtn.classList.toggle('is-active', show);
  };
  on(sceneBtn, 'click', (e) => {
    e.currentTarget.blur();
    toggleSceneMenu();
  });
  on(window, 'keydown', (e) => {
    if (e.code === 'Escape') toggleSceneMenu(false);
  });

  // ---------- 环绕面板（8D）----------
  // 星环厅的主角控件：开关 + 速度 + 路径 + 双源。
  // 任意场景可用（音源绕「听者」飞），但只有星环厅给它发光小球。
  const orbitPanel = el('div', 'hud-panel hud-panel--orbit');
  const orbitHead = el('div', 'hud-orbit-head');
  const orbitToggle = el('button', 'hud-btn hud-orbit-toggle', '环绕');
  orbitToggle.type = 'button';
  orbitToggle.setAttribute('aria-label', '开关 8D 环绕');
  orbitToggle.title = '8D 环绕 (O)';
  orbitHead.append(orbitToggle, el('span', 'hud-orbit-badge', '8D'));

  const orbitBody = el('div', 'hud-orbit-body');
  const speedLabel = el('div', 'hud-orbit-row');
  speedLabel.append(el('span', 'hud-orbit-name', '速度'));
  const speedInput = el('input', 'hud-orbit-speed');
  speedInput.type = 'range';
  speedInput.min = '0.05';
  speedInput.max = '1.2';
  speedInput.step = '0.05';
  speedInput.value = '0.35';
  speedLabel.append(speedInput);

  const pathRow = el('div', 'hud-orbit-row');
  pathRow.append(el('span', 'hud-orbit-name', '路径'));
  const pathCircle = el('button', 'hud-btn hud-orbit-path is-active', '圆圈');
  pathCircle.type = 'button';
  const pathLiss = el('button', 'hud-btn hud-orbit-path', '8字');
  pathLiss.type = 'button';
  pathRow.append(pathCircle, pathLiss);

  const dualRow = el('div', 'hud-orbit-row');
  dualRow.append(el('span', 'hud-orbit-name', '双声道对转'));
  const dualToggle = el('button', 'hud-btn hud-orbit-dual', '关');
  dualToggle.type = 'button';
  dualRow.append(dualToggle);

  orbitBody.append(speedLabel, pathRow, dualRow);
  orbitPanel.append(orbitHead, orbitBody);
  orbitBody.hidden = true;   // 点「环绕」才展开
  orbitPanel.hidden = true;  // 只有星环厅显示（setOrbitScene 控制）

  let orbitOn = false;
  // 环绕面板只在星环厅展开：其他场景音源没挂飞行路径，控件出来是死的。
  // hud.setScene 时联动收起/恢复。
  const setOrbitScene = (sceneId) => {
    orbitPanel.hidden = sceneId !== 'ring';
    if (sceneId !== 'ring' && orbitOn) {
      setOrbitUI(false);
      if (typeof cb.onOrbitToggle === 'function') cb.onOrbitToggle(false);
    }
  };
  const setOrbitUI = (on) => {
    orbitOn = !!on;
    orbitToggle.classList.toggle('is-active', orbitOn);
    orbitToggle.textContent = orbitOn ? '环绕中' : '环绕';
    orbitBody.hidden = !orbitOn;
  };
  on(orbitToggle, 'click', (e) => {
    e.currentTarget.blur();
    const next = !orbitOn;
    setOrbitUI(next);
    if (typeof cb.onOrbitToggle === 'function') cb.onOrbitToggle(next);
  });
  on(speedInput, 'input', () => {
    if (typeof cb.onOrbitSpeed === 'function') cb.onOrbitSpeed(Number(speedInput.value));
  });
  const setPathUI = (mode) => {
    pathCircle.classList.toggle('is-active', mode === 'circle');
    pathLiss.classList.toggle('is-active', mode === 'lissajous');
  };
  on(pathCircle, 'click', () => { setPathUI('circle'); if (typeof cb.onOrbitPath === 'function') cb.onOrbitPath('circle'); });
  on(pathLiss, 'click', () => { setPathUI('lissajous'); if (typeof cb.onOrbitPath === 'function') cb.onOrbitPath('lissajous'); });
  on(dualToggle, 'click', () => {
    const next = dualToggle.textContent === '关';
    dualToggle.textContent = next ? '开' : '关';
    dualToggle.classList.toggle('is-active', next);
    if (typeof cb.onOrbitDual === 'function') cb.onOrbitDual(next);
  });

  // 后台播放许可：默认关。切后台/切窗口自动暂停，手动开了才后台播
  const bgBtn = el('button', 'hud-btn hud-bg-btn', '后台播放:关');
  bgBtn.type = 'button';
  bgBtn.setAttribute('aria-label', '后台播放许可');
  bgBtn.title = '允许切到别的窗口/后台时继续播放';
  let bgOn = false;
  on(bgBtn, 'click', (e) => {
    e.currentTarget.blur();
    bgOn = !bgOn;
    bgBtn.textContent = bgOn ? '后台播放:开' : '后台播放:关';
    bgBtn.classList.toggle('is-active', bgOn);
    if (typeof cb.onBgPlayToggle === 'function') cb.onBgPlayToggle(bgOn);
  });

  // 声束可视化：独立开关（所有场景可用）+ 长面板滑杆
  const visBtn = el('button', 'hud-btn hud-vis-btn', '声束');
  visBtn.type = 'button';
  visBtn.setAttribute('aria-label', '声音路径可视化');
  visBtn.title = '声音路径可视化';

  const visPanel = el('div', 'hud-panel hud-panel--vis');
  const visRow = el('div', 'hud-orbit-row');
  visRow.append(el('span', 'hud-orbit-name', '透明度'));
  const visOpacity = el('input', 'hud-orbit-speed');
  visOpacity.type = 'range';
  visOpacity.min = '0.02';
  visOpacity.max = '0.8';
  visOpacity.step = '0.02';
  visOpacity.value = '0.2';
  visRow.append(visOpacity);
  visPanel.append(visRow);
  visPanel.hidden = true;   // 点「声束」才展开

  on(visBtn, 'click', (e) => {
    e.currentTarget.blur();
    const next = !visBtn.classList.contains('is-active');
    visBtn.classList.toggle('is-active', next);
    visPanel.hidden = !next;
    if (typeof cb.onVisToggle === 'function') cb.onVisToggle(next);
  });
  on(visOpacity, 'input', () => {
    if (typeof cb.onVisOpacity === 'function') cb.onVisOpacity(Number(visOpacity.value));
  });

  topRight.append(visBtn, bgBtn, sceneBtn, helpBtn, fsBtn);
  topRight.append(sceneMenu);
  topRight.append(visPanel);
  topRight.append(orbitPanel);

  // ---------- 准星 ----------
  const crosshair = el('div', 'hud-crosshair');
  // 固定第三人称视角，不显示第一人称准星。
  crosshair.hidden = true;
  crosshair.append(el('span', 'hud-crosshair-ring'), el('span', 'hud-crosshair-dot'));

  // ---------- 交互提示 ----------
  const hint = el('div', 'hud-hint');
  hint.setAttribute('role', 'note');
  hint.textContent = 'WASD 移动 · Shift 快走 · 固定跟随视角';

  // ---------- 左下：位置 + 权重 ----------
  const zonePanel = el('div', 'hud-panel hud-panel--zone');
  const zoneLabel = el('div', 'hud-zone-label', '');
  const zoneHint = el('div', 'hud-zone-hint', '');
  const weightsWrap = el('div', 'hud-weights');
  const weightBars = new Map();
  const weightValues = new Map();
  let zoneOrder = DEFAULT_ZONES.map((z) => z.id);

  // 重建权重条：切换场景时 zone id 会变，行数和名字都得跟着换。
  function rebuildWeights(list) {
    const defs = Array.isArray(list) && list.length ? list : DEFAULT_ZONES;
    zoneOrder = defs.map((z) => z.id);
    weightBars.clear();
    weightValues.clear();
    weightsWrap.replaceChildren();
    defs.forEach((z) => {
      const row = el('div', 'hud-weight');
      const name = el('span', 'hud-weight-name', z.label || z.id);
      const track = el('span', 'hud-weight-track');
      const fill = el('i', 'hud-weight-fill');
      const value = el('span', 'hud-weight-value', '0%');
      track.append(fill);
      row.append(name, track, value);
      weightsWrap.append(row);
      weightBars.set(z.id, fill);
      weightValues.set(z.id, value);
    });
  }
  rebuildWeights(DEFAULT_ZONES);

  zonePanel.append(zoneLabel, zoneHint, weightsWrap);

  // ---------- 物理量显示 ----------
  // 数值由调用方混合后传入（zones.json 权重混合 RT60），HUD 只负责展示。
  const physics = el('div', 'hud-physics');
  physics.hidden = true;
  physics.setAttribute('aria-hidden', 'true');

  const physicsRt60 = el('span', 'hud-physics-value', '0.00 s');
  const physicsVolume = el('span', 'hud-physics-value', '— m³');
  const physicsMaterial = el('span', 'hud-physics-value', '—');

  const physicsRow1 = el('div', 'hud-physics-row');
  physicsRow1.append(el('span', 'hud-physics-label', '混响'), physicsRt60);
  const physicsRow2 = el('div', 'hud-physics-row');
  physicsRow2.append(el('span', 'hud-physics-label', '体积'), physicsVolume);
  const physicsRow3 = el('div', 'hud-physics-row');
  physicsRow3.append(el('span', 'hud-physics-label', '主材质'), physicsMaterial);
  physics.append(physicsRow1, physicsRow2, physicsRow3);

  zonePanel.append(physics);

  // ---------- 错误 toast ----------
  const toast = el('div', 'hud-toast');
  toast.setAttribute('role', 'alert');

  // ---------- 底部控制条 ----------
  const bar = el('div', 'hud-panel hud-panel--bar');

  const playBtn = el('button', 'hud-icon-btn hud-btn hud-play');
  playBtn.type = 'button';
  playBtn.setAttribute('aria-label', '播放');
  playBtn.title = '播放 / 暂停 (空格)';
  playBtn.innerHTML = ICONS.play;

  const trackBox = el('div', 'hud-track');
  const trackName = el('span', 'hud-track-name', '未载入音乐');
  const progress = el('span', 'hud-progress');
  const progressFill = el('i', 'hud-progress-fill');
  progress.append(progressFill);
  trackBox.append(trackName, progress);

  const volumeWrap = el('label', 'hud-slider');
  volumeWrap.append(el('span', 'hud-slider-name', '音量'));
  const volumeInput = el('input', 'hud-range');
  volumeInput.type = 'range';
  volumeInput.min = '0';
  volumeInput.max = '1';
  volumeInput.step = '0.01';
  volumeInput.value = '0.8';
  volumeInput.setAttribute('aria-label', '音量');
  const volumeValue = el('span', 'hud-slider-value', '80%');
  volumeWrap.append(volumeInput, volumeValue);

  const wetWrap = el('label', 'hud-slider');
  wetWrap.append(el('span', 'hud-slider-name', '干湿'));
  const wetInput = el('input', 'hud-range');
  wetInput.type = 'range';
  wetInput.min = '0';
  wetInput.max = '1';
  wetInput.step = '0.01';
  wetInput.value = '0.5';
  wetInput.setAttribute('aria-label', '干湿混合');
  const wetValue = el('span', 'hud-slider-value', '50%');
  wetWrap.append(wetInput, wetValue);

  const uploadBtn = el('button', 'hud-btn hud-upload', '上传音乐');
  uploadBtn.type = 'button';
  uploadBtn.setAttribute('aria-label', '上传音乐');

  const fileInput = el('input', 'hud-file');
  fileInput.type = 'file';
  // 不用 'audio/*'：安卓 Chrome 会把录音机当首选处理器，选择器被劫持。
  // 明确列扩展名，正常走文件选择器。
  fileInput.accept = '.mp3,.wav,.ogg,.m4a,.flac,.aac,audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/flac';
  fileInput.hidden = true;

  bar.append(playBtn, trackBox, volumeWrap, wetWrap, uploadBtn, fileInput);

  // ---------- 移动端 ----------
  const mobile = el('div', 'hud-mobile');
  const mobileNote = el('div', 'hud-mobile-note', '建议使用桌面浏览器与耳机');
  const dpad = el('div', 'hud-dpad');
  const dpadButtons = [];

  const DIRS = [
    { dir: 'forward', icon: ICONS.up, label: '向前', cls: 'is-up' },
    { dir: 'back', icon: ICONS.down, label: '向后', cls: 'is-down' },
    { dir: 'left', icon: ICONS.left, label: '向左', cls: 'is-left' },
    { dir: 'right', icon: ICONS.right, label: '向右', cls: 'is-right' },
  ];

  // 触屏方向键的释放必须万无一失：一旦漏掉 release，moveOverride 是覆盖式
  // 的（一次只记一个方向），那个方向就永远按住、人一直走到墙为止。
  // 三重保险：①不用 setPointerCapture（它会把后续事件重定向，pointerleave
  // 在部分浏览器上不可靠）②按钮自身 up/cancel/leave ③window 级兜底——
  // 任何指针抬起/取消都全量清零，由 onMove 回调自己幂等处理。
  const mobileMoveState = { forward: false, back: false, left: false, right: false };
  DIRS.forEach((item) => {
    const btn = el('button', `hud-dpad-btn ${item.cls} hud-btn`);
    btn.type = 'button';
    btn.setAttribute('aria-label', item.label);
    btn.innerHTML = item.icon;
    const press = (active) => {
      if (mobileMoveState[item.dir] === active) return; // 幂等：重复通知不重复发
      mobileMoveState[item.dir] = active;
      btn.classList.toggle('is-active', active);
      if (typeof cb.onMove === 'function') cb.onMove(item.dir, active);
    };
    on(btn, 'pointerdown', (e) => {
      e.preventDefault();
      press(true);
    });
    on(btn, 'pointerup', () => press(false));
    on(btn, 'pointercancel', () => press(false));
    on(btn, 'pointerleave', () => press(false));
    on(btn, 'pointerenter', (e) => {
      // 手指按住滑过按钮：只有已在按下的指针才触发移动（防悬停误触）
      if (e.buttons > 0 || e.pointerType === 'touch') {
        if (mobileMoveState[item.dir]) press(true);
      }
    });
    dpadButtons.push(btn);
    dpad.append(btn);
  });
  // window 级兜底：手指在任何地方抬起都清空全部方向。
  // 正常路径 pointerup 已处理；这里只兜「事件被吞」的极端情况。
  const releaseAll = () => {
    for (const item of DIRS) {
      if (mobileMoveState[item.dir]) {
        mobileMoveState[item.dir] = false;
        if (typeof cb.onMove === 'function') cb.onMove(item.dir, false);
      }
    }
  };
  on(window, 'pointerup', releaseAll);
  on(window, 'pointercancel', releaseAll);
  on(window, 'blur', releaseAll);

  const mobileLook = el('div', 'hud-mobile-look', '摇杆或方向键移动 · 镜头固定跟随');
  mobile.append(mobileNote, dpad, mobileLook);

  // 「建议使用桌面浏览器」提示条：只给进来最初 8 秒看，之后淡出。
  // 原来常驻漂浮在画面正中，非常影响观感。
  mobileNote.classList.add('is-visible');
  setTimeout(() => {
    mobileNote.classList.add('is-fading');
    setTimeout(() => {
      mobileNote.classList.remove('is-visible', 'is-fading');
      mobileNote.classList.add('is-gone');
    }, 900);
  }, 8000);

  // 竖屏引导：手机竖屏时盖一层「请横屏」提示（体验设计就是横屏第一人称，
  // 竖屏视野太窄）。横屏或桌面自动消失。不强制旋转——浏览器没这个权限。
  const rotateHint = el('div', 'hud-rotate-hint');
  rotateHint.setAttribute('role', 'status');
  const rotateCard = el('div', 'hud-rotate-card');
  rotateCard.append(
    el('div', 'hud-rotate-icon', '◫'),
    el('div', 'hud-rotate-title', '请横屏使用'),
    el('div', 'hud-rotate-text', '转动手机横过来，体验更完整。仍要竖屏可点击继续。'),
  );
  const rotateGo = el('button', 'hud-btn hud-rotate-go', '仍要竖屏继续');
  rotateGo.type = 'button';
  rotateCard.append(rotateGo);
  rotateHint.append(rotateCard);

  const updateRotateHint = () => {
    const isTouch = hud.classList.contains('is-touch');
    const isPortrait = window.innerHeight > window.innerWidth;
    // 用户点过「继续」后本次会话不再打扰，转回横屏再重置
    if (isTouch && isPortrait && !rotateHint.dataset.dismissed) {
      rotateHint.classList.add('is-visible');
    } else if (!isPortrait) {
      delete rotateHint.dataset.dismissed;
      rotateHint.classList.remove('is-visible');
    }
  };
  on(rotateGo, 'click', () => {
    rotateHint.dataset.dismissed = '1';
    rotateHint.classList.remove('is-visible');
  });
  hud.append(rotateHint);
  window.addEventListener('resize', updateRotateHint);
  window.addEventListener('orientationchange', updateRotateHint);

  // ---------- Intro 卡片 ----------
  const intro = el('div', 'hud-intro');
  const introCard = el('div', 'hud-intro-card');
  introCard.setAttribute('role', 'group');
  introCard.setAttribute('aria-label', '开始说明');

  const introTitle = el('h1', 'hud-intro-title', '余响');
  const introLead = el(
    'p',
    'hud-intro-lead',
    '在六个空间里移动，听同一首歌的混响、清晰度与方向如何改变。'
  );
  const introKeys = el('ul', 'hud-intro-keys');
  [
    ['WASD', '移动'],
    ['固定跟随镜头', '观察四周'],
    ['Shift', '快走'],
    ['Esc', '暂停 / 操作面板'],
  ].forEach((pair) => {
    const li = el('li', 'hud-intro-key');
    li.append(el('span', 'hud-kbd', pair[0]), el('span', 'hud-key-text', pair[1]));
    introKeys.append(li);
  });

  const startBtn = el('button', 'hud-btn hud-start', '进 入');
  startBtn.type = 'button';
  startBtn.setAttribute('aria-label', '进入空间');

  introCard.append(introTitle, introLead, introKeys, startBtn);
  intro.append(introCard);

  // ---------- Loading 遮罩 ----------
  const loading = el('div', 'hud-loading');
  const loadingText = el('div', 'hud-loading-text', '正在构建空间');
  const loadingTrack = el('div', 'hud-loading-track');
  loadingTrack.append(el('i', 'hud-loading-fill'));
  loading.append(loadingText, loadingTrack);

  // ---------- 遮屏（全屏黑场，切换场景用） ----------
  // 独立于 loading：loading 是半透明带进度条，遮屏是不透明的，切换场景时
  // 必须完全挡住，否则会看到几何体瞬间换掉的破绽。
  const curtain = el('div', 'hud-curtain');
  curtain.setAttribute('aria-hidden', 'true');
  const curtainLabel = el('div', 'hud-curtain-label', '');
  curtain.append(curtainLabel);

  // ---------- 帮助弹窗（原生 dialog，Esc 原生关闭，无需再绑） ----------
  const helpDialog = el('dialog', 'hud-dialog');
  const helpCard = el('div', 'hud-dialog-card');
  const helpTitle = el('h2', 'hud-dialog-title', '操作说明');
  const helpKeys = el('dl', 'hud-dialog-keys');
  [
    ['WASD', '移动'],
    ['固定跟随镜头', '第三人称观察'],
    ['Shift', '快走'],
    ['空格', '播放 / 暂停'],
    ['Tab', '换空间'],
    ['G', '导览模式'],
    ['H', '纯听觉模式'],
    ['C', '快速对比'],
    ['Esc', '暂停 / 操作面板'],
  ].forEach((pair) => {
    helpKeys.append(
      el('dt', 'hud-kbd', pair[0]),
      el('dd', 'hud-dialog-key-text', pair[1])
    );
  });
  const helpTip = el('p', 'hud-dialog-tip', '建议佩戴耳机');
  const helpClose = el('button', 'hud-btn hud-dialog-close', '关 闭');
  helpClose.type = 'button';
  helpCard.append(helpTitle, helpKeys, helpTip, helpClose);
  helpDialog.append(helpCard);

  // ---------- 纯听觉模式：四角细线框 + 中央提示 ----------
  const audioOnlyOverlay = el('div', 'hud-audio-only');
  audioOnlyOverlay.setAttribute('aria-hidden', 'true');
  const audioOnlyNote = el('div', 'hud-audio-only-note', '纯听觉模式 · 画面已关闭');
  audioOnlyOverlay.append(audioOnlyNote);

  // ---------- 导览提示（zone 面板上方浮出） ----------
  const tourLabel = el('div', 'hud-tour-label');
  tourLabel.setAttribute('role', 'note');
  tourLabel.hidden = true;

  // ---------- 对比胶囊（底 bar 左侧） ----------
  const comparePill = el('div', 'hud-compare-pill');
  comparePill.hidden = true;

  // ---------- 纯听觉小按钮（无头测试用） ----------
  const audioOnlyBtn = el('button', 'hud-btn hud-audio-only-btn', '纯听觉');
  audioOnlyBtn.type = 'button';
  audioOnlyBtn.setAttribute('aria-label', '切换纯听觉模式');
  audioOnlyBtn.title = '纯听觉模式 (H)';

  // ---------- 组装 ----------
  hud.append(
    topLeft,
    topRight,
    crosshair,
    hint,
    tourLabel,
    zonePanel,
    mobile,
    toast,
    comparePill,
    bar,
    audioOnlyBtn,
    intro,
    loading,
    curtain,
    audioOnlyOverlay,
    helpDialog
  );
  host.append(hud);

  // ---------- 状态 ----------
  let playing = false;
  let hintTimer = null;
  let hintFadeTimer = null;

  const setSliderFill = (input, value) => {
    const v = clamp01(value);
    input.style.setProperty('--p', String(v));
  };

  const setPlayingUI = (isPlaying) => {
    playing = !!isPlaying;
    playBtn.innerHTML = playing ? ICONS.pause : ICONS.play;
    playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
    playBtn.classList.toggle('is-playing', playing);
    hud.classList.toggle('is-playing', playing);
  };

  const showHint = () => {
    if (hintTimer) clearTimeout(hintTimer);
    if (hintFadeTimer) clearTimeout(hintFadeTimer);
    hint.classList.remove('is-fading');
    hint.classList.add('is-visible');
    hintTimer = later(() => {
      hint.classList.add('is-fading');
      hintFadeTimer = later(() => {
        hint.classList.remove('is-visible', 'is-fading');
      }, HINT_FADE);
    }, HINT_HOLD);
  };

  const hideHint = () => {
    if (hintTimer) clearTimeout(hintTimer);
    if (hintFadeTimer) clearTimeout(hintFadeTimer);
    hint.classList.remove('is-visible', 'is-fading');
  };

  const showIntroUI = () => {
    intro.classList.remove('hidden');
    hud.classList.remove('is-playing');
    hud.classList.add('is-intro-open');
    hideHint();
  };

  const hideIntroUI = () => {
    intro.classList.add('hidden');
    hud.classList.remove('is-intro-open');
    showHint();
  };

  const togglePlay = () => {
    const next = !playing;
    setPlayingUI(next);
    if (typeof cb.onResumeAudio === 'function') cb.onResumeAudio();
    if (typeof cb.onTogglePlay === 'function') cb.onTogglePlay(next);
  };

  // ---------- 事件 ----------
  on(playBtn, 'click', (e) => {
    e.currentTarget.blur();
    togglePlay();
  });

  on(uploadBtn, 'click', (e) => {
    e.currentTarget.blur();
    fileInput.click();
  });

  on(fileInput, 'change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    trackName.textContent = file.name.replace(/\.[^.]+$/, '') || file.name;
    trackBox.classList.add('has-track');
    if (typeof cb.onFile === 'function') cb.onFile(file);
    fileInput.value = '';
  });

  on(volumeInput, 'input', () => {
    const v = clamp01(volumeInput.value);
    setSliderFill(volumeInput, v);
    volumeValue.textContent = `${Math.round(v * 100)}%`;
    if (typeof cb.onVolume === 'function') cb.onVolume(v);
  });

  on(wetInput, 'input', () => {
    const v = clamp01(wetInput.value);
    setSliderFill(wetInput, v);
    wetValue.textContent = `${Math.round(v * 100)}%`;
    if (typeof cb.onWet === 'function') cb.onWet(v);
  });

  on(helpBtn, 'click', (e) => {
    e.currentTarget.blur();
    if (typeof cb.onHelp === 'function') cb.onHelp();
    // 弹窗不依赖外部回调：main.js 没接 onHelp 也能开
    if (typeof helpDialog.showModal === 'function') helpDialog.showModal();
  });

  on(helpClose, 'click', () => {
    if (typeof helpDialog.close === 'function') helpDialog.close();
  });

  /**
   * 注入场景列表（main.js 调用一次）：
   * scenes: [{ id, label, icon, caption }]，点选项回调 onPickScene(index)
   */
  const setSceneList = (scenes) => {
    sceneMenu.replaceChildren();
    sceneEntries.length = 0;
    (Array.isArray(scenes) ? scenes : []).forEach((s, i) => {
      const item = el('button', 'hud-btn hud-scene-item');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.innerHTML =
        `<span class="hud-scene-item-icon">${s.icon || ''}</span>` +
        `<span class="hud-scene-item-label">${s.label || s.id}</span>`;
      item.title = s.caption || '';
      on(item, 'click', () => {
        toggleSceneMenu(false);
        if (typeof cb.onPickScene === 'function') cb.onPickScene(i);
      });
      sceneEntries.push(item);
      sceneMenu.append(item);
    });
  };

  // 纯听觉模式：按钮可点（无头测试用），键位路由在 main.js（H 键）
  let audioOnly = false;
  const setAudioOnlyUI = (onState) => {
    audioOnly = !!onState;
    hud.classList.toggle('is-audio-only', audioOnly);
    audioOnlyBtn.classList.toggle('is-active', audioOnly);
    audioOnlyBtn.setAttribute('aria-pressed', String(audioOnly));
  };

  on(audioOnlyBtn, 'click', (e) => {
    e.currentTarget.blur();
    if (typeof cb.onAudioOnly === 'function') cb.onAudioOnly();
  });

  // Tab 键呼出/关闭场景列表（原为循环切换），省得切出鼠标去点
  on(window, 'keydown', (e) => {
    if (e.code !== 'Tab' || e.repeat) return;
    // 开场卡还开着时 Tab 用来跳焦点，不该触发切场景
    if (intro.classList.contains('hidden') === false) return;
    e.preventDefault();
    toggleSceneMenu();
  });

  const requestFullscreen = () => {
    if (typeof cb.onFullscreen === 'function') {
      cb.onFullscreen();
      return;
    }
    const doc = document;
    const root = doc.documentElement;
    // iOS Safari 没有 Element.requestFullscreen（iPhone 上整个 API 都缺席，
    // 只有 iPad 有）。webkit 前缀也只覆盖部分版本——都不在就用滚动隐藏
    // 地址栏的退化方案（进入时滚到顶 + scrollTo trick）。
    const current = doc.fullscreenElement || doc.webkitFullscreenElement || doc.webkitCurrentFullScreenElement;
    if (current) {
      if (doc.exitFullscreen) doc.exitFullscreen();
      else if (doc.webkitExitFullscreen) doc.webkitExitFullscreen();
      return;
    }
    if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
    else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen().catch?.(() => {});
    else {
      // 退化：最大化视口（iOS Safari 收地址栏）
      window.scrollTo(0, 1);
      const meta = document.querySelector('meta[name="viewport"]');
      if (meta) meta.setAttribute('content', 'width=device-width, initial-scale=1.0, viewport-fit=cover, minimal-ui');
    }
  };

  on(fsBtn, 'click', (e) => {
    e.currentTarget.blur();
    requestFullscreen();
  });

  on(document, 'fullscreenchange', () => {
    const isFullscreen = !!(document.fullscreenElement || document.webkitFullscreenElement);
    fsBtn.classList.toggle('is-active', isFullscreen);
    fsBtn.setAttribute('aria-label', isFullscreen ? '退出全屏' : '切换全屏');
  });

  on(startBtn, 'click', (e) => {
    e.currentTarget.blur();
    if (typeof cb.onResumeAudio === 'function') cb.onResumeAudio();
    // 顺序很重要：onStart 内部会在第一行同步请求指针锁定，
    // 所以它必须在这个 click 处理器的同步栈里被调用，
    // 中间不能插入任何 await / setTimeout。hideIntroUI 只是改 class，同步的。
    hideIntroUI();
    if (typeof cb.onStart === 'function') cb.onStart();
  });

  // 首次任意手势后尝试恢复音频上下文
  const resumeOnce = () => {
    if (typeof cb.onResumeAudio === 'function') cb.onResumeAudio();
  };
  on(document, 'pointerdown', resumeOnce, { once: true, passive: true });

  // Space 由 HUD 统一处理，主代理不再重复监听
  on(window, 'keydown', (e) => {
    if (e.code !== 'Space' && e.key !== ' ') return;
    const target = e.target;
    const tag = target && target.tagName ? target.tagName.toUpperCase() : '';
    if (tag === 'TEXTAREA' || (target && target.isContentEditable)) return;
    if (tag === 'INPUT' && target.type !== 'range') return;
    if (tag === 'INPUT' && target.type === 'range') target.blur();
    e.preventDefault();
    togglePlay();
  });

  // Esc 不处理全屏退出，只通知主代理
  on(window, 'keydown', (e) => {
    if (e.key !== 'Escape' && e.code !== 'Escape') return;
    if (typeof cb.onHelp === 'function') cb.onHelp();
  });

  // 触屏 / 窄屏：标记 is-touch，让移动端布局与方向键生效
  const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';
  const NARROW_QUERY = '(max-width: 760px)';
  const updateTouchMode = () => {
    const coarse =
      typeof window.matchMedia === 'function' &&
      window.matchMedia(TOUCH_QUERY).matches;
    const narrow =
      typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches;
    hud.classList.toggle('is-touch', coarse || narrow);
  };
  updateTouchMode();
  updateRotateHint();
  if (typeof window.matchMedia === 'function') {
    [TOUCH_QUERY, NARROW_QUERY].forEach((q) => {
      const mq = window.matchMedia(q);
      const handler = () => updateTouchMode();
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', handler);
      disposers.push(() => {
        if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', handler);
      });
    });
  }

  // 初始状态
  setSliderFill(volumeInput, volumeInput.value);
  setSliderFill(wetInput, wetInput.value);
  setPlayingUI(false);

  // 底栏高度写进 CSS 变量，供左下面板 / 移动端方向键避让
  const applyBarHeight = () => {
    const h = Math.round(bar.getBoundingClientRect().height);
    if (h > 0) hud.style.setProperty('--hud-bar-h', `${h}px`);
  };
  applyBarHeight();
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(applyBarHeight);
    ro.observe(bar);
    disposers.push(() => ro.disconnect());
  } else {
    on(window, 'resize', applyBarHeight);
  }

  // ---------- 公开 API ----------
  const api = {
    setStatus(text, kind = 'info') {
      const value = text == null ? '' : String(text);
      // 报错要留着让人看见，别被画质降级这类 info 提示顶掉。
      if (kind === 'info' && status.dataset.kind === 'error') return;
      status.textContent = value;
      status.dataset.kind = kind || 'info';
      status.classList.toggle('is-visible', value.length > 0);
    },

    setZone(label, hintText = '') {
      zoneLabel.textContent = label == null ? '' : String(label);
      zoneHint.textContent = hintText == null ? '' : String(hintText);
    },

    setPlaying(isPlaying) {
      setPlayingUI(isPlaying);
    },

    /** 副标题（场景名） */
    setSubtitle(text, sceneId) {
      subtitle.textContent = text == null ? '' : String(text);
      if (sceneId !== undefined) setOrbitScene(sceneId);
    },

    /** 返回一个 Promise：黑场完全遮住后 resolve。切换场景时先 await 它。 */
    fadeOut(ms = 420, label = '') {
      curtainLabel.textContent = label == null ? '' : String(label);
      curtain.classList.add('is-on');
      curtain.setAttribute('aria-hidden', 'false');
      return new Promise((resolve) => later(resolve, ms));
    },

    /** 揭开黑场 */
    fadeIn(ms = 420) {
      curtain.classList.remove('is-on');
      curtain.setAttribute('aria-hidden', 'true');
      return new Promise((resolve) => later(resolve, ms));
    },

    setWeights(weights) {
      const src = weights && typeof weights === 'object' ? weights : {};
      zoneOrder.forEach((id) => {
        const v = clamp01(src[id]);
        const fill = weightBars.get(id);
        const value = weightValues.get(id);
        if (fill) {
          fill.style.width = `${(v * 100).toFixed(1)}%`;
          fill.classList.toggle('is-active', v > 0.2);
        }
        if (value) value.textContent = `${Math.round(v * 100)}%`;
      });
    },

    /** 切换场景时重建分区条 */
    /** 注入场景列表（点「换空间」弹出） */
    setSceneList(scenes) {
      setSceneList(scenes);
    },

    setZones(list) {
      rebuildWeights(list);
    },

    /**
     * 物理量显示：{ rt60, volume, material }，数值由调用方混合后传入。
     * rt60 秒、volume 立方米、material 主材质短词。传 null 隐藏。
     */
    setPhysics(data) {
      if (!data || typeof data !== 'object') {
        physics.hidden = true;
        physics.setAttribute('aria-hidden', 'true');
        return;
      }
      const rt60 = Number(data.rt60);
      const vol = Number(data.volume);
      // tabular-nums 直接改字，无闪烁动画
      physicsRt60.textContent = Number.isFinite(rt60) ? `${rt60.toFixed(2)} s` : '— s';
      physicsVolume.textContent = Number.isFinite(vol)
        ? `${vol.toFixed(0)} m³`
        : '— m³';
      physicsMaterial.textContent =
        data.material == null || data.material === '' ? '—' : String(data.material);
      physics.hidden = false;
      physics.removeAttribute('aria-hidden');
    },

    /** 纯听觉模式指示：on 时四角细线框 + 中央提示 */
    bindBgPlay(handlers) {
      if (handlers?.onToggle) cb.onBgPlayToggle = handlers.onToggle;
    },
    bindVis(handlers) {
      if (!handlers) return;
      if (handlers.onToggle) cb.onVisToggle = handlers.onToggle;
      if (handlers.onOpacity) cb.onVisOpacity = handlers.onOpacity;
    },
    bindOrbit(handlers) {
      if (!handlers) return;
      if (handlers.onToggle) cb.onOrbitToggle = handlers.onToggle;
      if (handlers.onSpeed) cb.onOrbitSpeed = handlers.onSpeed;
      if (handlers.onPath) cb.onOrbitPath = handlers.onPath;
      if (handlers.onDual) cb.onOrbitDual = handlers.onDual;
      if (handlers.get) cb.onOrbitState = handlers.get;
    },
    setAudioOnly(onState) {
      setAudioOnlyUI(onState);
    },
    setOrbitEnabled(on) {
      setOrbitUI(on);
    },
    setOrbitAvailable(available, message = '') {
      orbitToggle.disabled = !available;
      orbitToggle.title = available ? '8D 环绕 (O)' : message;
      orbitPanel.title = message;
    },

    /** 导览提示：zone 面板上方浮出，空串隐藏 */
    setTourLabel(text) {
      const value = text == null ? '' : String(text);
      if (!value) {
        tourLabel.hidden = true;
        tourLabel.classList.remove('is-visible');
        return;
      }
      tourLabel.textContent = value;
      tourLabel.hidden = false;
      // 同步强制重排后再加类，保证每次都重新淡入
      void tourLabel.offsetHeight;
      tourLabel.classList.add('is-visible');
    },

    /** 对比模式胶囊：底 bar 左侧「对比 2/4 · 中殿」，空串隐藏 */
    setCompareIndex(text) {
      const value = text == null ? '' : String(text);
      if (!value) {
        comparePill.hidden = true;
        return;
      }
      comparePill.textContent = value;
      comparePill.hidden = false;
    },

    setVolume(v) {
      const value = clamp01(v);
      volumeInput.value = String(value);
      setSliderFill(volumeInput, value);
      volumeValue.textContent = `${Math.round(value * 100)}%`;
    },

    showIntro() {
      showIntroUI();
    },

    hideIntro() {
      hideIntroUI();
    },

    showError(message) {
      const value = message == null ? '' : String(message);
      toast.textContent = value;
      toast.classList.add('is-visible');
      later(() => {
        toast.classList.remove('is-visible');
      }, ERROR_HOLD);
    },

    /** 额外：loading 遮罩（默认隐藏，由主代理按需调用） */
    showLoading(text) {
      if (text != null) loadingText.textContent = String(text);
      loading.classList.add('is-visible');
    },

    hideLoading() {
      loading.classList.remove('is-visible');
    },

    /** 额外：设置进度（0..1），传 null 隐藏 */
    setProgress(ratio) {
      if (ratio == null) {
        trackBox.classList.remove('has-progress');
        progressFill.style.width = '0%';
        return;
      }
      const v = clamp01(ratio);
      trackBox.classList.add('has-progress');
      progressFill.style.width = `${(v * 100).toFixed(2)}%`;
    },

    dispose() {
      timers.forEach((id) => clearTimeout(id));
      timers.clear();
      if (hintTimer) clearTimeout(hintTimer);
      if (hintFadeTimer) clearTimeout(hintFadeTimer);
      disposers.splice(0).forEach((fn) => fn());
      if (hud.parentNode) hud.parentNode.removeChild(hud);
    },
  };

  return api;
}
