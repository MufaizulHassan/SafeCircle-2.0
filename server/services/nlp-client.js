function configuredEndpoint() {
  if (process.env.NLP_ENABLED === "false") return null;
  const local = process.env.RENDER !== "true";
  const address = process.env.NLP_SERVICE_URL || (local ? "http://127.0.0.1:8000/classify" : "");
  try {
    const url = new URL(address);
    if (url.username || url.password || url.search || url.hash) return null;
    const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
    if (loopback && local && url.protocol === "http:") return url;
    if (loopback && local && url.protocol === "https:" && url.pathname === "/classify" &&
        (process.env.NLP_SECRET || "").length >= 32) return url;
    if (url.protocol !== "https:" || url.port || url.pathname !== "/classify" ||
        (process.env.NLP_SECRET || "").length < 32) return null;
    const approvedHost = process.env.NLP_ALLOWED_HOST;
    if (approvedHost && url.hostname !== approvedHost.toLowerCase()) return null;
    if (process.env.RENDER === "true" && process.env.SAFECIRCLE_STAGING !== "true" &&
        (!approvedHost || url.hostname.endsWith(".trycloudflare.com"))) return null;
    return url;
  } catch {
    return null;
  }
}

async function classifyTranscript(text) {
  const url = configuredEndpoint();
  if (!url) return null;
  try {
    const headers = { "Content-Type": "application/json" };
    if (process.env.NLP_SECRET) headers["x-nlp-secret"] = process.env.NLP_SECRET;
    const response = await fetch(url, {
      method: "POST", headers, body: JSON.stringify({ text }),
      redirect: "error", signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return null;
    const result = await response.json();
    if (!["low", "medium", "high", "critical"].includes(result?.severity) ||
        !["sadness", "anger", "love", "surprise", "fear", "joy"].includes(result.emotion) ||
        ![result.intensity, result.severity_score].every((number) => Number.isFinite(number) && number >= 0 && number <= 1)) {
      return null;
    }
    return result;
  } catch {
    return null;
  }
}

module.exports = { classifyTranscript };
