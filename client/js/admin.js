// js/admin.js
console.log("admin.js loaded");

const socket = io({
  auth: { token: localStorage.getItem("sc_token") || "" }
});

let adminMap;
let totalAlertsCount = 0;
let resolvedCount = 0;
let activeAlertsCount = 0;
let alertMarkers = {};
const closedIncidents = new Set();
let volunteerMarkers = {};

// ===== MAP ICONS =====
const alertIcon = L.icon({
  iconUrl: "icons/marker-icon-red.png",
  shadowUrl: "icons/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41]
});

const volIcon = L.icon({
  iconUrl: "icons/marker-icon-green.png",
  shadowUrl: "icons/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41]
});

// ===== INIT MAP =====
function initAdminMap() {
  adminMap = L.map("adminMap").setView([28.61, 77.20], 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19
  }).addTo(adminMap);
}

// ===== UPDATE STATS =====
function updateStats() {
  document.getElementById("totalAlerts").textContent = totalAlertsCount;
  document.getElementById("resolvedAlerts").textContent = resolvedCount;
  document.getElementById("activeAlerts").textContent = activeAlertsCount;
}

// ===== ADD ALERT TO UI =====
function addAlertToUI(data) {
  if (closedIncidents.has(data.emergencyId)) return false;
  const list = document.getElementById("alertsList");

  // remove empty message
  const empty = list.querySelector(".empty-msg");
  if (empty) empty.remove();

  const id = data.emergencyId ? "emr-" + data.emergencyId : "alert-" + Date.now();
  const existing = document.getElementById(id);
  if (existing) {
    if (existing.dataset.resolved === "true") return false;
    existing.querySelector(".alert-coordinates").textContent = `📍 Lat: ${data.lat.toFixed(4)}, Lon: ${data.lon.toFixed(4)}`;
    const count = existing.querySelector(".notified-count");
    count.textContent = Math.max(Number(count.textContent), data.notified || 0);
    alertMarkers[id]?.setLatLng([data.lat, data.lon]);
    return false;
  }

  const div = document.createElement("div");
  div.className = "alert-row";
  div.id = id;
  div.dataset.emergencyId = data.emergencyId || "";

  div.innerHTML = `
    <div class="alert-row-header">
      <span class="alert-row-title">🚨 SOS Alert</span>
      <span class="alert-row-time">${new Date(data.time).toLocaleTimeString()}</span>
    </div>
    <p class="alert-coordinates">📍 Lat: ${data.lat.toFixed(4)}, Lon: ${data.lon.toFixed(4)}</p>
    <p>👥 Notified: <span class="notified-count">${data.notified || 0}</span> volunteer(s)</p>
    <button class="resolve-btn" data-id="${id}">✅ Mark Resolved</button>
  `;

  // resolve button
  div.querySelector(".resolve-btn").addEventListener("click", (e) => {
    const cardId = e.target.dataset.id;
    resolveAlert(cardId);
  });

  list.prepend(div);

  // add to map
  if (adminMap) {
    const marker = L.marker([data.lat, data.lon], { icon: alertIcon })
      .addTo(adminMap)
      .bindPopup(`🚨 SOS at ${new Date(data.time).toLocaleTimeString()}`)
      .openPopup();
    alertMarkers[id] = marker;
    adminMap.setView([data.lat, data.lon], 14);
  }
  return true;
}

// ===== RESOLVE ALERT =====
function markResolved(emergencyId) {
  if (!emergencyId) return;
  closedIncidents.add(emergencyId);
  const id = "emr-" + emergencyId;
  const card = document.getElementById(id);
  if (!card) return;

  if (card.dataset.resolved === "true") return;
  card.dataset.resolved = "true";

  card.style.borderColor = "rgba(34, 197, 94, 0.4)";
  card.style.background = "rgba(34, 197, 94, 0.06)";
  const title = card.querySelector(".alert-row-title");
  if (title) title.textContent = "✅ Resolved";
  const btn = card.querySelector(".resolve-btn");
  if (btn) btn.remove();

  resolvedCount++;
  activeAlertsCount = Math.max(0, activeAlertsCount - 1);
  updateStats();

  // remove marker from map
  if (alertMarkers[id] && adminMap) {
    adminMap.removeLayer(alertMarkers[id]);
    delete alertMarkers[id];
  }
}

