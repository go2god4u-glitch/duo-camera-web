// 찍은 사진과 동영상을 사진 앱에 저장하기 전까지 IndexedDB 에 보관한다.
// 항목: { id, name, type, blob, thumb, time, shared }

const DB_NAME = 'duo-camera';
const STORE = 'shots';
let dbPromise = null;

function open() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => {
      const db = req.result;
      // iOS 는 백그라운드에서 연결을 끊기도 하므로 다음 호출 때 다시 연다
      db.onclose = () => { dbPromise = null; };
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  }).catch((err) => { dbPromise = null; throw err; });
  return dbPromise;
}

async function run(mode, action, retry = true) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('저장소 오류'));
    });
  } catch (err) {
    if (retry && err?.name === 'InvalidStateError') {
      dbPromise = null;
      return run(mode, action, false);
    }
    throw err;
  }
}

export const loadAll = () => run('readonly', (s) => s.getAll());
export const put = (item) => run('readwrite', (s) => s.put(item));
export const remove = (id) => run('readwrite', (s) => s.delete(id));
