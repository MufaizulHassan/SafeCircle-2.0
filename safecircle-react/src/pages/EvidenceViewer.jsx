import { useState, useEffect, useCallback } from "react";
import { useSelector } from "react-redux";
import { apiFetch } from "../api/fetch";
import { accountId, evidenceRequest } from "../evidence/request";
import DeviceEvidence from "../evidence/DeviceEvidence";


export default function EvidenceViewer() {
  const { token, user } = useSelector((state) => state.auth);
  return <EvidenceVault key={accountId(user)} token={token} user={user} />;
}

function EvidenceVault({ token, user }) {
  const [evidence, setEvidence] = useState([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [selected, setSelected] = useState(null);
  const [videoUrl, setVideoUrl] = useState(null);
  const [videoLoading, setVideoLoading] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const ownerId = accountId(user);
  const loadEvidence = useCallback(async (signal) => {
    const timeout = AbortSignal.timeout(10_000);
    try {
      const data = await evidenceRequest(ownerId)("/api/evidence", {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (signal?.aborted) return;
      if (!Array.isArray(data.evidence)) throw new Error("Invalid evidence list");
      setEvidence(data.evidence);
      setSelected((current) => data.evidence.some((item) => item._id === current?._id) ? current : data.evidence[0] || null);
      setListError(false);
    } catch {
      if (!signal?.aborted) setListError(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [ownerId]);

  useEffect(() => {
    if (!ownerId || !token) return;
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) return loadEvidence(controller.signal);
    });
    return () => controller.abort();
  }, [ownerId, token, loadEvidence]);

  const loadVideo = useCallback(async (item, signal) => {
    setVideoUrl(null);
    setVideoError(false);
    if (!item) return;
    setVideoLoading(true);
    try {
      const { path } = await evidenceRequest(ownerId)(`/api/evidence/${item._id}/playback`, { method: "POST", signal });
      if (!signal.aborted) setVideoUrl(`${import.meta.env.VITE_API_URL || ""}${path}`);
    } catch {
      if (!signal.aborted) setVideoError(true);
    } finally {
      if (!signal.aborted) setVideoLoading(false);
    }
  }, [ownerId]);

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadVideo(selected, controller.signal);
    return () => controller.abort();
  }, [selected, loadVideo, retryCount]);

  const handleDelete = async (id) => {
    if (!confirm("Delete this recording permanently?")) return;
    try {
      const response = await apiFetch(`/api/evidence/${id}`, {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error("Could not delete this recording. Please try again.");
      const remaining = evidence.filter((e) => e._id !== id);
      setEvidence((prev) => prev.filter((e) => e._id !== id));
      setSelected((current) => current?._id === id ? remaining[0] || null : current);
    } catch (error) {
      alert(error.message);
    }
  };

  const handleDownload = async (id) => {
    setDownloading(true);
    try {
      const { path } = await evidenceRequest(ownerId)(`/api/evidence/${id}/playback`, { method: "POST" });
      const link = document.createElement("a");
      link.href = `${import.meta.env.VITE_API_URL || ""}${path}&download=1`;
      link.click();
    } catch (error) {
      alert(error.message);
    } finally {
      setDownloading(false);
    }
  };

  const handleSelect = (item) => {
    if (item._id === selected?._id) return;
    setSelected(item);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handlePrevNext = (dir) => {
    if (!selected || evidence.length < 2) return;
    const idx = evidence.findIndex((e) => e._id === selected._id);
    const next = dir === "next"
      ? evidence[(idx + 1) % evidence.length]
      : evidence[(idx - 1 + evidence.length) % evidence.length];
    setSelected(next);
  };

  const formatDate = (dateStr) => {
    const d = new Date(dateStr);
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  const formatTime = (dateStr) => {
    const d = new Date(dateStr);
    return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
  };

  const formatCoords = (lat, lon) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return `${Number(lat).toFixed(4)}°N, ${Number(lon).toFixed(4)}°E`;
  };

  const getRelativeTime = (dateStr) => {
    const now = new Date();
    const then = new Date(dateStr);
    const diffMs = now - then;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);
    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return formatDate(dateStr);
  };

  const currentIndex = selected ? evidence.findIndex((e) => e._id === selected._id) : -1;

  return (
    <div className="home-page ev-page">

      {/* ===== HEADER ===== */}
      <div className="card ev-header">
        <div className="ev-header-left">
          <div>
            <h1 className="ev-title">Evidence Vault</h1>
            <p className="ev-subtitle">
              {user?.role === "admin"
                ? `${evidence.length} recording${evidence.length !== 1 ? "s" : ""} from all users`
                : `${evidence.length} synced recording${evidence.length !== 1 ? "s" : ""}`}
            </p>
          </div>
        </div>
      </div>

      {ownerId && <DeviceEvidence key={ownerId} ownerId={ownerId} onSynced={loadEvidence} />}

      {loading ? (
        <div className="ev-loading" role="status">Loading server recordings…</div>
      ) : listError ? (
        <div className="card ev-empty">
          <p>Server recordings could not be loaded.</p>
          <button className="ev-retry-btn" onClick={() => loadEvidence()}>Retry</button>
        </div>
      ) : evidence.length === 0 ? (
        <div className="card ev-empty">
          <div className="ev-empty-icon">📁</div>
          <h2>No Evidence Recorded</h2>
          <p>Recordings from SOS alerts will appear here after the upload completes.</p>
        </div>
      ) : (
        <div className="ev-layout">

          {/* ===== MAIN PLAYER ===== */}
          <div className="ev-player-col">
            <div className="ev-player-wrapper">
              <div className="ev-player-container" id="evidence-player">
                {videoLoading ? (
                  <div className="ev-player-overlay">
                    <div className="ev-loading-spinner"></div>
                    <p>Loading recording...</p>
                  </div>
                ) : videoError ? (
                  <div className="ev-player-overlay">
                    <div className="ev-error-icon">⚠️</div>
                    <p>Failed to load recording</p>
                    <button className="ev-retry-btn" onClick={() => setRetryCount((count) => count + 1)}>Retry</button>
                  </div>
                ) : videoUrl ? (
                  <video
                    onError={() => setVideoError(true)}
                    src={videoUrl}
                    controls
                    autoPlay
                    className="ev-video"
                    playsInline
                  />
                ) : null}
              </div>

              {/* Player info bar */}
              {selected && (
                <div className="ev-player-info">
                  <div className="ev-player-details">
                    <h2 className="ev-player-title">
                      {selected.complete === false ? "Recovered recording" : "Evidence Recording"}
                      <span className="ev-player-id">#{selected._id?.slice(-6).toUpperCase()}</span>
                      {evidence.length > 1 && (
                        <span className="ev-player-pos">{currentIndex + 1} of {evidence.length}</span>
                      )}
                    </h2>
                    <div className="ev-player-meta-row">
                      <span className="ev-meta-tag">
                        <span className="ev-meta-icon">👤</span>
                        {selected.user ? selected.user.name : "Anonymous"}
                      </span>
                      <span className="ev-meta-tag">
                        <span className="ev-meta-icon">📅</span>
                        {formatDate(selected.recordedAt)}
                      </span>
                      <span className="ev-meta-tag">
                        <span className="ev-meta-icon">🕐</span>
                        {formatTime(selected.recordedAt)}
                      </span>
                      {formatCoords(selected.lat, selected.lon) && (
                        <span className="ev-meta-tag">
                          <span className="ev-meta-icon">📍</span>
                          {formatCoords(selected.lat, selected.lon)}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="ev-player-actions">
                    {evidence.length > 1 && (
                      <div className="ev-nav-btns">
                        <button className="ev-nav-btn" onClick={() => handlePrevNext("prev")} title="Previous">◀</button>
                        <button className="ev-nav-btn" onClick={() => handlePrevNext("next")} title="Next">▶</button>
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={downloading}
                      onClick={() => handleDownload(selected._id)}
                      className="ev-action-btn ev-action-btn--download"
                    >
                      ⬇ Download
                    </button>
                    <button
                      className="ev-action-btn ev-action-btn--delete"
                      onClick={() => handleDelete(selected._id)}
                    >
                      🗑 Delete
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ===== SIDEBAR PLAYLIST ===== */}
          <div className="ev-sidebar">
            <div className="ev-sidebar-header">
              <h2>All recordings</h2>
              <span className="ev-sidebar-count">{evidence.length}</span>
            </div>
            <div className="ev-sidebar-list">
              {evidence.map((item, index) => {
                const isActive = selected?._id === item._id;
                return (
                  <button
                    type="button"
                    key={item._id}
                    className={`ev-sidebar-item ${isActive ? "ev-sidebar-item--active" : ""}`}
                    aria-current={isActive || undefined}
                    aria-controls="evidence-player"
                    onClick={() => handleSelect(item)}
                  >
                    <span className="ev-sidebar-index" aria-hidden="true">
                      {isActive ? (
                        <span className="ev-playing-icon">▶</span>
                      ) : (
                        <span>{index + 1}</span>
                      )}
                    </span>
                    <span className="ev-sidebar-thumb" aria-hidden="true">
                      <span className="ev-thumb-play">▶</span>
                    </span>
                    <span className="ev-sidebar-info">
                      <span className="ev-sidebar-name">
                        Recording #{item._id?.slice(-6).toUpperCase()}
                      </span>
                      <span className="ev-sidebar-detail">
                        <span>{item.user ? item.user.name : "Anonymous"}</span>
                        <span className="ev-sidebar-dot">·</span>
                        <span>{getRelativeTime(item.recordedAt)}</span>
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