async function resolveAlert(id) {
  const card = document.getElementById(id);
  if (!card?.dataset.emergencyId || card.dataset.resolved === "true") return;
  const emergencyId = card.dataset.emergencyId;
  const button = card.querySelector(".resolve-btn");
  if (button) button.disabled = true;
  try {
    const response = await fetch(`/api/system/emergency/${emergencyId}/resolve`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${localStorage.getItem("sc_token")}` },
    });
    if (!response.ok) throw new Error("Could not confirm that this emergency was resolved.");
    markResolved(emergencyId);
  } catch (err) {
    if (button) button.disabled = false;
    alert(err.message);
  }
}

// ===== ADD VOLUNTEER TO UI =====
function addVolunteerToUI(data) {
  const list = document.getElementById("volunteersList");

  const empty = list.querySelector(".empty-msg");
  if (empty) empty.remove();

  // avoid duplicates
  const existing = document.getElementById(`vol-${data.socketId}`);
  if (existing) {
    existing.querySelector(".volunteer-display-name").textContent = data.name;
    existing.querySelector(".volunteer-row-info").textContent = `📍 ${data.lat.toFixed(4)}, ${data.lon.toFixed(4)}`;
    volunteerMarkers[data.socketId]?.setLatLng([data.lat, data.lon]);
    return;
  }

  const div = document.createElement("div");
  div.className = "volunteer-row";
  div.id = `vol-${data.socketId}`;

  div.innerHTML = `
    <div>
      <div class="volunteer-row-name">
        <span class="online-dot"></span><span class="volunteer-display-name"></span>
      </div>
      <div class="volunteer-row-info">
        📍 ${data.lat.toFixed(4)}, ${data.lon.toFixed(4)}
      </div>
    </div>
    <div style="font-size:0.75rem; color:#6b7280;">Online</div>
  `;
  div.querySelector(".volunteer-display-name").textContent = data.name;

  list.appendChild(div);

  // add to map
  if (adminMap) {
    const popup = document.createElement("span");
    popup.textContent = `🟢 ${data.name} (online)`;
    const marker = L.marker([data.lat, data.lon], { icon: volIcon })
      .addTo(adminMap)
      .bindPopup(popup);
    volunteerMarkers[data.socketId] = marker;
  }

  // update count
  document.getElementById("onlineVolunteers").textContent =
    Object.keys(volunteerMarkers).length;
}

// ===== REMOVE VOLUNTEER FROM UI =====
function removeVolunteerFromUI(socketId) {
  const el = document.getElementById(`vol-${socketId}`);
  if (el) el.remove();

  if (volunteerMarkers[socketId] && adminMap) {
    adminMap.removeLayer(volunteerMarkers[socketId]);
    delete volunteerMarkers[socketId];
  }

  document.getElementById("onlineVolunteers").textContent =
    Object.keys(volunteerMarkers).length;

  const list = document.getElementById("volunteersList");
  if (list.children.length === 0) {
    list.innerHTML = `<p class="empty-msg">No volunteers online right now.</p>`;
  }
}

let pendingAdminEvents = null;

function onceSynced(apply) {
  return (data) => {
    if (pendingAdminEvents) pendingAdminEvents.push(() => apply(data));
    else apply(data);
  };
}

function showAlert(data) {
  if (addAlertToUI(data)) {
    totalAlertsCount++;
    activeAlertsCount++;
    updateStats();
  }
  if (data.responders) showResponder(data.emergencyId, data.responders[0]?.volunteerName);
}

async function syncAdminDashboard() {
  if (pendingAdminEvents) return;
  const pending = [];
  pendingAdminEvents = pending;
  try {
    const result = await socket.timeout(8000).emitWithAck("sync-admin", {});
    if (pendingAdminEvents !== pending || !result.success) return;
    const activeIds = new Set(result.incidents.map((incident) => incident.emergencyId));
    for (const card of document.querySelectorAll("#alertsList .alert-row[data-emergency-id]")) {
      if (!activeIds.has(card.dataset.emergencyId)) markResolved(card.dataset.emergencyId);
    }
    result.incidents.forEach(showAlert);

    const onlineIds = new Set(result.volunteers.map((volunteer) => volunteer.socketId));
    for (const id of Object.keys(volunteerMarkers)) {
      if (!onlineIds.has(id)) removeVolunteerFromUI(id);
    }
    result.volunteers.forEach(addVolunteerToUI);
  } catch (error) {
    console.warn("Could not refresh the admin dashboard:", error.message);
  } finally {
    if (pendingAdminEvents === pending) {
      pendingAdminEvents = null;
      pending.forEach((apply) => apply());
    }
  }
}
socket.on("connect", syncAdminDashboard);
document.addEventListener("DOMContentLoaded", () => {
  setInterval(() => {
    if (socket.connected) syncAdminDashboard();
  }, 30_000);
});

socket.on("disconnect", () => { pendingAdminEvents = null; });
socket.on("admin-new-alert", onceSynced(showAlert));
socket.on("admin-incident-updated", onceSynced(showAlert));
socket.on("admin-emergency-ended", onceSynced(({ emergencyId }) => markResolved(emergencyId)));
socket.on("admin-volunteer-online", onceSynced(addVolunteerToUI));
socket.on("admin-volunteer-offline", onceSynced(({ socketId }) => removeVolunteerFromUI(socketId)));

function showResponder(emergencyId, name) {
  if (!emergencyId) return;
  const cardId = "emr-" + emergencyId;
  const card = document.getElementById(cardId);
  if (!card || card.dataset.resolved === "true") return;
  let volInfo = card.querySelector(".vol-resp-info");
  if (!name) {
    volInfo?.remove();
    return;
  }
  if (!volInfo) {
    volInfo = document.createElement("p");
    volInfo.className = "vol-resp-info";
    volInfo.style.color = "#4ade80";
    volInfo.style.margin = "4px 0";
    const btn = card.querySelector(".resolve-btn");
    if (btn) card.insertBefore(volInfo, btn);
    else card.appendChild(volInfo);
  }
  volInfo.textContent = `🙋 ${name} is responding`;
}

socket.on("incident-responders", onceSynced(({ emergencyId, responders }) =>
  showResponder(emergencyId, responders[0]?.volunteerName)));

// ===== INIT =====
document.addEventListener("DOMContentLoaded", () => {
  initAdminMap();
});
