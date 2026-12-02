const { timingSafeEqual } = require("node:crypto");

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
    socket.on("nlp-probe", async (reply) => {
      if (typeof reply !== "function" || worker !== socket || Date.now() < nextProbe) return;
      nextProbe = Date.now() + 5000;
      reply(await infer(sample));
    });
  });

  return infer;
}

module.exports = { configureNlpRelay };
