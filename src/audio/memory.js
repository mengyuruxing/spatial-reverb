/* 用户歌曲只存访客自己的 IndexedDB；与声学包共用库、分开仓库。 */
const DB_NAME = 'acoustic-space-music';
const STORE = 'tracks';

async function openDB() {
  if (!('indexedDB' in window)) throw new Error('无 IndexedDB');
  const read = (version) => new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, version);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('本地存储等待其他页面关闭'));
  });
  const db = await read();
  if (db.objectStoreNames.contains(STORE)) return db;
  const nextVersion = db.version + 1;
  db.close();
  return read(nextVersion);
}

export async function saveTrack(name, arrayBuffer) {
  try {
    const db = await openDB();
    const stored = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ name, data: arrayBuffer, savedAt: Date.now() }, 'last');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return stored;
  } catch (error) {
    console.warn('[storage] 歌曲保存失败', error.message);
    return false;
  }
}

export async function loadTrack() {
  try {
    const db = await openDB();
    const track = await new Promise((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get('last');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return track;
  } catch (error) {
    console.warn('[storage] 歌曲读取失败', error.message);
    return null;
  }
}
