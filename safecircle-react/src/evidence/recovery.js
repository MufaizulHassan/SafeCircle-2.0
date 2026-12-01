const RECORDS = "evidenceDrafts";
const CHUNKS = "evidenceChunks";
const activeDrafts = new Map();
const syncing = new Map();
const changes = new EventTarget();
const RECOVERY_DELAY = 2 * 60 * 1000;
let connection;

export function openEvidenceDatabase() {
  if (connection) return connection;
  connection = new Promise((resolve, reject) => {
    const request = indexedDB.open("SafeCircleEvidenceDB", 3);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("videos")) db.createObjectStore("videos", { autoIncrement: true });
      if (!db.objectStoreNames.contains("recordings")) db.createObjectStore("recordings", { keyPath: "id", autoIncrement: true });
      db.createObjectStore(RECORDS, { keyPath: "id" }).createIndex("ownerId", "ownerId");
      db.createObjectStore(CHUNKS, { keyPath: ["recordingId", "index"] });
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => { db.close(); connection = null; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Close older SafeCircle tabs to enable evidence recovery."));
    };
  }).catch((error) => { connection = null; throw error; });
  return connection;
}

async function operation(stores, mode, run) {
  const db = await openEvidenceDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const result = run(tx);
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error || new Error("Evidence storage transaction aborted."));
  });
}

function writeRecord(record) {
  return operation(RECORDS, "readwrite", (tx) => tx.objectStore(RECORDS).put(record));
}

const lockName = (id) => `safecircle-evidence:${id}`;
const getRecord = (id) => operation(RECORDS, "readonly", (tx) => tx.objectStore(RECORDS).get(id));
const chunkRange = (id) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

export async function beginRecording(ownerId, incidentId, mimeType, location) {
  if (!ownerId || !incidentId) throw new Error("An account and active SOS are required for evidence.");
  const record = {
    id: crypto.randomUUID(),
    ownerId,
    incidentId,
    mimeType: mimeType.split(";")[0].toLowerCase() || "video/webm",
    location,
    updatedAt: Date.now(),
    state: "recording",
  };
  let release = () => {};
  if (navigator.locks) {
    await new Promise((resolve, reject) => {
      navigator.locks.request(lockName(record.id), () => new Promise((unlock) => {
        release = unlock;
        resolve();
      })).catch(reject);
    });
  }
  activeDrafts.set(record.id, release);
  try {
    await writeRecord(record);
    return record;
  } catch (error) {
    abandonRecording(record.id);
    throw error;
  }
}

export function abandonRecording(id) {
  activeDrafts.get(id)?.();
  activeDrafts.delete(id);
}

export function saveRecordingChunk(record, index, blob) {
  return operation([RECORDS, CHUNKS], "readwrite", (tx) => {
    const records = tx.objectStore(RECORDS);
    const request = records.get(record.id);
    request.onsuccess = () => {
      if (request.result?.state !== "recording") {
        tx.abort();
        return;
      }
      tx.objectStore(CHUNKS).put({ recordingId: record.id, index, blob });
      records.put({ ...request.result, updatedAt: Date.now() });
    };
  });
}

function getChunks(id) {
  return operation(CHUNKS, "readonly", (tx) => tx.objectStore(CHUNKS).getAll(chunkRange(id)));
}

