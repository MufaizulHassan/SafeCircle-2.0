import { useCallback, useEffect, useState } from "react";
import { evidenceRequest } from "./request";
import {
  deleteDeviceRecording, getDeviceRecording, listDeviceRecordings, recoverRecording, syncDeviceRecordings,
} from "./recovery";

const labels = {
  recording: "Recording or interrupted",
  pending: "Upload pending",
  failed: "Upload needs retry",
  blocked: "Upload unavailable",
  synced: "Synced to server",
};

export default function DeviceEvidence({ ownerId, onSynced }) {
  const [records, setRecords] = useState([]);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    setRecords(await listDeviceRecordings(ownerId));
  }, [ownerId]);

  const retry = useCallback(async () => {
    let synced = false;
    await syncDeviceRecordings(ownerId, evidenceRequest(ownerId), (_id, state) => {
      if (state === "synced") synced = true;
    });
    await refresh();
    if (synced) onSynced();
  }, [ownerId, refresh, onSynced]);

  useEffect(() => {
    const sync = () => retry().catch(() => {});
    sync();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [retry]);

  const run = async (action) => {
    setBusy(true);
    setFeedback("");
    try {
      await action();
      await refresh();
    } catch (error) {
      setFeedback(error.message);
    } finally {
      setBusy(false);
    }
  };

  const download = async (record) => {
    const blob = await getDeviceRecording(record.id, ownerId);
    if (!blob) throw new Error("No saved video is available.");
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `evidence-${record.id}.${blob.type === "video/mp4" ? "mp4" : "webm"}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };

  if (!records.length && !feedback) return null;
  return (
    <section className="card device-evidence" aria-label="Evidence on this device">
      <h2>On this device</h2>
      <p role="status">{feedback}</p>
      {records.some(({ state }) => state === "failed" || state === "pending") && (
        <button className="ev-retry-btn" disabled={busy} onClick={() => run(retry)}>Retry uploads</button>
      )}
      {records.map((record) => (
        <div className="device-evidence-record" key={record.id}>
          <div className="ev-player-details">
            <strong>{new Date(record.updatedAt).toLocaleString()}</strong>
            <p>{labels[record.state]}{record.complete === false ? " · Recovered excerpt" : ""}</p>
            {record.error && <small>{record.error}</small>}
          </div>
          <div className="ev-player-actions">
            {record.state === "recording" ? (
              <button className="ev-retry-btn" disabled={busy} onClick={() => run(async () => {
                if (!await recoverRecording(record.id, ownerId)) {
                  throw new Error("The recording is active or has no recoverable video.");
                }
                await retry();
              })}>Recover</button>
            ) : (
              <>
                <button className="ev-action-btn" disabled={busy} onClick={() => run(() => download(record))}>Download device copy</button>
                <button className="ev-action-btn ev-action-btn--delete" disabled={busy} onClick={() => {
                  if (confirm("Remove this device copy?")) run(async () => {
                    if (!await deleteDeviceRecording(record.id, ownerId)) throw new Error("This recording is in use.");
                  });
                }}>Remove device copy</button>
              </>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
