// db.js — everything Encore stores lives in one IndexedDB database on the phone.
//   tracks : song info (title, artist, album…)      key: track id
//   audio  : the song files themselves (Blobs)      key: track id
//   art    : album art { full, thumb } (Blobs)      key: art id
//   lyrics : { text, source }                       key: track id
//   plays  : play history for stats                 auto key
//   kv     : small values (listening time per day)  key: string

const DB_NAME = 'encore';
const DB_VERSION = 1;
let dbPromise;

export function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('tracks')) d.createObjectStore('tracks', { keyPath: 'id' });
        for (const name of ['audio', 'art', 'lyrics', 'kv']) {
          if (!d.objectStoreNames.contains(name)) d.createObjectStore(name);
        }
        if (!d.objectStoreNames.contains('plays')) d.createObjectStore('plays', { autoIncrement: true });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

const asPromise = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const finished = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new DOMException('Transaction aborted', 'AbortError'));
});

export async function get(store, key) {
  const d = await open();
  return asPromise(d.transaction(store).objectStore(store).get(key));
}

export async function getAll(store) {
  const d = await open();
  return asPromise(d.transaction(store).objectStore(store).getAll());
}

export async function has(store, key) {
  const d = await open();
  const k = await asPromise(d.transaction(store).objectStore(store).getKey(key));
  return k !== undefined;
}

export async function put(store, value, key) {
  const d = await open();
  const tx = d.transaction(store, 'readwrite');
  if (key === undefined) tx.objectStore(store).put(value);
  else tx.objectStore(store).put(value, key);
  return finished(tx);
}

export async function count(store) {
  const d = await open();
  return asPromise(d.transaction(store).objectStore(store).count());
}

// Saves a song's info, file and lyrics together, so an interrupted import
// never leaves half a song behind.
export async function putTrack(track, audioBlob, lyrics) {
  const d = await open();
  const tx = d.transaction(['tracks', 'audio', 'lyrics'], 'readwrite');
  tx.objectStore('audio').put(audioBlob, track.id);
  if (lyrics) tx.objectStore('lyrics').put(lyrics, track.id);
  tx.objectStore('tracks').put(track);
  return finished(tx);
}

export async function clearMusic() {
  const d = await open();
  const stores = ['tracks', 'audio', 'art', 'lyrics'];
  const tx = d.transaction(stores, 'readwrite');
  for (const s of stores) tx.objectStore(s).clear();
  return finished(tx);
}

// Deletes songs (their info, file and lyrics) in one go.
export async function deleteTracks(ids) {
  const d = await open();
  const stores = ['tracks', 'audio', 'lyrics'];
  const tx = d.transaction(stores, 'readwrite');
  for (const id of ids) for (const s of stores) tx.objectStore(s).delete(id);
  return finished(tx);
}

// Every [key, value] pair in a store.
export async function entries(store) {
  const d = await open();
  return new Promise((resolve, reject) => {
    const out = [];
    const req = d.transaction(store).objectStore(store).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) { resolve(out); return; }
      out.push([c.key, c.value]);
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export async function keys(store) {
  const d = await open();
  return asPromise(d.transaction(store).objectStore(store).getAllKeys());
}

export async function deleteKeys(store, list) {
  if (!list.length) return;
  const d = await open();
  const tx = d.transaction(store, 'readwrite');
  for (const k of list) tx.objectStore(store).delete(k);
  return finished(tx);
}

// Adds milliseconds to a running total in the kv store (used for listening time per day).
export async function addToCounter(key, amount) {
  const d = await open();
  const tx = d.transaction('kv', 'readwrite');
  const store = tx.objectStore('kv');
  const req = store.get(key);
  req.onsuccess = () => store.put((req.result || 0) + amount, key);
  return finished(tx);
}
