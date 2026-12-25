const { timingSafeEqual } = require("node:crypto");
const { classifyTranscript, severityHeadRevision } = require("./nlp-client");
const { SEVERITY_LEVELS, evaluateEmergencySafety, resolveTranscriptCandidate } = require("./emergency-safety");

const namespace = "/nlp-worker";
const sample = "I am safe now. My friend is on the way.";

function configureNlpRelay(io) {
  const secret = process.env.NLP_RELAY_SECRET;
  if (process.env.NLP_MODE !== "relay" || process.env.NLP_ENABLED === "false" ||
      !/^[a-f0-9]{64}$/.test(secret || "")) return null;

  const endpoint = io.of(namespace);
  const expected = Buffer.from(secret);
  let worker;
  let inFlight = 0;

  endpoint.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token) ||
        !timingSafeEqual(Buffer.from(token), expected)) return next(new Error("Authentication required"));
    next();
  });

  async function infer(text) {
    const selected = worker;
    if (!selected?.connected || inFlight >= 8) return null;
    inFlight += 1;
    try {
      const prediction = await selected.timeout(1500).emitWithAck("nlp-infer", text);
      return selected.connected && selected === worker ? prediction : null;
    } catch {
      return null;
    } finally {
      inFlight -= 1;
    }
  }

  endpoint.on("connection", (socket) => {
    const oldWorker = worker;
    worker = socket;
    oldWorker?.disconnect();
    socket.on("disconnect", () => {
      if (worker === socket) worker = undefined;
    });
    let nextProbe = 0;
    let nextValidation = 0;
    const stagingValidation = () => process.env.SAFECIRCLE_STAGING === "true" &&
      process.env.SEVERITY_SAFETY_FLOOR === "true" && severityHeadRevision();
    if (stagingValidation()) {
      const validation = require("../test/fixtures/severity-context-validation.json");
      socket.on("nlp-probe-case", async (index, reply) => {
        if (!stagingValidation() || !Number.isInteger(index) || typeof reply !== "function" || worker !== socket ||
            Date.now() < nextValidation || !validation[index]) return;
        nextValidation = Date.now() + 500;
        const { id, text } = validation[index];
        const safety = evaluateEmergencySafety(text);
        const prediction = await classifyTranscript(text, infer);
        const candidate = resolveTranscriptCandidate(prediction, false, safety);
        const useFloor = safety.floor && SEVERITY_LEVELS.indexOf(safety.floor) >= SEVERITY_LEVELS.indexOf(candidate.severity);
        const severity = safety.contextOnly ? "low" : useFloor ? safety.floor : candidate.severity;
        const source = safety.contextOnly ? "context" : useFloor ? "safety_floor" : candidate.source;
        reply({ id, severity, source, revision: prediction?.model_revision || null });
      });
    }
    socket.on("nlp-probe", async (reply) => {
      if (typeof reply !== "function" || worker !== socket || Date.now() < nextProbe) return;
      nextProbe = Date.now() + 5000;
      if (!severityHeadRevision()) return reply(await infer(sample));
      const prediction = await classifyTranscript(sample, infer);
      const acute = evaluateEmergencySafety(
        "The crane was idle earlier. Its arm fell onto a driver, who is trapped and no longer responding.",
      );
      const historical = evaluateEmergencySafety("He was trapped and not responding last night. He is safe now.");
      const obstruction = evaluateEmergencySafety(
        "Jo coworker pehle corner kar raha tha ab meri car ko parking se exit nahi karne de raha.",
      );
      reply({
        prediction,
        safetyFloorEnabled: process.env.SEVERITY_SAFETY_FLOOR === "true",
        acuteFloor: acute.floor,
        historicalOnly: historical.contextOnly,
        obstructionFloor: obstruction.floor,
      });
    });
  });

  return infer;
}

module.exports = { configureNlpRelay };
