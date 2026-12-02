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

async function classifyHttp(text) {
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
    return await response.json();
  } catch {
    return null;
  }
}

async function classifyTranscript(text, relay) {
  if (process.env.NLP_ENABLED === "false") return null;
  const result = process.env.NLP_MODE === "relay" ? await relay?.(text) : await classifyHttp(text);
  if (!["low", "medium", "high", "critical"].includes(result?.severity) ||
      !["sadness", "anger", "love", "surprise", "fear", "joy"].includes(result.emotion) ||
      ![result.intensity, result.severity_score].every((number) => Number.isFinite(number) && number >= 0 && number <= 1)) {
    return null;
  }
  const { emotion, severity, intensity, severity_score } = result;
  const confidence = Object.entries(result.confidence_profile || {}).filter(([label, score]) =>
    ["sadness", "anger", "love", "surprise", "fear", "joy"].includes(label) &&
    Number.isFinite(score) && score >= 0 && score <= 1);
  return {
    emotion, severity, intensity, severity_score,
    ...(confidence.length ? { confidence_profile: Object.fromEntries(confidence) } : {}),
  };
}

module.exports = { classifyTranscript };
