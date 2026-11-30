// js/dashboard.js
console.log("dashboard.js loaded");

const socket = io({ auth: { token: localStorage.getItem("sc_token") || "" } });

let dashMap;
let volunteerMarker;
let alertMarkers = [];
let isOnline = false;
let volName = "";
let volLat = null;
let volLon = null;
let locationInterval = null;
let activeEmergencyId = null;
let victimMapMarker = null;

// ===== LIVE LOCATION UPDATES =====
function startVolunteerLocationUpdates(emergencyId) {
  activeEmergencyId = emergencyId;
  if (locationInterval) return;
  locationInterval = setInterval(() => {
    if (!isOnline || !socket.connected) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!isOnline || !socket.connected) return;
        volLat = pos.coords.latitude;
        volLon = pos.coords.longitude;
        if (volunteerMarker) volunteerMarker.setLatLng([volLat, volLon]);
        socket.volatile.emit("volunteer-location-update", {
          emergencyId: activeEmergencyId,
          lat: volLat,
          lon: volLon
        });
      },
      () => {},
      { enableHighAccuracy: true, timeout: 5000, maximumAge: 10000 }
    );
  }, 10000);
}

function stopVolunteerLocationUpdates() {
  if (!isOnline && locationInterval) {
    clearInterval(locationInterval);
    locationInterval = null;
  }
  activeEmergencyId = null;
}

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

// ===== HELPERS =====
function addLog(msg, type = "info") {
  const log = document.getElementById("activityLog");
  if (!log) return;
  const div = document.createElement("div");
  div.className = `status-entry ${type}`;
  div.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  log.prepend(div);
}

function setbadge(online) {
  const badge = document.getElementById("statusBadge");
  if (!badge) return;
  if (online) {
    badge.className = "online-badge";
    badge.textContent = "● Online";
  } else {
    badge.className = "offline-badge";
    badge.textContent = "● Offline";
  }
}

// ===== INIT MAP =====
function initDashMap(lat, lon) {
  if (dashMap) {
    dashMap.setView([lat, lon], 14);
    volunteerMarker.setLatLng([lat, lon]);
    return;
  }
  dashMap = L.map("dashMap").setView([lat, lon], 14);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19
  }).addTo(dashMap);

  // show volunteer's own position
  volunteerMarker = L.marker([lat, lon], { icon: volIcon })
    .addTo(dashMap)
    .bindPopup("📍 Your Location")
    .openPopup();
}

// ===== SHOW ALERT ON MAP =====
function showAlertOnMap(lat, lon, distance, emergencyId) {
  if (!dashMap) return;

  const marker = L.marker([lat, lon], { icon: alertIcon })
    .addTo(dashMap)
    .bindPopup(`🚨 Person needs help — ${distance} km away`)
    .openPopup();

  alertMarkers.push({ marker, emergencyId });
  dashMap.setView([lat, lon], 14);
}

// ===== SHOW ALERT CARD =====
function showAlertCard(data) {
  const feed = document.getElementById("alertFeed");
  if (!feed) return;

  if ([...feed.querySelectorAll(".alert-card")].some((card) => card.dataset.emergencyId === data.emergencyId)) return;
  feed.querySelector(".no-alerts")?.remove();

  const card = document.createElement("div");
  card.className = "alert-card";
  const cardId = "alert-" + data.emergencyId;
  card.id = cardId;
  card.dataset.emergencyId = data.emergencyId || "";

  card.innerHTML = `
    <h3>🚨 Emergency Alert Nearby</h3>
    <p>📍 Distance: <strong>${data.distance} km</strong></p>
    <p>🕐 Time: ${new Date(data.time).toLocaleTimeString()}</p>
    <p>📌 Coordinates: ${data.lat.toFixed(4)}, ${data.lon.toFixed(4)}</p>
    <br/>
    <button class="respond-btn" id="respondBtn-${cardId}">
      ✅ I am Responding
    </button>
    <button class="dismiss-btn" id="dismissBtn-${cardId}">
      ✖ Dismiss
    </button>
  `;

  feed.prepend(card);

  // respond button
  const emergencyId = data.emergencyId || null;
  const respondButton = card.querySelector(`#respondBtn-${cardId}`);
  respondButton.addEventListener("click", async () => {
    respondButton.disabled = true;
    try {
      const result = await socket.timeout(8000).emitWithAck("volunteer-responding", {
        emergencyId, lat: volLat, lon: volLon,
      });
      if (!result.success) throw new Error(result.message);
      addLog("✅ You responded to the alert", "success");
      respondButton.textContent = "✅ Responding";
      card.style.borderColor = "rgba(34, 197, 94, 0.5)";
      startVolunteerLocationUpdates(result.mission.emergencyId);
    } catch (error) {
      addLog(error.message || "Could not confirm your response.", "warning");
      respondButton.disabled = false;
    }
  });

  // dismiss button
  card.querySelector(`#dismissBtn-${cardId}`).addEventListener("click", () => {
    card.remove();
    addLog("✖ Alert dismissed", "warning");
    if (feed.children.length === 0) {
      feed.innerHTML = `<p class="no-alerts">No active alerts nearby. Stay on standby.</p>`;
    }
  });
}

