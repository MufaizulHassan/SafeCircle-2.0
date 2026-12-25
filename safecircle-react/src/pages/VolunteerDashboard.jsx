import { severityLabel } from "../severity";
import { useEffect, useRef } from "react";
import { useSelector, useDispatch } from "react-redux";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

// Fix Leaflet default marker icon broken by bundler
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "/icons/marker-icon-green.png",
  iconUrl: "/icons/marker-icon-green.png",
  shadowUrl: "/icons/marker-shadow.png",
});

const victimIcon = L.icon({
  iconUrl: "/icons/marker-icon-red.png",
  shadowUrl: "/icons/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

const volunteerIcon = L.icon({
  iconUrl: "/icons/marker-icon-green.png",
  shadowUrl: "/icons/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

import { socket, connectSocket, requestSocket } from "../socket";
import { store } from "../redux/store";
import { refreshRoute } from "../api/route";
import {
  setOnline,
  setOnlinePreference,
  setVolunteerName,
  addActivityLog,
  addLiveAlert,
  replaceLiveAlerts,
  removeLiveAlert,
  setActiveDistance,
  setLiveAI,
  setAlertSeverity,
  setActiveMission,
  clearMission,
} from "../redux/slices/volunteerLiveSlice";

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default function VolunteerDashboard() {
  const dispatch = useDispatch();

  const {
    isOnline,
    volunteerName,
    activityLog,
    liveAlerts,
    activeDistance,
    liveAI,
    alertSeverities,
    activeMission,
  } = useSelector((state) => state.volunteerLive);

  const userLocation = useRef({ lat: null, lon: null });
  const presenceRequest = useRef(null);
  const accepting = useRef(false);
  const presenceGeneration = useRef(0);
  const closedIncidents = useRef(new Set());
  const routeRequest = useRef(null);

  const mapRef = useRef(null);
  const mapInstance = useRef(null);
  const userMarker = useRef(null);
  const victimMarker = useRef(null);
  const routeLine = useRef(null);

  const addLog = (message) => {
    const time = new Date().toLocaleTimeString();
    dispatch(addActivityLog({ message, time }));
  };

  const drawRoute = async (victimLat, victimLon) => {
    const currentMap = mapInstance.current;
    const incidentId = store.getState().volunteerLive.activeMission?.emergencyId;
    if (!currentMap || !incidentId || !Number.isFinite(userLocation.current.lat)) return;
    try {
      const route = await refreshRoute(routeRequest, incidentId, [userLocation.current.lat, userLocation.current.lon, victimLat, victimLon]);
      if (route && mapInstance.current === currentMap
        && store.getState().volunteerLive.activeMission?.emergencyId === incidentId) {
        routeLine.current?.remove();
        routeLine.current = L.polyline(route, { color: "#ef4444", weight: 4 }).addTo(
          currentMap
        );
        currentMap.fitBounds(routeLine.current.getBounds());
      }
    } catch (err) {
      console.warn("Route fetch failed:", err);
    }
  };

  useEffect(() => {
    if (mapInstance.current) return;
    mapInstance.current = L.map(mapRef.current).setView([28.6139, 77.209], 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(mapInstance.current);

    if (Number.isFinite(activeMission?.lat) && Number.isFinite(activeMission?.lon)) {
      victimMarker.current = L.marker([activeMission.lat, activeMission.lon], { icon: victimIcon })
        .addTo(mapInstance.current)
        .bindPopup("🚨 Victim location");
    }

    // Ensure Leaflet recalculates dimensions once container paints
    const resizeTimer = setTimeout(() => {
      mapInstance.current?.invalidateSize();
    }, 100);

    return () => {
      clearTimeout(resizeTimer);
      mapInstance.current?.remove();
      mapInstance.current = null;
      userMarker.current = null;
      victimMarker.current = null;
      routeLine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showMission = (mission) => {
    if (store.getState().volunteerLive.onlinePreference === false) return;
    if (closedIncidents.current.has(mission.emergencyId)) return;
    dispatch(setActiveMission(mission));
    dispatch(removeLiveAlert(mission.emergencyId));
    if (!mapInstance.current || !Number.isFinite(mission.lat) || !Number.isFinite(mission.lon)) return;
    if (!victimMarker.current) {
      victimMarker.current = L.marker([mission.lat, mission.lon], { icon: victimIcon })
        .addTo(mapInstance.current)
        .bindPopup("🚨 Victim location");
    } else {
      victimMarker.current.setLatLng([mission.lat, mission.lon]);
    }
    drawRoute(mission.lat, mission.lon);
    if (Number.isFinite(userLocation.current.lat)) {
      dispatch(setActiveDistance(
        haversineKm(mission.lat, mission.lon, userLocation.current.lat, userLocation.current.lon).toFixed(2)
      ));
    }
  };

  const finishMission = (emergencyId, message = "✅ Emergency ended") => {
    if (!emergencyId) return;
    const wasActive = store.getState().volunteerLive.activeMission?.emergencyId === emergencyId;
    dispatch(clearMission(emergencyId));
    if (!wasActive) return;
    victimMarker.current?.remove();
    routeLine.current?.remove();
    victimMarker.current = null;
    routeLine.current = null;
    routeRequest.current = null;
    addLog(message);
  };

  const syncPresence = async () => {
    if (!socket.connected || !Number.isFinite(userLocation.current.lat) || presenceRequest.current) return;
    const pending = [];
    presenceRequest.current = pending;
    const generation = presenceGeneration.current;
    try {
      const { isOnline, activeMission, volunteerName, onlinePreference } = store.getState().volunteerLive;
      if (onlinePreference === false) return;
      if (onlinePreference === null) {
        const result = await requestSocket("resume-emergency", { asVolunteer: true });
        if (generation !== presenceGeneration.current || !result.success) return;
        if (!result.incident) {
          if (activeMission) finishMission(activeMission.emergencyId);
          return;
        }
      }
      const result = await requestSocket("volunteer-online", { ...userLocation.current, name: volunteerName });
      if (generation !== presenceGeneration.current) return;
      if (!result.success) {
        dispatch(setOnline(false));
        addLog(result.message);
        return;
      }
      dispatch(setOnlinePreference(true));
      dispatch(setOnline(true));
      if (result.mission) showMission(result.mission);
      else if (activeMission) finishMission(activeMission.emergencyId, "Mission is no longer assigned.");
      dispatch(replaceLiveAlerts(result.alerts.map((item) => ({ ...item, id: item.emergencyId }))));
      for (const alert of result.alerts) socket.emit("volunteer-alert-received", { emergencyId: alert.emergencyId });
      if (!isOnline) addLog("✅ You are now online");
    } catch {
      if (generation === presenceGeneration.current) {
        addLog("⚠️ Volunteer status could not be confirmed. Reconnecting will refresh it.");
      }
    } finally {
      if (presenceRequest.current === pending) {
        presenceRequest.current = null;
        if (generation === presenceGeneration.current) pending.forEach((apply) => apply());
      }
    }
  };

  useEffect(() => {
    if (!navigator.geolocation) return;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        const firstLocation = userLocation.current.lat === null;
        userLocation.current = { lat: latitude, lon: longitude };
        if (firstLocation) syncPresence();
        if (mapInstance.current) {
          if (!userMarker.current) {
            userMarker.current = L.marker([latitude, longitude], { icon: volunteerIcon })
              .addTo(mapInstance.current)
              .bindPopup("Your Location");
            mapInstance.current.setView([latitude, longitude], 14);
          } else {
            userMarker.current.setLatLng([latitude, longitude]);
          }
        }
        if (Number.isFinite(activeMission?.lat) && Number.isFinite(activeMission?.lon) && !routeLine.current) {
          drawRoute(activeMission.lat, activeMission.lon);
        }
      },
      (err) => {
        console.warn("Location error:", err);
        addLog("⚠️ Location unavailable — enable GPS permission to receive alerts");
      },
      { enableHighAccuracy: true }
    );
    return () => navigator.geolocation.clearWatch(watchId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const duringSync = (apply) => (data) => {
      if (presenceRequest.current) presenceRequest.current.push(() => apply(data));
      else apply(data);
    };
    const onAlert = (data) => {
      if (closedIncidents.current.has(data.emergencyId)) return;
      const state = store.getState().volunteerLive;
      if (state.onlinePreference === false || state.activeMission?.emergencyId === data.emergencyId) return;
      const known = state.liveAlerts.some((item) => item.emergencyId === data.emergencyId);
      dispatch(addLiveAlert({ ...data, id: data.emergencyId }));
      socket.emit("volunteer-alert-received", { emergencyId: data.emergencyId });
      if (!known) addLog(`🚨 New alert received — ${data.distance} km away`);
    };
    const onSeverity = ({ emergencyId, ...data }) => {
      if (closedIncidents.current.has(emergencyId)) return;
      dispatch(setLiveAI({ ...data, emergencyId }));
      dispatch(setAlertSeverity({ ...data, emergencyId }));
      const effective = store.getState().volunteerLive.liveAI;
      if (effective) addLog(`${severityLabel(effective)} — ${effective.severity.toUpperCase()}`);
    };
    const onLocation = ({ emergencyId, lat, lon }) => {
      const { activeMission } = store.getState().volunteerLive;
      if (activeMission?.emergencyId !== emergencyId) return;
      showMission({ ...activeMission, lat, lon });
      addLog("📍 Victim location updated");
    };
    const subscriptions = {
      "volunteer-presence-expired": syncPresence,
      "incoming-alert": duringSync(onAlert),
      "alert-unavailable": duringSync(({ emergencyId }) => dispatch(removeLiveAlert(emergencyId))),
      "sos-severity-update": duringSync(onSeverity),
      "victim-location-update": duringSync(onLocation),
      "volunteer-mission": duringSync(showMission),
      "volunteer-mission-released": duringSync(({ emergencyId }) => finishMission(emergencyId, "Assignment released.")),
      "emergency-stopped": duringSync(({ emergencyId }) => {
        closedIncidents.current.add(emergencyId);
        finishMission(emergencyId);
      }),
    };
    const onDisconnect = () => {
      presenceGeneration.current += 1;
      presenceRequest.current = null;
      dispatch(setOnline(false));
    };
    for (const [event, handler] of Object.entries(subscriptions)) socket.on(event, handler);
    socket.on("connect", syncPresence);
    socket.on("disconnect", onDisconnect);
    if (socket.connected) syncPresence();
    else {
      dispatch(setOnline(false));
      connectSocket();
    }

    const locationTimer = setInterval(() => {
      const { isOnline, activeMission } = store.getState().volunteerLive;
      if (!socket.connected || !isOnline || !Number.isFinite(userLocation.current.lat)) return;
      socket.volatile.emit("volunteer-location-update", {
        emergencyId: activeMission?.emergencyId,
        ...userLocation.current,
      });
    }, 8000);

    return () => {
      presenceGeneration.current += 1;
      presenceRequest.current = null;
      clearInterval(locationTimer);
      for (const [event, handler] of Object.entries(subscriptions)) socket.off(event, handler);
      socket.off("connect", syncPresence);
      socket.off("disconnect", onDisconnect);
    };
    // Socket listeners read current mission and presence from Redux.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goOnline = () => {
    if (!volunteerName.trim()) {
      alert("Please enter your name first.");
      return;
    }
    if (!Number.isFinite(userLocation.current.lat)) {
      alert("Waiting for your location, try again in a moment.");
      return;
    }
    dispatch(setOnlinePreference(true));
    if (socket.connected) syncPresence();
    else {
      connectSocket();
      addLog("Connecting to confirm volunteer availability");
    }
  };

  const goOffline = async () => {
    presenceGeneration.current += 1;
    presenceRequest.current = null;
    dispatch(setOnlinePreference(false));
    dispatch(setOnline(false));
    dispatch(replaceLiveAlerts([]));
    const currentMission = store.getState().volunteerLive.activeMission;
    if (currentMission) finishMission(currentMission.emergencyId, "Assignment released.");
    if (!socket.connected) {
      addLog("Connection lost while going offline. The server will release the assignment after the reconnect window.");
      return;
    }
    try {
      const result = await requestSocket("volunteer-offline");
      addLog(result.success ? "🔴 You are now offline" : "Server could not confirm your offline status.");
    } catch {
      addLog("Connection lost while going offline. Active assignments expire if you stay disconnected.");
    }
  };

  const acceptAlert = async (item) => {
    if (accepting.current) return;
    accepting.current = true;
    const generation = presenceGeneration.current;
    try {
      const result = await requestSocket("volunteer-responding", {
        emergencyId: item.emergencyId,
        ...userLocation.current,
      });
      if (generation !== presenceGeneration.current) return;
      if (!result.success) {
        addLog(result.message);
        syncPresence();
        return;
      }
      showMission(result.mission);
      dispatch(removeLiveAlert(item.id));
      addLog(`🙋 You accepted an alert ${item.distance} km away`);
    } catch {
      addLog("⚠️ Acceptance could not be confirmed. Reconnect to check your mission.");
      syncPresence();
    } finally {
      accepting.current = false;
    }
  };

  const SEVERITY_COLORS = {
    low: { bg: "var(--green-subtle)", color: "var(--green)", border: "var(--green-border)" },
    medium: { bg: "var(--yellow-subtle)", color: "var(--yellow)", border: "var(--yellow-border)" },
    high: { bg: "var(--orange-subtle)", color: "var(--orange)", border: "var(--orange-border)" },
    critical: { bg: "var(--red-subtle)", color: "var(--red)", border: "var(--red-border)" },
  };

  const getEmotionIcon = (emotion) => {
    switch (emotion) {
      case "fear":
        return "😨";
      case "anger":
        return "😡";
      case "sadness":
        return "😢";
      case "surprise":
        return "😲";
      case "joy":
        return "😊";
      default:
        return "❤️";
    }
  };

  const getAlertSeverity = (alert) => {
    if (alert.emergencyId && alertSeverities[alert.emergencyId]) {
      return alertSeverities[alert.emergencyId];
    }
    return liveAI;
  };

  const getSeverityLabel = (sev) => {
    if (!sev) return null;
    return sev.severity;
  };

  return (
    <div className="home-page vd-page">
      {/* ===== HEADER CARD ===== */}
      <div className={`card vd-header-card ${isOnline ? "vd-header-card--online" : ""}`}>
        <div className="vd-header-top">
          <div className="vd-header-left">
            <div>
              <h1 className="vd-title">Volunteer dashboard</h1>
              <p className="vd-subtitle">
                {isOnline
                  ? `Responding as ${volunteerName} · receiving emergency alerts`
                  : "Go online to start receiving emergency alerts near you"}
              </p>
            </div>
          </div>
          <div
            className={`vd-status-pill ${
              isOnline ? "vd-status-pill--online" : "vd-status-pill--offline"
            }`}
          >
            <span className="vd-status-dot"></span>
            {isOnline ? "LIVE" : "OFFLINE"}
          </div>
        </div>

        {/* Setup section */}
        <div className="vd-setup-section">
          <div className="vd-name-row">
            <div className="vd-input-group">
              <label className="vd-label" htmlFor="volunteer-display-name">Display name</label>
              <div className="vd-input-wrapper">
                <input
                  id="volunteer-display-name"
                  className="vd-input"
                  value={volunteerName}
                  onChange={(e) => dispatch(setVolunteerName(e.target.value))}
                  placeholder="Enter your name to go online"
                  disabled={isOnline}
                />
              </div>
            </div>
            <div className="vd-toggle-wrapper">
              {isOnline ? (
                <button className="vd-power-btn vd-power-btn--off" onClick={goOffline}>
                  <span className="vd-power-icon">⏻</span>
                  <span>Go Offline</span>
                </button>
              ) : (
                <button className="vd-power-btn vd-power-btn--on" onClick={goOnline}>
                  <span className="vd-power-icon">⏻</span>
                  <span>Go Online</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Active mission distance */}
        {activeDistance !== null && (
          <div className="vd-active-mission">
            <span className="vd-mission-pulse"></span>
            <div className="vd-mission-info">
              <span className="vd-mission-label">ACTIVE MISSION</span>
              <span className="vd-mission-distance">
                📍 Victim is <strong>{activeDistance} km</strong> away — updating live
              </span>
            </div>
            <span className="vd-mission-badge">RESPONDING</span>
          </div>
        )}
      </div>

      {/* ===== STAT CARDS ===== */}
      <div className="vd-stats-row">
        <div className={`admin-stat-card ${liveAlerts.length > 0 ? "vd-stat-card--pulse" : ""}`}>
          <div className="admin-stat-icon admin-stat-icon--alerts">🚨</div>
          <div className="admin-stat-info">
            <div className="admin-stat-value">{liveAlerts.length}</div>
            <div className="admin-stat-label">Incoming Alerts</div>
          </div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-icon admin-stat-icon--volunteers">📋</div>
          <div className="admin-stat-info">
            <div className="admin-stat-value">{activityLog.length}</div>
            <div className="admin-stat-label">Events Logged</div>
          </div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-icon admin-stat-icon--users">📍</div>
          <div className="admin-stat-info">
            <div className="admin-stat-value">{activeDistance ? `${activeDistance}km` : "—"}</div>
            <div className="admin-stat-label">Distance to Victim</div>
          </div>
        </div>
      </div>

      {/* ===== LIVE AI MONITOR ===== */}
      {(liveAlerts.length > 0 || activeDistance !== null) && liveAI && (
        <div className="card admin-ai-card">
          <div className="admin-ai-header">
            <div className="admin-ai-title-row">
              <span className="admin-ai-beacon"></span>
              <h2>Live severity</h2>
            </div>
            <span className="status-badge status-badge--watch">Analyzing</span>
          </div>

          <div className="admin-ai-body">
            {liveAI.text && (
              <div className="admin-ai-transcript">
                <span className="admin-ai-mic">🎙️</span>
                <span className="admin-ai-text">"{liveAI.text}"</span>
              </div>
            )}

            {Number.isFinite(liveAI.intensity) ? (
              <div className="admin-ai-emotion-row">
                <div className="admin-ai-emotion-badge">
                  <span className="admin-ai-emoji">{getEmotionIcon(liveAI.emotion)}</span>
                  <div>
                    <div className="admin-ai-emotion-label">{liveAI.emotion?.toUpperCase()}</div>
                    <div className="admin-ai-intensity-text">
                      {(liveAI.intensity * 100).toFixed(0)}% intensity
                      {liveAI.keyword_triggered && (
                        <span className="admin-ai-keyword-flag">⚠️ keyword detected</span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="admin-ai-bar-track">
                  <div
                    className="admin-ai-bar-fill"
                    style={{
                      width: `${(liveAI.intensity * 100).toFixed(0)}%`,
                      background: SEVERITY_COLORS[liveAI.severity]?.color || "#fff",
                    }}
                  />
                </div>
              </div>
            ) : liveAI.keyword_triggered && (
              <span className="admin-ai-keyword-flag">⚠️ keyword detected</span>
            )}

            <div
              className="admin-ai-severity"
              style={{
                background: SEVERITY_COLORS[liveAI.severity]?.bg,
                color: SEVERITY_COLORS[liveAI.severity]?.color,
                borderColor: SEVERITY_COLORS[liveAI.severity]?.border,
                animation: liveAI.severity === "critical" ? "pulse-red 1s infinite" : "none",
              }}
            >
              {liveAI.severity === "critical" && "🔴 "}
              {liveAI.severity === "high" && "🟠 "}
              {liveAI.severity === "medium" && "🟡 "}
              {liveAI.severity === "low" && "🟢 "}
              {severityLabel(liveAI)}: {liveAI.severity?.toUpperCase()}
              {Number.isFinite(liveAI.severity_score) && (
                <span aria-label="Model severity score">{Math.round(liveAI.severity_score * 100)}/100</span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===== ALERTS + ACTIVITY LOG ===== */}
      <div className="dashboard-grid">
        {/* Live Alerts */}
        <div className="card admin-section-card">
          <div className="admin-section-header">
            <h2>Incoming alerts</h2>
            <span className="admin-section-count">{liveAlerts.length}</span>
          </div>
          <div className="admin-section-body scrollable-feed">
            {liveAlerts.length === 0 ? (
              <div className="admin-empty-state">
                <p>
                  {isOnline
                    ? "No active alerts nearby. Stay on standby."
                    : "Go online to receive alerts."}
                </p>
              </div>
            ) : (
              liveAlerts.map((al) => {
                const sev = getAlertSeverity(al);
                const sevLevel = getSeverityLabel(sev);
                const sevStyle = sevLevel ? SEVERITY_COLORS[sevLevel] : null;
                return (
                  <div key={al.id} className="vd-alert-card">
                    <div className="vd-alert-top">
                      <div className="vd-alert-left">
                        <span className="admin-alert-pulse"></span>
                        <div>
                          <div className="vd-alert-title">🚨 Emergency Alert</div>
                          <div className="vd-alert-meta">
                            <span>📍 {al.distance} km away</span>
                            {al.lat && (
                              <span>
                                {" "}
                                · {Number(al.lat).toFixed(3)}°N, {Number(al.lon).toFixed(3)}°E
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      {sevLevel && (
                        <div
                          className="vd-alert-severity"
                          style={{
                            background: sevStyle?.bg,
                            color: sevStyle?.color,
                            borderColor: sevStyle?.border,
                            animation:
                              sevLevel === "critical" ? "pulse-red 1.5s infinite" : "none",
                          }}
                        >
                          {sevLevel === "critical" && "🔴 "}
                          {sevLevel === "high" && "🟠 "}
                          {sevLevel === "medium" && "🟡 "}
                          {sevLevel === "low" && "🟢 "}
                          {sevLevel.toUpperCase()}
                        </div>
                      )}
                    </div>
                    {(Number.isFinite(sev?.intensity) || sev?.keyword_triggered) && (
                      <div className="vd-alert-ai-strip">
                        {Number.isFinite(sev.intensity) && (
                          <>
                            <span className="vd-ai-strip-emoji">{getEmotionIcon(sev.emotion)}</span>
                            <span className="vd-ai-strip-text">{sev.emotion?.toUpperCase()}</span>
                            <div className="vd-ai-strip-bar">
                              <div
                                className="vd-ai-strip-fill"
                                style={{
                                  width: `${(sev.intensity * 100).toFixed(0)}%`,
                                  background: sevStyle?.color || "#fff",
                                }}
                              />
                            </div>
                            <span className="vd-ai-strip-pct">
                              {(sev.intensity * 100).toFixed(0)}%
                            </span>
                          </>
                        )}
                        {sev.keyword_triggered && <span className="vd-ai-strip-kw">⚠️</span>}
                      </div>
                    )}
                    <button className="vd-accept-btn" onClick={() => acceptAlert(al)}>
                      ✅ Accept & Respond
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Activity Log */}
        <div className="card admin-section-card">
          <div className="admin-section-header">
            <h2>Activity log</h2>
            <span className="admin-section-count admin-section-count--green">
              {activityLog.length}
            </span>
          </div>
          <div className="admin-section-body scrollable-feed">
            {activityLog.length === 0 ? (
              <div className="admin-empty-state">
                <p>Activity will appear here</p>
              </div>
            ) : (
              activityLog.map((log, i) => (
                <div key={i} className="vd-log-item">
                  <span className="vd-log-dot"></span>
                  <span className="vd-log-message">{log.message}</span>
                  <span className="vd-log-time">{log.time}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* ===== MAP ===== */}
      <div className="card admin-map-card">
        <div className="admin-section-header">
          <h2>Navigation map</h2>
          <div className="admin-map-legend">
            <span className="admin-legend-item">
              <span className="admin-legend-dot admin-legend-dot--green"></span>You
            </span>
            <span className="admin-legend-item">
              <span className="admin-legend-dot admin-legend-dot--red"></span>Victim
            </span>
          </div>
        </div>
        <div id="liveMap" ref={mapRef} style={{ height: "380px", borderRadius: "14px" }}></div>
      </div>
    </div>
  );
}
