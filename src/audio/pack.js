/* 缓存键取音频包实际 SHA-256，换包即换键，不会复用旧 PCM。 */
const PACK_DB = 'acoustic-space-music';
const VERSION_URL = 'audio/pack-version.json';
let packPromise = null;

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

async function download(onProgress) {
  let compressed;
  try {
    const res = await fetch('audio/pack.dat.z');
    if (!res.ok) throw new Error(`压缩音频包返回 ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (total) onProgress?.(received / total);
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    compressed = bytes;
    if (typeof DecompressionStream !== 'function') throw new Error('浏览器不支持压缩包解压');
    return await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
  } catch (error) {
    console.warn('[audio] 压缩包读取失败，读取未压缩包', error.message);
    const res = await fetch('audio/pack.dat');
    if (!res.ok) throw new Error(`音频包返回 ${res.status}`);
    return res.arrayBuffer();
  }
}

export function loadAudioPack(onProgress) {
  if (packPromise) return packPromise;
  packPromise = (async () => {
    const response = await fetch(VERSION_URL, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`音频包版本返回 ${response.status}`);
    const version = await response.json();
    const key = `pack-${version.sha256}`;
    const cached = await idbPack('readonly', key, null);
    if (cached?.data) {
      try {
        const entries = parsePack(cached.data);
        onProgress?.(1);
        return entries;
      } catch { /* Replaced below with the current download. */ }
    }
    const buffer = await download(onProgress);
    const entries = parsePack(buffer);
    await idbPack('readwrite', key, { data: buffer, savedAt: Date.now() });
    return entries;
  })().catch((error) => { packPromise = null; throw error; });
  return packPromise;
}
