const { io } = require("socket.io-client");

const targets = new Set([
  "https://safecircle-staging-api-a.onrender.com",
  "https://safecircle-staging-api-b.onrender.com",
  "https://safecircle-backend-p5tj.onrender.com",
]);
const target = process.argv[2];
const relayKey = process.env.NLP_RELAY_SECRET;
const modelKey = process.env.NLP_SECRET;
const stagingHead = process.env.NLP_STAGING_HEAD_SHA256;
const productionHead = process.env.NLP_SEVERITY_HEAD_SHA256;
const headRevision = stagingHead || productionHead;
const stagingTarget = target === "https://safecircle-staging-api-a.onrender.com" ||
  target === "https://safecircle-staging-api-b.onrender.com";
const productionTarget = target === "https://safecircle-backend-p5tj.onrender.com";
if ((stagingHead && (!stagingTarget || productionHead)) ||
    (productionHead && !productionTarget) ||
    (headRevision && !/^[a-f0-9]{64}$/.test(headRevision))) {
  console.error("Match the MiniLM revision to its approved staging or production target.");
  process.exit(1);
}
const port = productionHead ? 8127 : stagingHead ? 8126 : 8000;
const localInference = `http://127.0.0.1:${port}/classify`;
if (!targets.has(target) || !/^[a-f0-9]{64}$/.test(relayKey || "") ||
    !/^[a-f0-9]{64}$/.test(modelKey || "") || relayKey === modelKey) {
  console.error("Set the fixed Render service and separate private relay and model keys.");
  process.exit(1);
}

const client = io(target + "/nlp-worker", {
  transports: ["websocket"], auth: { token: relayKey },
  timeout: 8000, reconnectionDelay: 1000, reconnectionDelayMax: 10_000,
});

client.on("nlp-infer", async (text, reply) => {
  if (typeof reply !== "function") return;
  if (typeof text !== "string" || !text.length || text.length > 2000) return reply(null);
  try {
    const response = await fetch(localInference, {
      method: "POST",
      body: JSON.stringify({ text }),
      headers: { "Content-Type": "application/json", "x-nlp-secret": modelKey },
      redirect: "error", signal: AbortSignal.timeout(1350),
    });
    return reply(response.ok ? await response.json() : null);
  } catch {
    return reply(null);
  }
});

let lastError;
client.on("connect_error", (error) => {
  const category = /Authentication required/.test(error.message) ? "authentication" :
    /Invalid namespace/.test(error.message) ? "disabled" : "connection";
  if (lastError !== category) console.log("Relay unavailable:", category);
  lastError = category;
});
client.on("connect", () => {
  lastError = undefined;
  console.log("Authenticated Render inference relay connected.");
  client.timeout(5000).emitWithAck("nlp-probe").then((response) => {
    if (headRevision) {
      const { prediction } = response || {};
      if (prediction?.model === "minilm-context-v2" && prediction.model_revision === headRevision &&
          typeof prediction.severity_score === "number" && response.safetyFloorEnabled &&
          response.acuteFloor === "critical" && response.historicalOnly === true &&
          response.obstructionFloor === "high") {
        console.log(JSON.stringify({
          ...(stagingHead ? { stagingProbe: "passed" } : { inferenceProbe: "passed" }),
          target, model: prediction.model, head: headRevision,
          severity: prediction.severity, acuteFloor: response.acuteFloor,
          historicalOnly: response.historicalOnly, obstructionFloor: response.obstructionFloor,
        }));
      } else {
        console.error("Severity inference or safety probe did not match the expected configuration.");
      }
      return;
    }
    const prediction = response;
    if (prediction?.emotion !== "joy" || prediction?.severity !== "low" ||
        typeof prediction.severity_score !== "number") return;
    console.log(JSON.stringify({
      inferenceProbe: "passed", emotion: prediction.emotion,
      intensity: prediction.intensity, severity: prediction.severity,
      severity_score: prediction.severity_score,
    }));
  }).catch(() => {});
});
client.on("disconnect", () => console.log("Render inference relay disconnected."));
process.once("SIGINT", () => client.disconnect());
process.once("SIGTERM", () => client.disconnect());
