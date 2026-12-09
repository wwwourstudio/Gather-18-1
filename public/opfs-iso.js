// Crash-safe ISO recording via Origin Private File System (OPFS) + rolling 30s replay ring buffer.
// Falls back gracefully to IndexedDB chunk persistence when navigator.storage.getDirectory is unavailable.

const META_KEY = 'gather:isoRecoveryMeta';
const OPFS_FILE = 'gather-iso-active.bin';
const IDB_NAME = 'gather-iso-recovery';
const IDB_STORE = 'chunks';

function readMeta() {
  try {
    const raw = localStorage.getItem(META_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeMeta(meta) {
  try {
    if (!meta) localStorage.removeItem(META_KEY);
    else localStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch {}
}

function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function idbClear() {
  try {
    const db = await openIdb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {}
}

async function idbAppend(buf) {
  const db = await openIdb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).add(buf);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function idbReadAll(mimeType) {
  const db = await openIdb();
  const list = await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  if (!list.length) return null;
  return new Blob(list, { type: mimeType || 'video/webm' });
}

export function createOpfsIsoRecorder() {
  let writable = null;
  let opfsRoot = null;
  let usingOpfs = false;
  let writeChain = Promise.resolve();
  let sessionMeta = null;
  const ring = [];
  const MAX_RING_MS = 35_000;

  async function initStorage() {
    try {
      if (navigator.storage?.getDirectory) {
        opfsRoot = await navigator.storage.getDirectory();
        return 'opfs';
      }
    } catch {}
    return typeof indexedDB !== 'undefined' ? 'idb' : 'memory';
  }

  async function beginSession({ studio = '', mimeType = 'video/webm' } = {}) {
    ring.length = 0;
    const mode = await initStorage();
    usingOpfs = mode === 'opfs';
    sessionMeta = {
      studio: String(studio || ''),
      mimeType: String(mimeType || 'video/webm'),
      startedAt: Date.now(),
      bytes: 0,
      active: true,
      backend: mode,
    };
    writeMeta(sessionMeta);
    writeChain = (async () => {
      if (usingOpfs && opfsRoot) {
        const fh = await opfsRoot.getFileHandle(OPFS_FILE, { create: true });
        writable = await fh.createWritable({ keepExistingData: false });
      } else if (mode === 'idb') {
        await idbClear();
      }
    })().catch(() => {});
    await writeChain;
    return mode;
  }

  function appendChunk(blob) {
    if (!blob || !blob.size) return;
    const now = Date.now();
    ring.push({ blob, ts: now });
    while (ring.length > 2 && now - ring[0].ts > MAX_RING_MS) {
      ring.shift();
    }
    if (!sessionMeta) return;
    writeChain = writeChain
      .then(async () => {
        const buf = await blob.arrayBuffer();
        if (writable) {
          await writable.write(buf);
        } else if (sessionMeta?.backend === 'idb') {
          await idbAppend(buf);
        }
        sessionMeta.bytes += buf.byteLength;
        writeMeta(sessionMeta);
      })
      .catch(() => {});
  }

  function pushReplaySample(blob) {
    if (!blob || !blob.size) return;
    const now = Date.now();
    ring.push({ blob, ts: now });
    while (ring.length > 2 && now - ring[0].ts > MAX_RING_MS) {
      ring.shift();
    }
  }

  function captureReplayBlob(mimeType = 'video/webm') {
    if (!ring.length) return null;
    return new Blob(
      ring.map((x) => x.blob),
      { type: mimeType || sessionMeta?.mimeType || 'video/webm' },
    );
  }

  async function finishSession() {
    await writeChain.catch(() => {});
    if (writable) {
      try {
        await writable.close();
      } catch {}
      writable = null;
    }
    if (sessionMeta) {
      sessionMeta.active = false;
      writeMeta(sessionMeta);
      sessionMeta = null;
    }
  }

  async function clearRecovery() {
    writeMeta(null);
    ring.length = 0;
    try {
      const root = opfsRoot || (navigator.storage?.getDirectory ? await navigator.storage.getDirectory() : null);
      if (root) await root.removeEntry(OPFS_FILE).catch(() => {});
    } catch {}
    await idbClear();
  }

  function checkRecovery() {
    const meta = readMeta();
    if (!meta || !meta.active || !meta.bytes) return null;
    return meta;
  }

  async function recoverBlob() {
    const meta = readMeta();
    if (!meta) return null;
    try {
      if (meta.backend === 'opfs' && navigator.storage?.getDirectory) {
        const root = await navigator.storage.getDirectory();
        const fh = await root.getFileHandle(OPFS_FILE);
        const file = await fh.getFile();
        if (file && file.size > 0) {
          return {
            blob: new Blob([file], { type: meta.mimeType || 'video/webm' }),
            meta,
          };
        }
      }
      if (meta.backend === 'idb') {
        const blob = await idbReadAll(meta.mimeType);
        if (blob && blob.size > 0) return { blob, meta };
      }
    } catch {}
    return null;
  }

  return {
    beginSession,
    appendChunk,
    pushReplaySample,
    captureReplayBlob,
    finishSession,
    checkRecovery,
    recoverBlob,
    clearRecovery,
  };
}
