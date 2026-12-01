// js/evidence.js
console.log("evidence.js loaded");

let db;

// ===== OPEN INDEXEDDB =====
const recovery = () => import("/shared/evidence-recovery.js");
async function openDB() {
  return (await recovery()).openEvidenceDatabase();
}

function deviceSession() {
  const user = JSON.parse(localStorage.getItem("sc_user") || "null");
  return { ownerId: user?._id || user?.id, token: localStorage.getItem("sc_token") };
}

function deviceRequest(token) {
  return async (path, options) => {
    if (localStorage.getItem("sc_token") !== token) throw new Error("The recording session changed.");
    const res = await fetch(path, {
      ...options, signal: AbortSignal.timeout(120_000),
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(body.message || "Upload failed.");
      error.status = res.status;
      throw error;
    }
    return body;
  };
}

async function loadDeviceQueue() {
  const { ownerId, token } = deviceSession();
  if (!ownerId || !token) return;
  const evidence = await recovery();
  const records = await evidence.listDeviceRecordings(ownerId);
  const section = document.getElementById("deviceQueue");
  section.replaceChildren();
  for (const record of records) {
    const row = document.createElement("p");
    row.textContent = `${new Date(record.updatedAt).toLocaleString()} · ${{
      synced: "Synced to server", pending: "Upload pending", failed: "Upload needs retry", recording: "Recording or interrupted",
      blocked: "Upload unavailable",
    }[record.state]} `;
    const button = document.createElement("button");
    const download = ["synced", "blocked"].includes(record.state);
    button.textContent = record.state === "recording" ? "Recover" : download ? "Download device copy" : "Retry uploads";
    if (record.error) row.append(document.createTextNode(record.error + " "));
    button.onclick = async () => {
      button.disabled = true;
      try {
        if (download) {
          const blob = await evidence.getDeviceRecording(record.id, ownerId);
          if (!blob) throw new Error("No device copy is available.");
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = `evidence-${record.id}.${blob.type === "video/mp4" ? "mp4" : "webm"}`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 30_000);
        } else {
          if (record.state === "recording" && !await evidence.recoverRecording(record.id, ownerId)) {
            throw new Error("The recording is active or has no recoverable video.");
          }
          await evidence.syncDeviceRecordings(ownerId, deviceRequest(token));
        }
      } catch (error) {
        row.append(document.createTextNode(error.message));
      } finally {
        button.disabled = false;
      }
    };
    section.append(row);
    row.append(button);
  }
}

// ===== LOAD ALL VIDEOS =====
async function loadEvidences() {
  const grid = document.getElementById("evidenceGrid");

  try {
    db = await openDB();
    const tx = db.transaction("videos", "readonly");
    const store = tx.objectStore("videos");

    const [allKeys, allVideos] = await Promise.all([store.getAllKeys(), store.getAll()].map((request) =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }),
    ));

    if (allVideos.length === 0) {
      grid.innerHTML = `
        <div class="empty-state">
          <h2>No recordings found</h2>
          <p>Emergency recordings will appear here after you trigger an alert.</p>
        </div>
      `;
      updateStats([], 0);
      return;
    }

    // update stats
    const totalSize = allVideos.reduce((acc, v) => acc + (v.video?.size || 0), 0);
    updateStats(allVideos, totalSize);

    // render cards
    grid.innerHTML = "";
    allVideos.forEach((entry, i) => {
      const key = allKeys[i];
      const url = URL.createObjectURL(entry.video);
      const date = new Date(entry.time);
      const sizeKB = ((entry.video?.size || 0) / 1024).toFixed(1);

      const card = document.createElement("div");
      card.className = "evidence-card";
      card.id = `card-${key}`;

      card.innerHTML = `
        <video src="${url}" controls></video>
        <div class="evidence-meta">
          <span>📅 ${date.toLocaleDateString()}</span>
          <span>🕐 ${date.toLocaleTimeString()}</span>
          <span>💾 ${sizeKB} KB</span>
          <span>🔑 ID: ${key}</span>
        </div>
        <div class="evidence-actions">
          <button class="btn-download" data-url="${url}" data-time="${entry.time}">
            ⬇ Download
          </button>
          <button class="btn-delete" data-key="${key}">
            🗑 Delete
          </button>
        </div>
      `;

      // download
      card.querySelector(".btn-download").addEventListener("click", (e) => {
        const a = document.createElement("a");
        a.href = e.target.dataset.url;
        a.download = `evidence_${e.target.dataset.time}.webm`;
        a.click();
      });

      // delete
      card.querySelector(".btn-delete").addEventListener("click", (e) => {
        const k = parseInt(e.target.dataset.key);
        deleteEvidence(k, card);
      });

      grid.appendChild(card);
    });

  } catch (err) {
    console.error("Evidence load error:", err);
    grid.innerHTML = `
      <div class="empty-state">
        <h2>Failed to load evidence</h2>
        <p>Check console for details.</p>
      </div>
    `;
  }
}

