import { apiFetch } from "./fetch";

const MIN_INTERVAL = 8000;
const STATIONARY_INTERVAL = 30_000;

export async function refreshRoute(previous, incidentId, coordinates) {
  const now = Date.now();
  const key = coordinates.map((value) => value.toFixed(4)).join(",");
  const last = previous.current;
  if (last?.incidentId === incidentId && now - last.at < (last.key === key ? STATIONARY_INTERVAL : MIN_INTERVAL)) {
    return null;
  }
  const request = { key, incidentId, at: now };
  previous.current = request;
  const [lat1, lon1, lat2, lon2] = coordinates;
  const res = await apiFetch("/api/route", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lat1, lon1, lat2, lon2 }),
  });
  const data = await res.json();
  return previous.current === request ? data.route : null;
}
