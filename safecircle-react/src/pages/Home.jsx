import { useState, useEffect, useRef } from "react";
import { useSelector } from "react-redux";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

// Fix Leaflet default marker icon broken by bundler
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "/icons/marker-icon-red.png",
  iconUrl: "/icons/marker-icon-red.png",
  shadowUrl: "/icons/marker-shadow.png",
});

const userIcon = L.icon({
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
import { apiFetch } from "../api/fetch";

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default function Home() {
  const token = useSelector((state) => state.auth.token);

  const [statusMessage, setStatusMessage] = useState("No active emergency.");
  const [alertActive, setAlertActive] = useState(false);
  const [alertPending, setAlertPending] = useState(false);
  const [captureState, setCaptureState] = useState("idle");
  const [systemEvents, setSystemEvents] = useState([]);
  const [respondingVolunteer, setRespondingVolunteer] = useState(null);
  const [distanceRemaining, setDistanceRemaining] = useState(null);
  const [severity, setSeverity] = useState(null);
  const userLocation = useRef({ lat: null, lon: null });
  const mapRef = useRef(null);
  const mapInstance = useRef(null);
  const userMarker = useRef(null);
  const volunteerMarker = useRef(null);
  const routeLine = useRef(null);

  const captureRef = useRef(null);
  const recognitionRef = useRef(null);
  const emergencyIdRef = useRef(null);
  const trackedResponder = useRef(null);
  const notifiedCount = useRef(0);
  const routeRequest = useRef(0);
  const closedIncidents = useRef(new Set());
  const screenGeneration = useRef(0);

  const addSystemEvent = (message) => {
    const time = new Date().toLocaleTimeString();
    setSystemEvents((prev) => [{ message, time }, ...prev]);
  };

  // Phase 2: Upload via FormData (multipart) — replaces Base64 JSON.
  // This avoids ~33% size overhead and works with the new GridFS endpoint.
  const saveAndUploadRecording = async (blob, location) => {
    if (!blob.size) return;

    const localCopy = new Promise((resolve) => {
      const request = indexedDB.open("SafeCircleEvidenceDB", 2);
      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("recordings")) {
          db.createObjectStore("recordings", { keyPath: "id", autoIncrement: true });
        }
        if (!db.objectStoreNames.contains("videos")) {
          db.createObjectStore("videos", { autoIncrement: true });
        }
      };
      request.onsuccess = (e) => {
        const db = e.target.result;
        const tx = db.transaction("recordings", "readwrite");
        tx.objectStore("recordings").add({
          blob,
          date: new Date().toISOString(),
          ...location,
        });
        tx.oncomplete = () => { db.close(); resolve(true); };
        tx.onabort = () => { db.close(); resolve(false); };
      };
      request.onerror = () => resolve(false);
      request.onblocked = () => resolve(false);
    }).catch(() => false);

    // Upload to server via multipart FormData
    try {
      const formData = new FormData();
      const extension = blob.type.startsWith("video/mp4") ? "mp4" : "webm";
      formData.append("video", blob, `evidence_${Date.now()}.${extension}`);
      if (Number.isFinite(location.lat)) formData.append("lat", location.lat);
      if (Number.isFinite(location.lon)) formData.append("lon", location.lon);

      const response = await apiFetch("/api/evidence", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        // No Content-Type header — browser sets multipart/form-data boundary automatically
        body: formData,
      });
      if (!response.ok) throw new Error(`Upload failed (${response.status})`);
      addSystemEvent("☁️ Evidence synced to server");
    } catch (err) {
      console.warn("Evidence sync failed:", err);
      addSystemEvent(await localCopy ? "⚠️ Evidence saved on this device only" : "⚠️ Evidence could not be saved");
    }
  };

  const startRecording = async () => {
    if (captureRef.current) return;
    const capture = { recorder: null };
    captureRef.current = capture;
    setCaptureState("requesting");
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      if (captureRef.current !== capture) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const chunks = [];
      const recorder = MediaRecorder.isTypeSupported("video/webm")
        ? new MediaRecorder(stream, { mimeType: "video/webm" })
        : new MediaRecorder(stream);
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (captureRef.current === capture) {
          captureRef.current = null;
          setCaptureState("idle");
        }
        saveAndUploadRecording(new Blob(chunks, { type: recorder.mimeType || "video/webm" }), userLocation.current);
      };

      capture.recorder = recorder;
      recorder.start();
      setCaptureState("recording");
      addSystemEvent("🎥 Recording started");
    } catch (err) {
      stream?.getTracks().forEach((track) => track.stop());
      if (captureRef.current !== capture) return;
      captureRef.current = null;
      setCaptureState("idle");
      console.warn("Could not start recording:", err);
      addSystemEvent("⚠️ Camera/mic permission denied — recording skipped");
    }
  };

  const stopRecording = (updateState = true) => {
    const recorder = captureRef.current?.recorder;
    captureRef.current = null;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    if (updateState) setCaptureState("idle");
  };

  const startTranscription = () => {
    if (recognitionRef.current) return;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      addSystemEvent("⚠️ Live transcript not supported on this browser (try Chrome)");
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = navigator.language || "hi-IN";

    recognition.onresult = (event) => {
      const lastResult = event.results[event.results.length - 1];
      const text = lastResult[0].transcript.trim();
      if (text && emergencyIdRef.current && socket.connected && recognitionRef.current === recognition) {
        addSystemEvent(`🎙️ Heard: "${text}"`);
        socket.emit("sos-transcript-chunk", {
          text,
          emergencyId: emergencyIdRef.current,
        });
      }
    };

    recognition.onerror = (event) => {
      console.warn("Speech recognition error:", event.error);
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        addSystemEvent("⚠️ Microphone permission denied — live transcript unavailable");
        if (recognitionRef.current === recognition) recognitionRef.current = null;
      }
    };

    recognition.onend = () => {
      if (recognitionRef.current === recognition) {
        try {
          recognition.start();
        } catch {
          // already starting — safe to ignore
        }
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      addSystemEvent("🎙️ Live speech listening started");
    } catch (err) {
      recognitionRef.current = null;
      console.warn("Could not start speech recognition:", err);
    }
  };

  const stopTranscription = () => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    recognition?.stop();
  };

  const drawRoute = async (vLat, vLon) => {
    const currentMap = mapInstance.current;
    const incidentId = emergencyIdRef.current;
    if (!currentMap || !incidentId || !Number.isFinite(userLocation.current.lat)) return;
    const version = ++routeRequest.current;
    try {
      const res = await apiFetch("/api/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat1: vLat, lon1: vLon, lat2: userLocation.current.lat, lon2: userLocation.current.lon }),
      });
      const routeData = await res.json();
      if (routeData.route && version === routeRequest.current
        && currentMap === mapInstance.current && incidentId === emergencyIdRef.current) {
        routeLine.current?.remove();
        routeLine.current = L.polyline(routeData.route, { color: "#ef4444", weight: 4 }).addTo(currentMap);
        currentMap.fitBounds(routeLine.current.getBounds());
      }
    } catch (err) {
      console.warn("Route fetch failed:", err);
    }
  };

  useEffect(() => {
    if (mapInstance.current) return;
    mapInstance.current = L.map(mapRef.current).setView([28.6139, 77.209], 11);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(mapInstance.current);
    return () => {
      mapInstance.current?.remove();
      mapInstance.current = null;
      userMarker.current = null;
      volunteerMarker.current = null;
      routeLine.current = null;
    };
  }, []);

  useEffect(() => {
    if (!navigator.geolocation) return;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        userLocation.current = { lat: latitude, lon: longitude };
        if (mapInstance.current) {
          if (!userMarker.current) {
            userMarker.current = L.marker([latitude, longitude], { icon: userIcon }).addTo(mapInstance.current).bindPopup("You are here");
            mapInstance.current.setView([latitude, longitude], 14);
          } else {
            userMarker.current.setLatLng([latitude, longitude]);
          }
        }
      },
      () => setStatusMessage("⚠️ Location unavailable. Enable location access to send an SOS."),
      { enableHighAccuracy: true }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, []);

  const showResponder = (data) => {
    if (!mapInstance.current || !Number.isFinite(data.lat) || !Number.isFinite(data.lon)) return;
    if (!volunteerMarker.current) {
      volunteerMarker.current = L.marker([data.lat, data.lon], { icon: volunteerIcon }).addTo(mapInstance.current);
    } else {
      volunteerMarker.current.setLatLng([data.lat, data.lon]);
    }
    const popup = document.createElement("span");
    popup.textContent = data.volunteerName || "Responding volunteer";
    volunteerMarker.current.bindPopup(popup);
    drawRoute(data.lat, data.lon);
    if (Number.isFinite(userLocation.current.lat)) {
      setDistanceRemaining(haversineKm(data.lat, data.lon, userLocation.current.lat, userLocation.current.lon).toFixed(2));
    }
  };

  const showResponders = (responders) => {
    const responder = responders.find((item) => item.volunteerUserId === trackedResponder.current)
      || responders[0];
    if (responder) {
      trackedResponder.current = responder.volunteerUserId;
      setRespondingVolunteer(responder.volunteerName);
      showResponder(responder);
      setStatusMessage(`${responder.volunteerName} is on the way!`);
    } else {
      trackedResponder.current = null;
      routeRequest.current += 1;
      volunteerMarker.current?.remove();
      routeLine.current?.remove();
      volunteerMarker.current = null;
      routeLine.current = null;
      setRespondingVolunteer(null);
      setDistanceRemaining(null);
      setStatusMessage(`Emergency alert sent. ${notifiedCount.current} volunteer(s) notified.`);
    }
  };

  const showIncident = (incident) => {
    if (closedIncidents.current.has(incident.emergencyId)) return false;
    if (emergencyIdRef.current !== incident.emergencyId) {
      notifiedCount.current = 0;
      trackedResponder.current = null;
    }
    emergencyIdRef.current = incident.emergencyId;
    notifiedCount.current = Math.max(notifiedCount.current, incident.notified);
    setAlertActive(true);
    showResponders(incident.responders || []);
    return true;
  };

  const finishIncident = (emergencyId) => {
    closedIncidents.current.add(emergencyId);
    if (emergencyIdRef.current !== emergencyId) return;
    emergencyIdRef.current = null;
    trackedResponder.current = null;
    setAlertActive(false);
    setRespondingVolunteer(null);
    setDistanceRemaining(null);
    setSeverity(null);
    setStatusMessage("Emergency ended. System ready.");
    addSystemEvent("✅ Emergency ended");
    volunteerMarker.current?.remove();
    routeLine.current?.remove();
    volunteerMarker.current = null;
    routeLine.current = null;
    stopTranscription();
    stopRecording();
  };

  useEffect(() => {
    let mounted = true;
    let syncVersion = 0;
    const syncIncident = async () => {
      const previousId = emergencyIdRef.current;
      const version = ++syncVersion;
      try {
        const result = await requestSocket("sync-emergency");
        if (!mounted || !result.success || version !== syncVersion || emergencyIdRef.current !== previousId) return;
        if (result.incident) showIncident(result.incident);
        else if (previousId) finishIncident(previousId);
      } catch {
        // The next successful connection will refresh the incident.
      }
    };
    const confirmAlert = (data) => {
      if (emergencyIdRef.current === data.emergencyId) {
        notifiedCount.current = Math.max(notifiedCount.current, data.notified);
        if (!trackedResponder.current) showResponders([]);
      }
    };
    const updateResponders = ({ emergencyId, responders }) => {
      if (emergencyId === emergencyIdRef.current) showResponders(responders);
    };
    const updateVolunteer = (data) => {
      if (data.emergencyId !== emergencyIdRef.current || data.volunteerUserId !== trackedResponder.current
        || !volunteerMarker.current) return;
      volunteerMarker.current.setLatLng([data.lat, data.lon]);
      drawRoute(data.lat, data.lon);
      if (Number.isFinite(userLocation.current.lat)) {
        setDistanceRemaining(haversineKm(data.lat, data.lon, userLocation.current.lat, userLocation.current.lon).toFixed(2));
      }
    };
    const onStopped = ({ emergencyId }) => finishIncident(emergencyId);
    const onSeverity = (data) => {
      if (data.emergencyId !== emergencyIdRef.current) return;
      setSeverity(data.severity);
      addSystemEvent(`🧠 AI: "${data.text}" → ${data.emotion.toUpperCase()} (${data.severity.toUpperCase()})`);
    };

    socket.on("connect", syncIncident);
    socket.on("owner-incident-started", showIncident);
    socket.on("alert-confirmed", confirmAlert);
    socket.on("incident-responders", updateResponders);
    socket.on("volunteer-location-update", updateVolunteer);
    socket.on("emergency-stopped", onStopped);
    socket.on("sos-severity-update", onSeverity);
    if (socket.connected) syncIncident();
    else connectSocket();

    const locationTimer = setInterval(() => {
      if (socket.connected && emergencyIdRef.current && Number.isFinite(userLocation.current.lat)) {
        socket.volatile.emit("victim-location-update", { emergencyId: emergencyIdRef.current, ...userLocation.current });
      }
    }, 8000);

    return () => {
      mounted = false;
      screenGeneration.current += 1;
      clearInterval(locationTimer);
      socket.off("connect", syncIncident);
      socket.off("owner-incident-started", showIncident);
      socket.off("alert-confirmed", confirmAlert);
      socket.off("incident-responders", updateResponders);
      socket.off("volunteer-location-update", updateVolunteer);
      socket.off("emergency-stopped", onStopped);
      socket.off("sos-severity-update", onSeverity);
      stopTranscription();
      stopRecording(false);
    };
    // The listeners use refs and capture the session token for recording uploads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const handleAlert = async () => {
    if (!token) {
      setStatusMessage("⚠️ Please log in first so your SOS alert can reach volunteers.");
      return;
    }
    if (!Number.isFinite(userLocation.current.lat)) {
      setStatusMessage("⚠️ Waiting for location. Enable location access and try again.");
      return;
    }
    setAlertPending(true);
    setStatusMessage("Sending alert...");
    const generation = screenGeneration.current;
    try {
      const result = await requestSocket("sos-alert", userLocation.current);
      if (generation !== screenGeneration.current) return;
      if (!result.success) {
        setStatusMessage(result.message);
        return;
      }
      if (!showIncident(result.incident)) {
        setStatusMessage("This emergency has already ended.");
        return;
      }
      addSystemEvent("🚨 Server confirmed your emergency alert");
      startRecording();
      startTranscription();
    } catch {
      if (generation === screenGeneration.current && !emergencyIdRef.current) {
        setStatusMessage("⚠️ SOS could not be confirmed. Check your connection and retry.");
      }
    } finally {
      if (generation === screenGeneration.current) setAlertPending(false);
    }
  };

  const handleForceStop = async () => {
    const emergencyId = emergencyIdRef.current;
    if (!token || !emergencyId) return;
    const password = prompt("Enter your account password to stop the alert:");
    if (!password) return;
    try {
      const response = await apiFetch(`/api/system/emergency/${emergencyId}/end`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ password }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        alert(result.message || "Could not end the emergency. Please try again.");
        return;
      }
      finishIncident(emergencyId);
    } catch {
      alert("Could not confirm that the emergency ended. Please try again.");
    }
  };

  return (
    <div className="home-page safety-page">
      <header className="safety-page-heading">
        <div>
          <h1>Safety center</h1>
          <p>Send an SOS and follow your response in one place.</p>
        </div>
        <span className={`safety-state${alertActive ? " safety-state--active" : alertPending ? " safety-state--pending" : ""}`}>
          <span aria-hidden="true" />
          {alertActive ? "Active emergency" : alertPending ? "Sending alert" : "On standby"}
        </span>
      </header>

      <div className="safety-console">
        <section className={`card safety-alert-panel${alertActive ? " safety-alert-panel--active" : ""}`} aria-labelledby="sos-title">
          <div className="safety-panel-heading">
            <h2 id="sos-title">Emergency alert</h2>
            <p>Share your location with nearby volunteers.</p>
          </div>

          <div className={`safety-action${alertActive ? " safety-action--active" : ""}`}>
            <button
              id="alertButton"
              className="safety-sos-button"
              type="button"
              onClick={handleAlert}
              disabled={alertActive || alertPending}
            >
              <span className="safety-sos-label">SOS</span>
              <span>{alertActive ? "Alert sent" : alertPending ? "Sending…" : "Send alert"}</span>
            </button>
          </div>

          <div
            className={`safety-message${alertActive ? " safety-message--active" : ""}`}
            role="status"
          >
            <span className="safety-message-dot" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>

          {severity && (
            <div className={`severity-badge severity-${severity}`}>
              <span>AI severity</span>
              <strong>{severity}</strong>
            </div>
          )}

          {alertActive && (
            <div className="safety-alert-controls">
              <div className="safety-alert-actions">
                <button className="force-stop-btn" onClick={handleForceStop} type="button">
                  End alert
                </button>
                {captureState === "idle" && (
                  <button type="button" className="safety-secondary-btn" onClick={() => {
                    startRecording();
                    startTranscription();
                  }}>
                    Start recording
                  </button>
                )}
              </div>
              <p className="force-stop-hint">Your account password is required to end the alert.</p>
            </div>
          )}

          {!alertActive && (
            <p className="safety-permission-note">Camera and microphone access are requested after the SOS is sent.</p>
          )}
        </section>

        <section className="card safety-location-panel" aria-labelledby="location-title">
          <div className="safety-panel-heading">
            <h2 id="location-title">Live location</h2>
            <p>Your position and the responding volunteer’s route.</p>
          </div>
          <div className="safety-map-frame">
            <div id="liveMap" className="safety-map" ref={mapRef} role="region" aria-label="Live location map" />
            <p className="safety-map-fallback">Waiting for map tiles…</p>
          </div>
          <div className="safety-map-legend">
            <span><i className="legend-marker legend-marker--user" aria-hidden="true" /> Your location</span>
            <span><i className="legend-marker legend-marker--vol" aria-hidden="true" /> Volunteer</span>
          </div>
        </section>
      </div>

      <section className="safety-overview" aria-label="Response overview">
        <article className="status-card">
          <h2 className="status-card-header"><span className="safety-card-dot safety-card-dot--green" aria-hidden="true" /> Volunteer response</h2>
          <div className="status-card-body">
            {respondingVolunteer ? (
              <div className="volunteer-active-info">
                <div className="volunteer-avatar-pill" aria-hidden="true">
                  {respondingVolunteer?.[0]?.toUpperCase() || "V"}
                </div>
                <div>
                  <div className="volunteer-active-name">{respondingVolunteer}</div>
                  <div className="volunteer-active-status">
                    {distanceRemaining !== null ? `En route · ${distanceRemaining} km away` : "En route"}
                  </div>
                </div>
              </div>
            ) : (
              <p className="status-note">Volunteer details will appear here when someone accepts your alert.</p>
            )}
          </div>
        </article>

        <article className="status-card">
          <h2 className="status-card-header">
            <span className="safety-card-dot" aria-hidden="true" /> System events
            {systemEvents.length > 0 && <span className="event-count-chip">{systemEvents.length}</span>}
          </h2>
          <div className="status-card-body scrollable-feed">
            {systemEvents.length === 0 ? (
              <p className="status-note">Alert, recording, and upload updates will appear here.</p>
            ) : (
              systemEvents.map((evt, i) => (
                <div key={i} className="status-item">
                  <span className="status-message">{evt.message}</span>
                  <span className="status-time">{evt.time}</span>
                </div>
              ))
            )}
          </div>
        </article>

        <article className="status-card">
          <h2 className="status-card-header"><span className="safety-card-dot safety-card-dot--amber" aria-hidden="true" /> Emergency services</h2>
          <div className="status-card-body">
            <p className="status-note">If you’re in immediate danger, call your local emergency number directly.</p>
          </div>
        </article>
      </section>
    </div>
  );
}