export async function listDeviceRecordings(ownerId) {
  const records = await operation(RECORDS, "readonly", (tx) => tx.objectStore(RECORDS).index("ownerId").getAll(ownerId));
  return records.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteDeviceRecording(id, ownerId) {
  const record = await getRecord(id);
  if (!record || record.ownerId !== ownerId || activeDrafts.has(id)) return false;
  return withAvailableLock(id, async () => {
    await operation([RECORDS, CHUNKS], "readwrite", (tx) => {
      tx.objectStore(CHUNKS).delete(chunkRange(id));
      tx.objectStore(RECORDS).delete(id);
    });
    return true;
  });
}

function finalizeLocal(record, complete, staleBefore) {
  return operation([RECORDS, CHUNKS], "readwrite", (tx) => {
    const result = { result: null };
    const records = tx.objectStore(RECORDS);
    const metadata = records.get(record.id);
    metadata.onsuccess = () => {
      const current = metadata.result;
      if (current?.state !== "recording" || (staleBefore && current.updatedAt > staleBefore)) return;
      const count = tx.objectStore(CHUNKS).count(chunkRange(record.id));
      count.onsuccess = () => {
        if (!count.result) {
          records.delete(record.id);
          return;
        }
        result.result = { ...current, complete, state: "pending", updatedAt: Date.now() };
        records.put(result.result);
      };
    };
    return result;
  });
}

export async function finishRecording(record, complete) {
  try {
    return await finalizeLocal(record, complete);
  } finally {
    abandonRecording(record.id);
  }
}

function withAvailableLock(id, action) {
  if (activeDrafts.has(id)) return Promise.resolve(null);
  return navigator.locks ? navigator.locks.request(lockName(id), { ifAvailable: true }, (lock) => lock && action()) : action();
}

export async function recoverRecording(id, ownerId) {
  return withAvailableLock(id, async () => {
    const record = await getRecord(id);
    if (record?.ownerId !== ownerId || record.state !== "recording") return null;
    return finalizeLocal(record, false, navigator.locks ? undefined : Date.now() - RECOVERY_DELAY);
  });
}

export async function getDeviceRecording(id, ownerId) {
  const record = await getRecord(id);
  if (record?.ownerId !== ownerId) return null;
  const chunks = await getChunks(id);
  if (!chunks.length) return null;
  return new Blob(chunks.map(({ blob }) => blob), { type: record.mimeType });
}

async function upload(record, request) {
  const video = await getDeviceRecording(record.id, record.ownerId);
  if (!video) throw new Error("There are no saved video parts.");
  const path = `/api/evidence/uploads/${record.id}`;
  const init = await request(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      incidentId: record.incidentId, mimeType: record.mimeType, size: video.size, complete: record.complete,
      lat: record.location?.lat, lon: record.location?.lon,
    }),
  });
  if (init.evidenceId) return init.evidenceId;
  if (!Number.isSafeInteger(init.partBytes) || init.partBytes <= 0 || !Array.isArray(init.received)) {
    throw new Error("The evidence server returned an invalid upload session.");
  }
  const received = new Set(init.received);
  for (let offset = 0, part = 0; offset < video.size; offset += init.partBytes, part += 1) {
    if (received.has(part)) continue;
    await request(`${path}/parts/${part}`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: video.slice(offset, offset + init.partBytes),
    });
  }
  const { evidenceId } = await request(`${path}/complete`, { method: "POST" });
  if (!evidenceId) throw new Error("The evidence server did not confirm the upload.");
  return evidenceId;
}

