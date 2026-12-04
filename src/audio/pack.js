/* 缓存键取音频包实际 SHA-256，换包即换键，不会复用旧 PCM。 */
const PACK_DB = 'acoustic-space-music';
const VERSION_URL = 'audio/pack-version.json';
const VERSION_SOURCES = [
  VERSION_URL,
  'https://cdn.jsdelivr.net/gh/mengyuruxing/spatial-reverb@gh-pages/audio/pack-version.json',
  'https://raw.githubusercontent.com/mengyuruxing/spatial-reverb/gh-pages/audio/pack-version.json',
];
let packPromise = null;

async function fetchVersion() {
  const failures = [];
  for (const url of VERSION_SOURCES) {
    try {
      const response = await fetch(url, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`返回 ${response.status}`);
      const version = await response.json();
      if (!version?.sha256) throw new Error('缺少 sha256');
      return version;
    } catch (error) { failures.push(`${url}: ${error.message}`); }
  }
  throw new Error(`音频包版本全部来源失败\n${failures.join('\n')}`);
}

function idbPack(mode, key, value) {
  return new Promise((resolve) => {
    let db;
    const timer = setTimeout(() => { db?.close(); resolve(null); }, 15000);
    let settled = false;
    const done = (result) => { if (settled) return; settled = true; clearTimeout(timer); db?.close(); resolve(result); };
    try {
      const req = indexedDB.open(PACK_DB, 2);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('pack')) req.result.createObjectStore('pack');
      };
      req.onsuccess = () => {
        db = req.result;
        try {
          const r = db.transaction('pack', mode).objectStore('pack')[mode === 'readonly' ? 'get' : 'put'](...(mode === 'readonly' ? [key] : [value, key]));
          r.onsuccess = () => done(mode === 'readonly' ? (r.result || null) : true);
          r.onerror = () => done(null);
        } catch { done(null); }
      };
      req.onerror = () => done(null);
      req.onblocked = () => done(null);
    } catch { done(null); }
  });
}

export function parsePack(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 12 || new TextDecoder().decode(bytes.subarray(0, 8)) !== 'RIRPKG01') {
    throw new Error('音频包格式不正确');
  }
  const view = new DataView(buffer);
  const count = view.getUint32(8, true);
  if (count > 1000) throw new Error('音频包目录不正确');
  let cursor = 12;
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (cursor + 2 > bytes.length) throw new Error('音频包目录不完整');
    const nameLen = view.getUint16(cursor, true); cursor += 2;
    if (cursor + nameLen + 8 > bytes.length) throw new Error('音频包目录不完整');
    const name = new TextDecoder().decode(bytes.subarray(cursor, cursor + nameLen)); cursor += nameLen;
    const offset = view.getUint32(cursor, true); cursor += 4;
    const size = view.getUint32(cursor, true); cursor += 4;
    entries.push({ name, offset, size });
  }
  const out = Object.create(null);
  for (const e of entries) {
    const start = cursor + e.offset;
    if (start < cursor || start + e.size > bytes.length) throw new Error(`音频包条目越界：${e.name}`);
    out[e.name] = buffer.slice(start, start + e.size);
  }
  return out;
}

/* 取包多源：GitHub Pages 在部分网络下只有十几 KB/s，4 MB 要几分钟。
 * 依次试直连、jsDelivr、raw，任一源低于 30 KB/s 持续 6 秒就切下一个。
 */
const PACK_SOURCES = [
  'audio/pack.dat.z',
  'https://cdn.jsdelivr.net/gh/mengyuruxing/spatial-reverb@gh-pages/audio/pack.dat.z',
  'https://raw.githubusercontent.com/mengyuruxing/spatial-reverb/gh-pages/audio/pack.dat.z',
];
const SLOW_BYTES_PER_SEC = 30 * 1024;
const SLOW_WINDOW_MS = 6000;
const FIRST_BYTE_MS = 20000;

async function readStream(url, onProgress) {
  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(new Error('首包超时')), FIRST_BYTE_MS);
  const res = await fetch(url, { signal: ctrl.signal });
  if (!res.ok) { clearTimeout(timer); throw new Error(`音频包返回 ${res.status}`); }
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  let windowStart = Date.now();
  let windowBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      clearTimeout(timer);
      timer = setTimeout(() => ctrl.abort(new Error('传输停滞')), FIRST_BYTE_MS);
      chunks.push(value);
      received += value.length;
      windowBytes += value.length;
      if (total) onProgress?.(Math.min(0.99, received / total));
      const elapsed = Date.now() - windowStart;
      if (elapsed >= SLOW_WINDOW_MS) {
        const speed = windowBytes / (elapsed / 1000);
        if (speed < SLOW_BYTES_PER_SEC) {
          ctrl.abort(new Error(`该源过慢（${Math.round(speed / 1024)} KB/s）`));
          throw new Error(`该源过慢（${Math.round(speed / 1024)} KB/s）`);
        }
        windowStart = Date.now();
        windowBytes = 0;
      }
    }
  } finally {
    clearTimeout(timer);
    reader.cancel?.().catch?.(() => {});
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

async function inflate(bytes) {
  if (typeof DecompressionStream !== 'function') throw new Error('浏览器不支持压缩包解压');
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
}

/* CDN 有 7 天缓存，可能把旧包端上来；解压后核对 SHA-256，不符就换源。 */
async function sha256Hex(buffer) {
  if (!globalThis.crypto?.subtle) return '';
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function download(onProgress, expectedSha) {
  const failures = [];
  for (const url of PACK_SOURCES) {
    try {
      const bytes = await readStream(url, onProgress);
      let plain;
      try {
        plain = await inflate(bytes);
      } catch (error) {
        // 有的镜像会对已压缩文件再 gzip 一层，解出来不是 RIRPKG01 就当作原包用。
        if (new TextDecoder().decode(bytes.subarray(0, 8)) === 'RIRPKG01') plain = bytes.buffer;
        else throw error;
      }
      if (expectedSha) {
        const actual = await sha256Hex(plain);
        if (actual && actual !== expectedSha) throw new Error(`内容与版本不符（${actual.slice(0, 8)}）`);
      }
      return plain;
    } catch (error) {
      failures.push(`${url}: ${error.message}`);
      console.warn('[audio] 音频源不可用，换下一个', url, error.message);
    }
  }
  console.error('[audio] 音频包全部来源失败', failures);
  throw new Error('音频包下载失败：三个镜像都没连上，请检查网络后刷新重试');
}

export function loadAudioPack(onProgress) {
  if (packPromise) return packPromise;
  packPromise = (async () => {
    const version = await fetchVersion();
    const key = `pack-${version.sha256}`;
    const cached = await idbPack('readonly', key, null);
    if (cached?.data) {
      try {
        const entries = parsePack(cached.data);
        onProgress?.(1);
        return entries;
      } catch { /* Replaced below with the current download. */ }
    }
    const buffer = await download(onProgress, version.sha256);
    const entries = parsePack(buffer);
    await idbPack('readwrite', key, { data: buffer, savedAt: Date.now() });
    return entries;
  })().catch((error) => { packPromise = null; throw error; });
  return packPromise;
}