// ===== UPDATE STATS =====
function updateStats(videos, totalBytes) {
  document.getElementById("totalCount").textContent = videos.length;
  document.getElementById("totalSize").textContent =
    (totalBytes / (1024 * 1024)).toFixed(2) + " MB";

  if (videos.length > 0) {
    const latest = new Date(videos[videos.length - 1].time);
    document.getElementById("latestDate").textContent =
      latest.toLocaleDateString();
  } else {
    document.getElementById("latestDate").textContent = "—";
  }
}

// ===== DELETE ONE =====
function deleteEvidence(key, cardEl) {
  if (!confirm("Delete this recording permanently?")) return;

  const tx = db.transaction("videos", "readwrite");
  tx.objectStore("videos").delete(key);
  tx.oncomplete = () => {
    cardEl.remove();
    console.log(`Deleted key: ${key}`);

    // reload stats
    loadEvidences();
  };
}

// ===== CLEAR ALL =====

  async function loadSyncedEvidence() {
    const grid = document.getElementById("syncedEvidenceGrid");
    const subtitle = document.getElementById("syncedSubtitle");
    const token = localStorage.getItem("sc_token");

    if (!token) {
      grid.innerHTML = `<div class="empty-state"><h2>Log in to view synced evidence</h2></div>`;
      return;
    }

    try {
      const res = await fetch("/api/evidence", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();

      if (!data.success) {
        grid.innerHTML = `<div class="empty-state"><h2>Could not load synced evidence</h2></div>`;
        return;
      }

      const items = data.evidence;
      const user = JSON.parse(localStorage.getItem("sc_user") || "null");
      subtitle.textContent =
        user?.role === "admin"
          ? `Showing evidence from all users (${items.length} total).`
          : `Showing your own synced recordings (${items.length} total).`;

      if (items.length === 0) {
        grid.innerHTML = `<div class="empty-state"><h2>No synced recordings yet</h2></div>`;
        return;
      }

      grid.innerHTML = "";
      items.forEach((item) => {
        const date = new Date(item.recordedAt);
        const card = document.createElement("div");
        card.className = "evidence-card";
        card.innerHTML = `
          <video controls hidden></video><button type="button">Load recording</button>
          <div class="evidence-meta">
            <span>📅 ${date.toLocaleDateString()}</span>
            <span>🕐 ${date.toLocaleTimeString()}</span>
            <span class="evidence-owner"></span>
          </div>
        `;
        card.querySelector(".evidence-owner").textContent = item.user?.name || "Anonymous";
        const video = card.querySelector("video");
        const button = card.querySelector("button");
        button.onclick = async () => {
          button.disabled = true;
          try {
            const result = await fetch(`/api/evidence/${item._id}/playback`, {
              method: "POST", headers: { Authorization: `Bearer ${token}` },
            });
            if (!result.ok) throw new Error("Playback unavailable");
            video.src = (await result.json()).path;
            video.hidden = false;
            button.hidden = true;
          } catch {
            button.textContent = "Retry playback";
          } finally {
            button.disabled = false;
          }
        };
        video.onerror = () => {
          video.hidden = true;
          button.hidden = false;
          button.textContent = "Retry playback";
        };
        grid.appendChild(card);
      });
    } catch (err) {
      console.error("Synced evidence load error:", err);
      grid.innerHTML = `<div class="empty-state"><h2>Server offline</h2></div>`;
    }
  }

document.addEventListener("DOMContentLoaded", () => {

  loadEvidences();
  loadSyncedEvidence();
  loadDeviceQueue().catch(() => {});
  const { ownerId, token } = deviceSession();
  if (ownerId && token) {
    recovery().then(({ subscribeToDeviceEvidence, watchDeviceRecordings }) => {
      subscribeToDeviceEvidence(ownerId, (state) => {
        loadDeviceQueue().catch(() => {});
        if (state === "synced") loadSyncedEvidence();
      });
      watchDeviceRecordings(ownerId, deviceRequest(token));
    }).catch(() => {});
  }

  document.getElementById("clearAllBtn").addEventListener("click", async () => {
    if (!confirm("Delete ALL recordings permanently? This cannot be undone.")) return;

    const tx = db.transaction("videos", "readwrite");
    tx.objectStore("videos").clear();
    tx.oncomplete = () => {
      console.log("All evidence cleared");
      loadEvidences();
    };
  });
});
