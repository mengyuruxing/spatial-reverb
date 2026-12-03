/* ============================================================
   用户音乐本地记忆（IndexedDB）
   ============================================================

   上传的音乐存浏览器本地数据库：每个访客自己的设备各存各的，
   服务器（GitHub Pages）零存储、零带宽、零风险。下次打开
   自动恢复，直到用户清浏览器数据。

   配额：IndexedDB 一般给 500MB+，一首歌几 MB 毫无压力。
   ============================================================ */

const DB_NAME = 'acoustic-space-music';
const STORE = 'tracks';

function openDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('无 IndexedDB')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveTrack(name, arrayBuffer) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ name, data: arrayBuffer, savedAt: Date.now() }, 'last');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;   // 隐私模式/配额满：静默降级为「不记住」
  }
}

export async function loadTrack() {
  try {
    const db = await openDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get('last');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}