// ===== BROWSER NOTIFICATION =====
function sendBrowserNotification(distance) {
  if (!("Notification" in window)) return;

  if (Notification.permission === "granted") {
    new Notification("🚨 SafeCircle Alert", {
      body: `Someone needs help ${distance} km from you. Open dashboard to respond.`,
      icon: "icons/marker-icon-red.png"
    });
  } else if (Notification.permission !== "denied") {
    Notification.requestPermission().then((perm) => {
      if (perm === "granted") {
        new Notification("🚨 SafeCircle Alert", {
          body: `Someone needs help ${distance} km from you.`,
          icon: "icons/marker-icon-red.png"
        });
      }
    });
  }
}

// ===== SOCKET EVENTS =====
async function registerVolunteer() {
  const result = await socket.timeout(8000).emitWithAck("volunteer-online", {
    name: volName, lat: volLat, lon: volLon,
  });
  if (!result.success) throw new Error(result.message);
  const activeAlertIds = new Set(result.alerts.map((alert) => alert.emergencyId));
  for (const { emergencyId } of alertMarkers.slice()) {
    if (emergencyId !== result.mission?.emergencyId && !activeAlertIds.has(emergencyId)) removeAlert(emergencyId);
  }
  for (const alert of result.alerts) {
    if (!alertMarkers.some((item) => item.emergencyId === alert.emergencyId)) {
      showAlertOnMap(alert.lat, alert.lon, alert.distance, alert.emergencyId);
      sendBrowserNotification(alert.distance);
    }
    showAlertCard(alert);
    socket.emit("volunteer-alert-received", { emergencyId: alert.emergencyId });
  }
  startVolunteerLocationUpdates(result.mission?.emergencyId || null);
}

socket.on("connect", () => {
  console.log("🔗 Dashboard connected:", socket.id);
  addLog("Connected to SafeCircle server");
  if (isOnline) registerVolunteer().catch(() => addLog("Could not restore volunteer status.", "warning"));
});

socket.on("connect_error", () => {
  addLog("⚠️ Server offline — running in demo mode", "warning");
});
socket.on("volunteer-presence-expired", () => {
  if (isOnline) registerVolunteer().catch(() => addLog("Could not refresh volunteer status.", "warning"));
});

// INCOMING ALERT FROM SERVER
socket.on("incoming-alert", (data) => {
  if (!isOnline && !locationInterval) return;
  const known = alertMarkers.some((item) => item.emergencyId === data.emergencyId);
  if (!known) addLog(`🚨 Alert received — ${data.distance} km away`, "warning");

  // show on map
  if (!known) {
    showAlertOnMap(data.lat, data.lon, data.distance, data.emergencyId);
  }

  // show alert card
  showAlertCard(data);
  socket.emit("volunteer-alert-received", { emergencyId: data.emergencyId });

  // browser notification
  if (!known) sendBrowserNotification(data.distance);
});


