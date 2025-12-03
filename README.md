# 余响 · 空间混响体验

第一人称日系二次元室内空间。戴上耳机，在同一空间内走动，听混响、清晰度和方向感随位置变化。

## 在线游玩

**https://mengyuruxing.github.io/spatial-reverb/**

手机、平板、电脑任何浏览器直接打开，无登录、无安装。手机建议横屏（有引导），
支持触屏方向键与本地音乐上传（mp3/wav/ogg/m4a/flac）。

## 运行

```bash
npm run dev
```

打开终端给出的本地地址。构建：

```bash
npm run build
npm run preview
```

项目复用现有 three.js 依赖，不需要额外安装模型或插件。

## 操作

- `WASD`：移动
- 鼠标：按住拖动观察；进入后点击画面可锁定鼠标
- `Shift`：快走
- `Esc`：释放鼠标
- `Space`：播放 / 暂停
- `G`：导览模式（自动走完本场景所有分区，每站 6 秒解说；WASD 退出）
- `H`：纯听觉模式（关闭画面只听；再按恢复）
- `C`：快速对比（依次瞬移到各分区各听 2 秒后回原位）
- 底部：音量、干湿混合、上传本地音乐
- 左下：当前分区、混响时间（按位置权重实时混合）、房间体积、主材质

## 当前切片

四个空间：大教堂（4 分区）、地下通道（3）、浴室（2）、小房间（3）。
RIR 按位置加权卷积，权重在 80ms 时间常数内平滑过渡。

每空间带空间化环境声（PannerNode HRTF + 房间湿声 send）：
教堂钟声、隧道滴水、卧室窗外街声。素材为 Freesound CC0（见 `素材来源.md`）。

## 无头验证

```bash
npm run build
node scripts/verify.mjs   # 32 项断言 + 四场景截图，全 PASS 退出码 0
node scripts/shot.mjs     # 仅四场景截图
```

## 目录

- `src/core/`：相机控制、碰撞、PBR 渲染、GTAO、光柱、浮尘
- `src/scenes/`：场景几何、碰撞体、音频区域
- `src/audio/`：分区卷积引擎 + 空间环境声层（ambience.js）
- `src/ui/`：HUD
- `public/audio/`：位置 RIR、demo 音乐与环境声打包（pack.dat）
- `scripts/`：打包与无头验证脚本
- `assets/audio-raw/`：环境声源文件（重打包用）

## 数据许可

- 分区 RIR：本项目程序化合成（镜像声源法 + Eyring 尾巴）
- Demo 音乐：本项目程序化原创
- 环境声：Freesound CC0，逐条来源与处理记录见 `素材来源.md`