export async function prepareCapture(recorder, { ownerId, incidentId, location, request, onStatus, onStop }) {
  const mimeType = (recorder.mimeType || "video/webm").split(";")[0];
  const draft = await beginRecording(ownerId, incidentId, mimeType, location).catch(() => null);
  if (!draft) onStatus("Device storage is unavailable. Keep SafeCircle open to upload the recording.");
  let writes = Promise.resolve();
  let index = 0;
  let complete = true;
  let durable = true;
  const fallback = [];

  recorder.ondataavailable = ({ data }) => {
    if (!data.size) return;
    if (!draft) {
      fallback.push(data);
      return;
    }
    const part = index++;
    writes = writes.then(() => durable ? saveRecordingChunk(draft, part, data) : undefined).catch(() => {
      durable = false;
      complete = false;
      onStatus("Device storage stopped saving video. The available portion will be kept.");
      if (recorder.state !== "inactive") recorder.stop();
    });
  };
  recorder.onerror = () => { complete = false; };
  recorder.onstop = async () => {
    onStop();
    try {
      await writes;
      if (draft) {
        if (!await finishRecording(draft, complete)) {
          onStatus("No video data was saved.");
          return;
        }
        onStatus("Evidence saved on this device. Upload pending.");
        await syncDeviceRecordings(ownerId, request);
        const saved = await getRecord(draft.id);
        if (saved?.state === "synced") onStatus("Evidence synced to the server.");
        if (saved?.state === "failed") onStatus("Evidence is saved on this device. Upload will retry.");
        if (saved?.state === "blocked") onStatus("Evidence is saved on this device. Open the Evidence Vault for upload details.");
      } else if (fallback.length) {
        const blob = new Blob(fallback, { type: mimeType });
        const form = new FormData();
        form.append("video", blob, mimeType === "video/mp4" ? "evidence.mp4" : "evidence.webm");
        form.append("incidentId", incidentId);
        form.append("complete", String(complete));
        for (const key of ["lat", "lon"]) {
          if (Number.isFinite(location?.[key])) form.append(key, location[key]);
        }
        await request("/api/evidence", { method: "POST", body: form });
        onStatus("Evidence synced to the server.");
      } else {
        onStatus("No video data was recorded.");
      }
    } catch {
      onStatus(draft ? "Evidence recovery is available in the Evidence Vault." : "Evidence could not be saved.");
    }
  };
  return async () => {
    if (draft) {
      abandonRecording(draft.id);
      await deleteDeviceRecording(draft.id, ownerId);
    }
  };
}

export function subscribeToDeviceEvidence(ownerId, listener) {
  const notify = ({ detail }) => {
    if (detail.ownerId === ownerId) listener(detail.state);
  };
  changes.addEventListener("change", notify);
  return () => changes.removeEventListener("change", notify);
}

function notifyDeviceEvidence(ownerId, state) {
  changes.dispatchEvent(new CustomEvent("change", { detail: { ownerId, state } }));
}

function canSync(record) {
  return record.state === "pending" || record.state === "failed"
    || (record.state === "recording" && !!navigator.locks)
    // Older clients permanently blocked recordings when the upload session disappeared.
    || (record.state === "blocked" && record.error === "Upload not found");
}

async function syncQueue(ownerId, request) {
  const records = await listDeviceRecordings(ownerId);
  for (const record of records.filter(canSync)) {
    await withAvailableLock(record.id, async () => {
      let current = await getRecord(record.id);
      if (current?.ownerId !== ownerId || !canSync(current)) return;
      if (current.state === "recording") {
        // The recorder in any open tab holds this lock until it stops.
        current = await finalizeLocal(current, false);
        if (!current) {
          notifyDeviceEvidence(ownerId);
          return;
        }
      }

      let result;
      try {
        const evidenceId = await upload(current, request);
        result = { state: "synced", evidenceId, error: null };
      } catch (error) {
        const missingSession = error.status === 404 && error.message === "Upload not found";
        const blocked = !missingSession && [400, 404, 410, 413].includes(error.status);
        result = { state: blocked ? "blocked" : "failed", error: error.message };
      }
      await writeRecord({ ...current, ...result });
      notifyDeviceEvidence(ownerId, result.state);
    });
  }
}

export function syncDeviceRecordings(ownerId, request) {
  // A recording can finish after the current pass has read the device queue.
  const previous = syncing.get(ownerId);
  const sync = () => syncQueue(ownerId, request);
  const work = (previous ? previous.then(sync, sync) : sync()).finally(() => {
    if (syncing.get(ownerId) === work) syncing.delete(ownerId);
  });
  syncing.set(ownerId, work);
  return work;
}

export function watchDeviceRecordings(ownerId, request) {
  const sync = () => {
    if (!document.hidden && navigator.onLine && !syncing.has(ownerId)) {
      syncDeviceRecordings(ownerId, request).catch(() => {});
    }
  };
  const timer = setInterval(sync, 30_000);
  window.addEventListener("online", sync);
  document.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    clearInterval(timer);
    window.removeEventListener("online", sync);
    document.removeEventListener("visibilitychange", sync);
  };
}
