"""
把各场景的 RIR、demo 音乐与环境声打包成单个二进制包。

包格式（小端）：
  magic   : 8 字节  b"RIRPKG01"
  n       : u32     条目数
  目录 n 项 : name_len u16 / name utf8 / offset u32 / size u32
  数据区    : 各条目字节紧密排列（offset 相对数据区起点）

条目命名规则：
  RIR   : <scene>/<zone>   （engine.js 按 `${sceneId}/${def.name}` 取）
  音乐  : demo
  环境声: amb/<name>       （ambience.js 按 `amb/<file>` 取）

环境声源文件在 public/audio/raw/（见 素材来源.md 的许可与处理记录）。
RIR 源文件已移出 public（放 public 会被浏览器当静态资源请求，被下载
管理器拦截），在 _scratch 的 zones_v4 里。
"""
import os
import struct

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = r'E:\DSH\学习作业\20261202-音效空间'
PUBLIC = os.path.join(PROJECT, 'public', 'audio')
OUT = os.path.join(PUBLIC, 'pack.dat')

RIR_DIR = os.path.join(r'E:\aiwork\_scratch\music3d-probe', 'zones_v4')
# demo 音乐用 24kHz 单声道版（3.3MB）：原 48kHz 立体声 13MB 会把整包
# 顶过 16MB 的发布上限（magpie artifacts 单文件上限）。氛围垫乐 24k 听感无损。
MUSIC = os.path.join(r'E:\aiwork\_scratch\music3d-probe', 'demo-24k.wav')
# 环境声源文件放项目内 assets/audio-raw/（pack 打包后 public 里不再放 wav，
# 下载管理器会把 .wav 请求拦成下载任务）。重新下载步骤见 素材来源.md。
RAW_DIR = os.path.join(PROJECT, 'assets', 'audio-raw')

# 条目名必须与 zones.json 的「场景/位置」以及 engine.js 的
# `${sceneId}/${def.name}` 一致
ITEMS = [
    ('cathedral', ['entrance', 'nave', 'side_aisle', 'altar']),
    ('tunnel', ['entrance', 'middle', 'deep']),
    ('bathroom', ['center', 'tub']),
    ('bedroom', ['bed', 'door', 'window']),
    ('studio', ['mic', 'drums']),
    ('ring', ['center', 'tiers', 'gallery']),
]

ENTRIES = [('%s/%s' % (scene, z), os.path.join(RIR_DIR, scene, z + '.wav'))
           for scene, zones in ITEMS for z in zones]
ENTRIES.append(('demo', MUSIC))

# 环境声：public/audio/raw/ 下的 wav 全部打包成 amb/<文件名>。
# 场景用不用由 SCENE_AMBIENCE 决定，打包层不筛（多几条无用的也就几 MB）。
if os.path.isdir(RAW_DIR):
    for fn in sorted(os.listdir(RAW_DIR)):
        if fn.lower().endswith('.wav'):
            ENTRIES.append(('amb/' + fn, os.path.join(RAW_DIR, fn)))

blobs = []
directory = []
offset = 0
for name, path in ENTRIES:
    if not os.path.exists(path):
        raise SystemExit('缺少源文件: ' + path)
    data = open(path, 'rb').read()
    blobs.append(data)
    directory.append((name, offset, len(data)))
    offset += len(data)
    print('%-26s %8.2f MB' % (name, len(data) / 1024.0 / 1024.0))

with open(OUT, 'wb') as f:
    f.write(b'RIRPKG01')
    f.write(struct.pack('<I', len(directory)))
    for name, off, size in directory:
        raw = name.encode('utf-8')
        f.write(struct.pack('<H', len(raw)))
        f.write(raw)
        f.write(struct.pack('<II', off, size))
    for data in blobs:
        f.write(data)

# 同步输出压缩版：GitHub Pages 不开 gzip 对二进制不稳，自己压
# wav PCM zlib 压缩率约 64%，9.4→6.1MB
import zlib
with open(OUT + '.z', 'wb') as f:
    f.write(zlib.compress(open(OUT, 'rb').read(), 9))

print('-' * 44)
print('pack.dat  %.2f MB' % (os.path.getsize(OUT) / 1024.0 / 1024.0))
