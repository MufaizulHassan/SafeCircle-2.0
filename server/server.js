// server.js

const express = require("express");
const path = require("path");
const helmet = require("helmet");
const cors = require("cors");
require("dotenv").config();

const mongoose = require("mongoose");
const Emergency = require("./models/Emergency");
const User = require("./models/User");
const Otp = require("./models/Otp");

const app = express();
const http = require("http").createServer(app);
const io = require("socket.io")(http, {
  cors: { origin: "*" },
});
app.set("io", io);

app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_URL || "*" }));

// ===== DB CONNECTION =====
const connectDB = require("./db");

// ===== MIDDLEWARE =====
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
app.use("/api/auth", authRoutes);

const routeRoutes = require("./routes/route");
const systemRoutes = require("./routes/system");
const evidenceRoutes = require("./routes/evidence");

app.use("/api/route", routeRoutes);
app.use("/api/system", systemRoutes);
app.use("/api/evidence", evidenceRoutes);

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
  await connectDB();
  await Promise.all([Emergency.init(), User.init(), Otp.init()]);
  await realtime.restoreSearches();
  http.listen(PORT, () => console.log(`Server running at http://localhost:${PORT}`));
}

start().catch(async (error) => {
  console.error("Server startup failed:", error.message);
  realtime.stop();
  await mongoose.disconnect();
  process.exitCode = 1;
});

function shutdown() {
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
