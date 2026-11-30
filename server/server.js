// server.js

const express = require("express");
const path = require("path");
const helmet = require("helmet");
const cors = require("cors");
require("dotenv").config();

const mongoose = require("mongoose");
const Emergency = require("./models/Emergency");
const User = require("./models/User");
const Evidence = require("./models/Evidence");
const { initVerification } = require("./services/contact-verification");
const { initEvidenceUploads } = require("./routes/evidence-uploads");
const { initPresence } = require("./services/presence");
const configureSocketAdapter = require("./services/socket-adapter");
const { startEvidenceCleanup } = require("./services/evidence-storage");

const app = express();
// Render terminates requests at its trusted edge. Local clients connect directly.
if (process.env.RENDER === "true") app.set("trust proxy", 1);
const http = require("http").createServer(app);
let ready = false;
let stopEvidenceCleanup;
const staging = process.env.SAFECIRCLE_STAGING === "true";
const io = require("socket.io")(http, {
  cors: { origin: "*" },
});
app.set("io", io);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      scriptSrc: ["'self'", "https://challenges.cloudflare.com"],
      frameSrc: ["https://challenges.cloudflare.com"],
    },
  },
}));
app.use(cors({ origin: process.env.CLIENT_URL || "*" }));
app.get("/healthz", (_req, res) => res.sendStatus(200));
app.get("/readyz", async (_req, res) => {
  if (!ready || mongoose.connection.readyState !== 1) return res.sendStatus(503);
  try {
    await mongoose.connection.db.command({ ping: 1 }, { timeoutMS: 1500 });
    if (staging) res.set({
      "X-SafeCircle-Environment": "staging",
      "X-SafeCircle-Socket-Adapter": process.env.SOCKET_ADAPTER,
      "X-SafeCircle-Revision": process.env.RENDER_GIT_COMMIT || "local",
    });
    return res.sendStatus(200);
  } catch {
    return res.sendStatus(503);
  }
});

// ===== DB CONNECTION =====
const connectDB = require("./db");

// ===== MIDDLEWARE =====
app.use("/api/auth", express.json({ limit: "16kb" }));
app.use(express.json({ limit: "20mb" }));

// express-mongo-sanitize is INCOMPATIBLE with Express 5 — it crashes on
// req.query which is a read-only getter in Express 5. We use a lightweight
// manual sanitizer instead that only touches req.body and req.params.
function sanitizeMongo(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  for (const key of Object.keys(obj)) {
    if (key.startsWith("$") || key.includes(".")) {
      delete obj[key];
    } else if (typeof obj[key] === "object") {
      sanitizeMongo(obj[key]);
    }
  }
  return obj;
}
app.use((req, _res, next) => {
  if (req.body) sanitizeMongo(req.body);
  if (req.params) sanitizeMongo(req.params);
  next();
});

// ===== ROUTES =====
const authRoutes = require("./routes/auth");
app.use("/api/auth", require("./routes/auth-recovery"), authRoutes);
app.use("/api/auth", (error, _req, res, _next) => {
  const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
  res.status(status).set("Cache-Control", "no-store").json({ success: false, message: status === 413
    ? "The request is too large." : "The request could not be processed." });
});

const routeRoutes = require("./routes/route");
const systemRoutes = require("./routes/system");
const evidenceRoutes = require("./routes/evidence");

app.use("/api/route", routeRoutes);
app.use("/api/system", systemRoutes);
app.use("/api/evidence", evidenceRoutes);
app.get("/shared/evidence-recovery.js", (_req, res) => {
  res.sendFile(path.join(__dirname, "../safecircle-react/src/evidence/recovery.js"));
});
app.get("/shared/auth/:file", (req, res) => {
  const files = ["rules.mjs", "verification.mjs"];
  if (!files.includes(req.params.file)) return res.sendStatus(404);
  res.sendFile(path.join(__dirname, "../safecircle-react/src/auth", req.params.file), {
    headers: { "Content-Type": "text/javascript; charset=utf-8" },
  });
});

// ===== STATIC FILES =====
app.use(express.static(path.join(__dirname, "../client")));
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "../client/index.html"));
});

const registerRealtime = require("./realtime");
const realtime = registerRealtime(io);
app.set("resolveEmergency", realtime.resolveEmergency);

// Accept traffic only after MongoDB and the incident uniqueness index are ready.
const PORT = process.env.PORT || 3000;
async function start() {
  if (staging && (process.env.SOCKET_ADAPTER !== "mongo" || !process.env.JWT_SECRET)) {
    throw new Error("Staging requires SOCKET_ADAPTER=mongo and a staging JWT_SECRET.");
  }
  await connectDB();
  await Promise.all([Emergency.init(), User.init(), Evidence.init(), initEvidenceUploads(), initPresence(), initVerification()]);
  await configureSocketAdapter(io, mongoose.connection.db, process.env.SOCKET_ADAPTER);
  await realtime.restoreSearches();
  stopEvidenceCleanup = startEvidenceCleanup(process.env.EVIDENCE_RETENTION_DAYS);
  ready = true;
  http.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
}

start().catch(async (error) => {
  console.error("Server startup failed:", error.message);
  realtime.stop();
  await mongoose.disconnect();
  process.exitCode = 1;
});

function shutdown() {
  ready = false;
  stopEvidenceCleanup?.();
  realtime.stop();
  io.close(async () => {
    try {
      await mongoose.disconnect();
    } catch (error) {
      console.error("Error during shutdown:", error.message);
      process.exitCode = 1;
    }
  });
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