// VICTIM LIVE LOCATION RELAY
socket.on("victim-location-update", (data) => {
  if (!dashMap || data.emergencyId !== activeEmergencyId) return;
  if (!victimMapMarker) {
    victimMapMarker = L.marker([data.lat, data.lon], { icon: alertIcon })
      .addTo(dashMap)
      .bindPopup("🚨 Victim Location");
  } else {
    victimMapMarker.setLatLng([data.lat, data.lon]);
  }
  dashMap.setView([data.lat, data.lon], 14);
});

function removeAlert(id) {
  const feed = document.getElementById("alertFeed");
  for (const card of feed.querySelectorAll(".alert-card")) {
    if (card.dataset.emergencyId === id) card.remove();
  }
  alertMarkers = alertMarkers.filter(({ marker, emergencyId }) => {
    if (emergencyId !== id) return true;
    marker.remove();
    return false;
  });
}

socket.on("alert-unavailable", ({ emergencyId }) => removeAlert(emergencyId));
socket.on("volunteer-mission", ({ emergencyId }) => startVolunteerLocationUpdates(emergencyId));
socket.on("volunteer-mission-released", ({ emergencyId }) => {
  if (emergencyId !== activeEmergencyId) return;
  stopVolunteerLocationUpdates();
  victimMapMarker?.remove();
  victimMapMarker = null;
});

// Emergency ended by user
socket.on("emergency-stopped", (data) => {
  const endedMission = data.emergencyId === activeEmergencyId;
  if (endedMission) {
    stopVolunteerLocationUpdates();
    victimMapMarker?.remove();
    victimMapMarker = null;
  }
  removeAlert(data.emergencyId);

  addLog("✅ Emergency ended by user", "success");

  // browser notification
  if (endedMission && "Notification" in window && Notification.permission === "granted") {
    new Notification("✅ SafeCircle — Emergency Resolved", {
      body: "The user has ended the emergency. Thank you for being on standby.",
      icon: "icons/marker-icon-green.png"
    });
  }
});

// ===== GO ONLINE / OFFLINE =====
document.addEventListener("DOMContentLoaded", () => {
  const goOnlineBtn = document.getElementById("goOnlineBtn");
  const goOfflineBtn = document.getElementById("goOfflineBtn");
  const nameInput = document.getElementById("volName");

  // Request notification permission on load
  if ("Notification" in window && Notification.permission !== "granted") {
    Notification.requestPermission();
  }

  goOnlineBtn.addEventListener("click", () => {
    volName = nameInput.value.trim();

    if (!volName) {
      alert("Please enter your name first.");
      return;
    }

    if (!navigator.geolocation) return addLog("GPS is required to go online.", "warning");
    goOnlineBtn.disabled = true;
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        volLat = pos.coords.latitude;
        volLon = pos.coords.longitude;

        // init map
        initDashMap(volLat, volLon);

        try {
          await registerVolunteer();
          isOnline = true;
          setbadge(true);
          goOnlineBtn.style.display = "none";
          goOfflineBtn.style.display = "block";
          nameInput.disabled = true;
          addLog(`✅ You are now online as "${volName}"`, "success");
        } catch (error) {
          addLog(error.message || "Could not confirm volunteer status.", "warning");
        } finally {
          goOnlineBtn.disabled = false;
        }
      },
      () => {
        goOnlineBtn.disabled = false;
        addLog("Enable GPS to receive nearby alerts.", "warning");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  goOfflineBtn.addEventListener("click", () => {
    isOnline = false;
    stopVolunteerLocationUpdates();
    socket.emit("volunteer-offline");
    setbadge(false);
    goOnlineBtn.style.display = "block";
    goOfflineBtn.style.display = "none";
    nameInput.disabled = false;
    addLog("🔴 You are now offline", "warning");

    // clear alert markers
    alertMarkers.forEach(({ marker }) => marker.remove());
    alertMarkers = [];

    document.getElementById("alertFeed").innerHTML =
      `<p class="no-alerts">No active alerts nearby. Stay on standby.</p>`;
  });
});
