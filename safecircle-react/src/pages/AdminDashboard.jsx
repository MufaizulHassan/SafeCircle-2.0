import { severityLabel } from "../severity";
import { useState, useEffect, useRef } from "react";
import { useSelector, useDispatch } from "react-redux";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

// Fix Leaflet default marker icon broken by bundler
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "/icons/marker-icon-red.png",
  iconUrl: "/icons/marker-icon-red.png",
  shadowUrl: "/icons/marker-shadow.png",
});

const alertIcon = L.icon({
  iconUrl: "/icons/marker-icon-red.png",
  shadowUrl: "/icons/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

import { socket, connectSocket, requestSocket } from "../socket";
import { apiFetch } from "../api/fetch";
import {
  addAlert,
  addOnlineVolunteer,
  removeOnlineVolunteer,
  setLiveAI,
  setAlertSeverity,
  clearIncident,
  setAdminSnapshot,

} from "../redux/slices/adminLiveSlice";

function volunteerPopup(name) {
  const node = document.createElement("span");
  node.textContent = name;
  return node;
}

export default function AdminDashboard() {
  const { token, user } = useSelector((state) => state.auth);
  const dispatch = useDispatch();

  const { alerts, onlineVolunteers, liveAI, alertSeverities } = useSelector(
    (state) => state.adminLive
  );

  const [connectionState, setConnectionState] = useState("syncing");
  const [users, setUsers] = useState([]);
  const [usersLoading, setUsersLoading] = useState(true);
  const [privilegedAction, setPrivilegedAction] = useState(null);
  const [adminPassword, setAdminPassword] = useState("");
  const [attested, setAttested] = useState(false);
  const [privilegedError, setPrivilegedError] = useState("");
  const [privilegedBusy, setPrivilegedBusy] = useState(false);

  const mapRef = useRef(null);
  const mapInstance = useRef(null);
  const alertMarkers = useRef({});
  const volunteerMarkers = useRef({});

  useEffect(() => {
    const map = L.map(mapRef.current).setView([28.6139, 77.209], 11);
    mapInstance.current = map;
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);

    return () => {
      map.remove();
      mapInstance.current = null;
      alertMarkers.current = {};
      volunteerMarkers.current = {};
    };
  }, []);

  useEffect(() => {
    const map = mapInstance.current;
    if (!map) return;
    const activeIds = new Set(alerts.map((alert) => alert.emergencyId));
    for (const [id, marker] of Object.entries(alertMarkers.current)) {
      if (activeIds.has(id)) continue;
      marker.remove();
      delete alertMarkers.current[id];
    }
    for (const alert of alerts) {
      const existing = alertMarkers.current[alert.emergencyId];
      const marker = existing || L.marker([alert.lat, alert.lon], { icon: alertIcon }).addTo(map);
      marker.setLatLng([alert.lat, alert.lon]);
      marker.bindPopup(`🚨 Alert — ${alert.notified} notified`);
      alertMarkers.current[alert.emergencyId] = marker;
      if (!existing) map.setView([alert.lat, alert.lon], 13);
    }
  }, [alerts]);

  useEffect(() => {
    const map = mapInstance.current;
    if (!map) return;
    const onlineIds = new Set(onlineVolunteers.map((volunteer) => volunteer.socketId));
    for (const [id, marker] of Object.entries(volunteerMarkers.current)) {
      if (onlineIds.has(id)) continue;
      marker.remove();
      delete volunteerMarkers.current[id];
    }
    for (const volunteer of onlineVolunteers) {
      const { lat, lon, socketId } = volunteer;
      const marker = volunteerMarkers.current[socketId] || L.circleMarker([lat, lon], { radius: 8 }).addTo(map);
      marker.setLatLng([lat, lon]);
      marker.setStyle({ color: volunteer.isBusy ? "#f59e0b" : "#22c55e" });
      marker.bindPopup(volunteerPopup(volunteer.name));
      volunteerMarkers.current[socketId] = marker;
    }
  }, [onlineVolunteers]);

  useEffect(() => {
    let pending = null;
    const closed = new Set();
    const whileSyncing = (apply) => (data) => {
      if (pending) pending.push(() => apply(data));
      else apply(data);
    };
    const refresh = async (quiet) => {
      const events = [];
      pending = events;
      if (quiet !== true) setConnectionState("syncing");
      try {
        const result = await requestSocket("sync-admin");
        if (pending !== events) return;
        if (!result.success) throw new Error(result.message);
        dispatch(setAdminSnapshot({
          incidents: result.incidents
            .filter((item) => !closed.has(item.emergencyId))
            .map((item) => ({ ...item, id: item.emergencyId })),
          volunteers: result.volunteers,
        }));
        setConnectionState("live");
      } catch {
        if (pending === events) setConnectionState("stale");
      } finally {
        if (pending === events) {
          pending = null;
          events.forEach((apply) => apply());
        }
      }
    };

    const onAlert = (data) => {
      if (closed.has(data.emergencyId)) return;
      dispatch(addAlert({ ...data, id: data.emergencyId }));
    };
    const events = {
      "admin-new-alert": whileSyncing(onAlert),
      "admin-incident-updated": whileSyncing(onAlert),
      "sos-severity-update": whileSyncing((data) => {
        if (closed.has(data.emergencyId)) return;
        dispatch(setLiveAI(data));
        dispatch(setAlertSeverity(data));
      }),
      "admin-emergency-ended": whileSyncing(({ emergencyId }) => {
        closed.add(emergencyId);
        dispatch(clearIncident(emergencyId));
      }),
      "admin-volunteer-online": whileSyncing((data) => dispatch(addOnlineVolunteer(data))),
      "admin-volunteer-offline": whileSyncing(({ socketId }) => dispatch(removeOnlineVolunteer(socketId))),
    };
    const disconnected = () => {
      pending = null;
      setConnectionState("stale");
    };
    for (const [event, listen] of Object.entries(events)) socket.on(event, listen);
    socket.on("connect", refresh);
    socket.on("disconnect", disconnected);
    socket.on("connect_error", disconnected);
    if (socket.connected) refresh();
    else connectSocket();
    const reconcile = setInterval(() => {
      if (socket.connected && !pending) refresh(true);
    }, 30_000);

    return () => {
      pending = null;
      clearInterval(reconcile);
      for (const [event, listen] of Object.entries(events)) socket.off(event, listen);
      socket.off("connect", refresh);
      socket.off("disconnect", disconnected);
      socket.off("connect_error", disconnected);
    };
  }, [dispatch]);

  useEffect(() => {
    const loadUsers = async () => {
      try {
        const res = await apiFetch("/api/auth/users", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (data.success) setUsers(data.users);
      } catch (err) {
        console.warn("Failed to load users:", err);
      } finally {
        setUsersLoading(false);
      }
    };
    if (token) loadUsers();
  }, [token]);

  const beginPrivilegedAction = (userId, role) => {
    setPrivilegedAction({ userId, role });
    setAdminPassword("");
    setAttested(false);
    setPrivilegedError("");
  };

  const confirmPrivilegedAction = async (event) => {
    event.preventDefault();
    const { userId, role } = privilegedAction;
    const endpoint = role ? "role" : "identity-review";
    setPrivilegedBusy(true);
    setPrivilegedError("");
    try {
      const response = await apiFetch(`/api/auth/users/${userId}/${endpoint}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...(role ? { role } : { confirmInPerson: attested }), currentPassword: adminPassword }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || "The change could not be saved.");
      setUsers((prev) => prev.map((u) => (u._id === userId ? result.user : u)));
      setPrivilegedAction(null);
    } catch (err) {
      setPrivilegedError(err.message);
    } finally {
      setAdminPassword("");
      setPrivilegedBusy(false);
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

  const totalUsers = users.length;
  const volunteerCount = users.filter((u) => u.role === "volunteer").length;
  const adminCount = users.filter((u) => u.role === "admin").length;
  const pendingApps = users.filter((u) => u.volunteerStatus === "pending").length;

  return (
    <div className="home-page admin-dashboard">
      {/* ===== HEADER CARD ===== */}
      <div className="card admin-header-card">
        <div className="admin-header-top">
          <div className="admin-title-group">
            <div>
              <h1 className="admin-title">Admin dashboard</h1>
              <p className="admin-subtitle">
                Monitor live incidents, view responders, and manage account access.
              </p>
            </div>
          </div>
          <div className={`admin-header-status${connectionState !== "live" ? " admin-header-status--waiting" : ""}`} role="status">
            <span
              className={`admin-live-dot ${
                connectionState === "live" && alerts.length > 0 ? "admin-live-dot--active" : ""
              }`}
            ></span>
            <span>{connectionState === "live"
              ? (alerts.length > 0 ? "Active incidents" : "Live · no active incidents")
              : connectionState === "syncing" ? "Connecting…" : "Live status unavailable"}</span>
          </div>
        </div>
      </div>

      {/* ===== KPI METRICS ROW ===== */}
      <div className="admin-stats-row">
        <div className={`admin-stat-card ${alerts.length > 0 ? "admin-stat-card--active" : ""}`}>
          <span className="admin-stat-icon admin-stat-icon--alerts" aria-hidden="true" />
          <div className="admin-stat-info">
            <div className="admin-stat-value">{alerts.length}</div>
            <div className="admin-stat-label">Active Alerts</div>
          </div>
        </div>
        <div className="admin-stat-card">
          <span className="admin-stat-icon admin-stat-icon--volunteers" aria-hidden="true" />
          <div className="admin-stat-info">
            <div className="admin-stat-value">{onlineVolunteers.length}</div>
            <div className="admin-stat-label">Volunteers Online</div>
          </div>
        </div>
        <div className="admin-stat-card">
          <span className="admin-stat-icon admin-stat-icon--users" aria-hidden="true" />
          <div className="admin-stat-info">
            <div className="admin-stat-value">{totalUsers}</div>
            <div className="admin-stat-label">Total Registered Users</div>
          </div>
        </div>
        <div className="admin-stat-card">
          <span className="admin-stat-icon admin-stat-icon--pending" aria-hidden="true" />
          <div className="admin-stat-info">
            <div className="admin-stat-value">{pendingApps}</div>
            <div className="admin-stat-label">Pending Applications</div>
          </div>
        </div>
      </div>

      {/* ===== ACTIVE ALERTS + ONLINE VOLUNTEERS ===== */}
      <div className="dashboard-grid">
        {/* Active Alerts List */}
        <div className="card admin-section-card">
          <div className="admin-section-header">
            <div className="admin-header-title-flex">
              <h2>Active Alerts</h2>
            </div>
            <span className="admin-section-count">{alerts.length}</span>
          </div>
          <div className="admin-section-body scrollable-feed">
            {alerts.length === 0 ? (
              <div className="admin-empty-state">
                <p>No active alerts.</p>
              </div>
            ) : (
              alerts.map((alert) => {
                const sev = getAlertSeverity(alert);
                const sevLevel = sev?.severity;
                const sevStyle = sevLevel ? SEVERITY_COLORS[sevLevel] : null;
                return (
                  <div key={alert.id} className="vd-alert-card">
                    <div className="vd-alert-top">
                      <div className="vd-alert-left">
                        <span className="admin-alert-pulse"></span>
                        <div>
                          <div className="vd-alert-title">Emergency incident</div>
                          <div className="vd-alert-meta">
                            {alert.notified} device receipt(s) · Lat {alert.lat?.toFixed(4)}, Lon {alert.lon?.toFixed(4)}
                          </div>
                        </div>
                      </div>
                      <div className="alert-meta-right">
                        {sevLevel && (
                          <div
                            className="vd-alert-severity"
                            style={{
                              background: sevStyle?.bg,
                              color: sevStyle?.color,
                              borderColor: sevStyle?.border,
                              animation: sevLevel === "critical" ? "pulse-red 1.5s infinite" : "none",
                            }}
                          >
                            {sevLevel === "critical" && "🔴 "}
                            {sevLevel === "high" && "🟠 "}
                            {sevLevel === "medium" && "🟡 "}
                            {sevLevel === "low" && "🟢 "}
                            {sevLevel.toUpperCase()}
                          </div>
                        )}
                        <span className="status-time">
                          {new Date(alert.time).toLocaleTimeString()}
                        </span>
                      </div>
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
                            <span className="vd-ai-strip-pct">{(sev.intensity * 100).toFixed(0)}%</span>
                          </>
                        )}
                        {sev.keyword_triggered && (
                          <span className="vd-ai-strip-kw" title="Threat keyword detected">⚠️ KEYWORD</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Online Volunteers List */}
        <div className="card admin-section-card">
          <div className="admin-section-header">
            <div className="admin-header-title-flex">
              <h2>Online Responders</h2>
            </div>
            <span className="admin-section-count admin-section-count--green">
              {onlineVolunteers.length}
            </span>
          </div>
          <div className="admin-section-body scrollable-feed">
            {onlineVolunteers.length === 0 ? (
              <div className="admin-empty-state">
                <p>No volunteers are online.</p>
              </div>
            ) : (
              onlineVolunteers.map((v) => (
                <div key={v.socketId} className="admin-volunteer-item">
                  <div className="admin-vol-avatar">{v.name?.[0]?.toUpperCase() || "V"}</div>
                  <div className="admin-vol-info">
                    <div className="admin-vol-name">{v.name}</div>
                    <div className={`admin-vol-status${v.isBusy ? " admin-vol-status--busy" : ""}`}>
                      <span className="admin-online-dot" aria-hidden="true" /> {v.isBusy ? "Responding" : "Available"}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* ===== LIVE AI SENTIMENT MONITOR ===== */}
      {alerts.length > 0 && (
        <div className="card admin-ai-card">
          <div className="admin-ai-header">
            <div className="admin-ai-title-row">
              <span className="admin-ai-beacon"></span>
              <h2>Live severity</h2>
            </div>
            <span className="status-badge status-badge--watch">{liveAI ? "Analyzing" : "Waiting for transcript"}</span>
          </div>

          {liveAI ? (
            <div className="admin-ai-body">
              {/* Transcript */}
              {liveAI.text && (
                <div className="admin-ai-transcript">
                  <span className="admin-ai-mic">🎙️</span>
                  <span className="admin-ai-text">"{liveAI.text}"</span>
                </div>
              )}

              {/* Emotion + Intensity */}
              {Number.isFinite(liveAI.intensity) ? (
                <div className="admin-ai-emotion-row">
                  <div className="admin-ai-emotion-badge">
                    <span className="admin-ai-emoji">{getEmotionIcon(liveAI.emotion)}</span>
                    <div>
                      <div className="admin-ai-emotion-label">{liveAI.emotion?.toUpperCase()}</div>
                      <div className="admin-ai-intensity-text">
                        {(liveAI.intensity * 100).toFixed(0)}% distress intensity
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

              {/* Severity */}
              <div
                className={`admin-ai-severity admin-ai-severity--${liveAI.severity}`}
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
          ) : (
            <div className="admin-ai-waiting">
              <div className="admin-ai-waiting-pulse"></div>
              <p>Severity updates appear as the system receives transcripts.</p>
            </div>
          )}
        </div>
      )}

      {/* ===== LIVE MAP CARD ===== */}
      <div className="card admin-map-card">
        <div className="admin-section-header">
          <div className="admin-header-title-flex">
            <span className="admin-icon">🗺️</span>
            <h2>Live Incident & Deployment Map</h2>
          </div>
          <div className="admin-map-legend">
            <span className="admin-legend-item">
              <span className="admin-legend-dot admin-legend-dot--red"></span>Active Incidents
            </span>
            <span className="admin-legend-item">
              <span className="admin-legend-dot admin-legend-dot--green"></span>Active Volunteers
            </span>
          </div>
        </div>
        <div id="liveMap" ref={mapRef} style={{ height: "400px", borderRadius: "14px" }}></div>
      </div>

      {/* ===== USER MANAGEMENT ===== */}
      <div className="card admin-users-card">
        <div className="admin-section-header">
          <div className="admin-header-title-flex">
            <span className="admin-icon">👥</span>
            <h2>User Management & Access Controls</h2>
          </div>
          <div className="admin-users-meta">
            <span className="admin-meta-chip">{totalUsers} Total</span>
            <span className="admin-meta-chip admin-meta-chip--blue">{volunteerCount} Volunteers</span>
            <span className="admin-meta-chip admin-meta-chip--red">{adminCount} Admins</span>
          </div>
        </div>

        <div className="admin-users-body">
          {usersLoading ? (
            <div className="admin-empty-state">
              <span className="admin-empty-icon">⏳</span>
              <p>Loading user database...</p>
            </div>
          ) : users.length === 0 ? (
            <div className="admin-empty-state">
              <span className="admin-empty-icon">📭</span>
              <p>No registered users found</p>
            </div>
          ) : (
            <div className="admin-users-list">
              {users.map((u) => (
                <div key={u._id} className="admin-user-row">
                  <div className="admin-user-main">
                    <div className="admin-user-avatar">{u.name?.[0]?.toUpperCase() || "U"}</div>
                    <div className="admin-user-info">
                      <div className="admin-user-name">{u.name}</div>
                      <div className="admin-user-email">{u.email}</div>
                    </div>
                    <div className="admin-role-select-wrapper">
                      <label htmlFor={`role-${u._id}`} className="sr-only">Role</label>
                      <select
                        id={`role-${u._id}`}
                        value={u.role}
                        onChange={(e) => beginPrivilegedAction(u._id, e.target.value)}
                        disabled={privilegedBusy || u._id === user?.id}
                        className={`role-select role-select--${u.role}`}
                      >
                        <option value="user">User</option>
                        <option value="volunteer" disabled={u.role !== "volunteer" && !u.identityReview?.reviewedAt}>Volunteer</option>
                        <option value="admin" disabled={u.role !== "admin" && !u.identityReview?.reviewedAt}>Admin</option>
                      </select>
                    </div>
                  </div>

                  {u.volunteerStatus === "pending" && u.volunteerApplication && (
                    <div className="admin-application-box">
                      <div className="admin-app-badge">📋 PENDING VOLUNTEER APPLICATION</div>
                      <div className="admin-app-grid">
                        <div className="admin-app-field">
                          <span>📍 City</span>
                          <strong>{u.volunteerApplication.city}</strong>
                        </div>
                        <div className="admin-app-field">
                          <span>🎂 Age</span>
                          <strong>{u.volunteerApplication.age || "—"}</strong>
                        </div>
                        <div className="admin-app-field">
                          <span>🕐 Availability</span>
                          <strong>{u.volunteerApplication.availability}</strong>
                        </div>
                        <div className="admin-app-field">
                          <span>🚗 Transport</span>
                          <strong>{u.volunteerApplication.transport}</strong>
                        </div>
                        <div className="admin-app-field">
                          <span>🗣️ Languages</span>
                          <strong>{u.volunteerApplication.languages || "—"}</strong>
                        </div>
                        <div className="admin-app-field">
                          <span>📞 Emergency Contact</span>
                          <strong>
                            {u.volunteerApplication.emergencyContactName} — {u.volunteerApplication.emergencyContactPhone}
                          </strong>
                        </div>
                      </div>
                      <div className="admin-app-note">
                        <strong>Applicant name</strong> {u.volunteerApplication.fullName}
                        <p>{u.emailVerifiedAt && u.phoneVerifiedAt ? "Email and mobile verified" : "Contact verification pending"}</p>
                        {u.identityReview?.reviewedAt ? <p className="auth-check-status">In-person identity review recorded</p> : (
                          <button type="button" className="auth-secondary-btn" disabled={privilegedBusy || !u.emailVerifiedAt || !u.phoneVerifiedAt}
                            onClick={() => beginPrivilegedAction(u._id)}>
                            Record in-person identity review
                          </button>
                        )}
                      </div>
                      {u.volunteerApplication.note && (
                        <div className="admin-app-note">
                          <span>📝 Applicant Note:</span> {u.volunteerApplication.note}
                        </div>
                      )}
                    </div>
                  )}
                  {privilegedAction?.userId === u._id && (
                    <form className="auth-verification" onSubmit={confirmPrivilegedAction}>
                      <h3>{privilegedAction.role ? `Confirm role change to ${privilegedAction.role}` : "Confirm identity review"}</h3>
                      {!privilegedAction.role && <label className="auth-terms-label">
                        <input type="checkbox" checked={attested} required onChange={(event) => setAttested(event.target.checked)} />
                        I met the applicant and matched their name and appearance to an original photo ID without recording the ID details.
                      </label>}
                      <label htmlFor={`admin-password-${u._id}`}>Administrator password</label>
                      <input id={`admin-password-${u._id}`} className="auth-input" type="password" autoComplete="current-password"
                        required value={adminPassword} onChange={(event) => setAdminPassword(event.target.value)} />
                      {privilegedError && <p className="auth-field-error" role="alert">{privilegedError}</p>}
                      <button type="submit" className="auth-secondary-btn" disabled={privilegedBusy}>Confirm</button>
                      <button type="button" className="auth-link-btn" disabled={privilegedBusy} onClick={() => {
                        setPrivilegedAction(null); setAdminPassword("");
                      }}>Cancel</button>
                    </form>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
