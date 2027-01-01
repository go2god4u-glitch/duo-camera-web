// 찍은 사진을 사진 앱에 저장하기 전까지 IndexedDB 에 보관한다.
// 항목: { id, name, type, blob, thumb, time, size, downloaded, trashed }. 공유가 끝난 항목은 바로 지운다.
// trashed 는 휴지통에 넣은 시각이고, 0 이거나 없으면 휴지통에 없는 것

const DB_NAME = 'duo-camera';
const STORE = 'shots';
const PAGE = 50; // 목록을 한 번에 읽는 개수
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
      tx.oncomplete = () => resolve(req?.result);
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

// 목록만 나눠 읽는다. 사진(blob)은 들고 있지 않고 필요할 때 blobs 로 꺼낸다
export async function loadAll() {
  const list = [];
  for (;;) {
    const range = list.length ? IDBKeyRange.lowerBound(list.at(-1).id, true) : null;
    const page = await run('readonly', (s) => s.getAll(range, PAGE));
    for (const { blob, ...rest } of page) list.push({ ...rest, size: blob?.size || 0, blob: null }); // 사진이 빠진 예전 항목이 있어도 나머지는 읽는다
    if (page.length < PAGE) return list;
  }
}

// 사진을 ids 차례로 돌려준다. 없는 것은 undefined
export async function blobs(ids) {
  let reqs = [];
  await run('readonly', (s) => {
    reqs = ids.map((id) => s.get(id));
    return null;
  });
  return reqs.map((r) => r.result?.blob);
}

export const put = (item) => run('readwrite', (s) => s.put(item));
export const remove = (ids) => run('readwrite', (s) => {
  for (const id of ids) s.delete(id);
});
// 아직 휴지통에 있고 before 까지 들어간 것만 지운다. 다른 창에서 복구한 사진을 지우지 않게 지금 보관된 값을 본다
export const expire = (ids, before) => run('readwrite', (s) => {
  for (const id of ids) {
    const req = s.get(id);
    req.onsuccess = () => { if (req.result?.trashed && req.result.trashed <= before) s.delete(id); };
  }
});
// 사진은 그대로 두고 표시만 고친다
export const update = (id, patch) => run('readwrite', (s) => {
  const req = s.get(id);
  req.onsuccess = () => { if (req.result) s.put({ ...req.result, ...patch }); };
});
