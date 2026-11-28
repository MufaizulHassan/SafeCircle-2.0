const { randomBytes, randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { setTimeout: delay } = require("node:timers/promises");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { io } = require("socket.io-client");
const { stagingDatabaseUri } = require("../db");
const { removeEvidenceFile } = require("../services/evidence-storage");
const User = require("../models/User");
const Emergency = require("../models/Emergency");
const Evidence = require("../models/Evidence");

const deadline = 15_000;
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const renderHosts = new Set(["safecircle-staging-api-a.onrender.com", "safecircle-staging-api-b.onrender.com"]);

function target(value) {
  const url = new URL(value);
  assert.ok(url.href === `${url.origin}/`, "Supply only a staging base URL.");
  const local = localHosts.has(url.hostname);
  assert.ok(local || (url.protocol === "https:" && renderHosts.has(url.hostname)), "Target must be a SafeCircle staging host.");
  return { origin: url.origin, local };
}

async function request(service, path, options = {}) {
  return fetch(`${service.origin}${path}`, {
    ...options, redirect: "error", signal: AbortSignal.timeout(deadline),
  });
}

async function verifyReady(services) {
  const revisions = await Promise.all(services.map(async (service) => {
    for (let attempts = 0; attempts < 24; attempts++) {
      const ready = await request(service, "/readyz").catch(() => null);
      if (ready?.ok) {
        assert.equal(ready.headers.get("X-SafeCircle-Environment"), "staging", "Target is not marked as staging.");
        assert.equal(ready.headers.get("X-SafeCircle-Socket-Adapter"), "mongo", "Mongo adapter is not active.");
        return ready.headers.get("X-SafeCircle-Revision");
      }
      await delay(3000);
    }
    throw new Error("Staging readiness check timed out.");
  }));
  assert.ok(revisions[0] && revisions[0] === revisions[1], "Backends must be running the same revision.");
  console.log(`Verified two staging backends with Mongo adapter at revision ${revisions[0]}.`);
}

function event(socket, name, matches = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, listener);
      reject(new Error(`Timed out waiting for ${name}.`));
    }, deadline);
    function listener(data) {
      if (!matches(data)) return;
      clearTimeout(timer);
      socket.off(name, listener);
      resolve(data);
    }
    socket.on(name, listener);
  });
}

async function message(socket, name, data) {
  const reply = await socket.timeout(deadline).emitWithAck(name, data);
  assert.ok(reply?.success, `${name} did not succeed.`);
  return reply;
}

async function uploadEvidence(service, token, incidentId) {
  const id = randomUUID();
  const path = `/api/evidence/uploads/${id}`;
  const headers = { Authorization: `Bearer ${token}` };
  const sample = Buffer.alloc(64 * 1024, 65);
  const manifest = await request(service, path, {
    method: "PUT",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ incidentId, size: sample.length, mimeType: "video/webm", complete: true }),
  });
  assert.equal(manifest.status, 200, "Evidence manifest failed.");
  const part = await request(service, `${path}/parts/0`, {
    method: "PUT", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: sample,
  });
  assert.equal(part.status, 200, "Evidence part failed.");
  const saved = await request(service, `${path}/complete`, { method: "POST", headers });
  assert.equal(saved.status, 200, "Evidence finalization failed.");
  const { evidenceId } = await saved.json();
  const range = await request(service, `/api/evidence/${evidenceId}/file`, {
    headers: { ...headers, Range: "bytes=0-15" },
  });
  assert.equal(range.status, 206, "Evidence range failed.");
  assert.equal((await range.arrayBuffer()).byteLength, 16, "Evidence bytes did not match.");
}

async function cleanup(accounts) {
  const ids = accounts.map(({ _id }) => _id);
  const db = mongoose.connection.db;
  const recordings = await Evidence.find({ user: { $in: ids } }).select("fileId");
  for (const { fileId } of recordings) await removeEvidenceFile(fileId);
  await Promise.all([
    Evidence.deleteMany({ user: { $in: ids } }),
    Emergency.deleteMany({ userId: { $in: ids } }),
    db.collection("evidence_uploads").deleteMany({ owner: { $in: ids } }),
    db.collection("evidence_upload_parts").deleteMany({ owner: { $in: ids } }),
    db.collection("evidence_audit").deleteMany({ actorId: { $in: ids } }),
    db.collection("volunteer_presence").deleteMany({ userId: { $in: ids.map(String) } }),
  ]);
  await User.deleteMany({ _id: { $in: ids } });
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p50: Math.round(sorted[Math.ceil(sorted.length * 0.5) - 1]),
    p95: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    max: Math.round(sorted.at(-1)),
  };
}

async function run() {
  const services = process.argv.slice(2, 4).map(target);
  assert.ok(services.length === 2 && services[0].origin !== services[1].origin, "Supply two distinct staging URLs.");
  assert.equal(services[0].local, services[1].local, "Use either two local or two Render backends.");
  const pairs = Number(process.argv[4] || 5);
  assert.ok(Number.isSafeInteger(pairs) && pairs > 0 && pairs <= (services[0].local ? 100 : 10), "Use 1–100 local pairs or 1–10 Render pairs.");
  const secret = process.env.STAGING_JWT_SECRET;
  assert.ok(secret, "Set STAGING_JWT_SECRET in the current terminal first.");
  const mongo = stagingDatabaseUri();
  if (services[0].local) {
    assert.ok(localHosts.has(new URL(mongo).hostname), "Local tests require a local MongoDB replica set.");
  }
  await verifyReady(services);
  await mongoose.connect(mongo, { serverSelectionTimeoutMS: 8000 });
  const clients = [];
  const accounts = [];
  const tag = `load-${randomUUID()}`;
  try {
    const hash = await bcrypt.hash(randomBytes(24).toString("hex"), 4);
    for (let i = 0; i < pairs * 2; i++) {
      accounts.push({
        _id: new mongoose.Types.ObjectId(), name: `Load Fixture ${i}`,
        email: `${tag}-${i}@example.invalid`, phone: "0000000000",
        password: hash, role: i % 2 === 0 ? "user" : "volunteer",
      });
    }
    await User.insertMany(accounts);
    const token = (account) => jwt.sign({ id: String(account._id) }, secret, { expiresIn: "15m" });
    async function connect(service, account) {
      const socket = io(service.origin, {
        auth: { token: token(account) }, transports: ["websocket"], forceNew: true, reconnection: false, autoConnect: false,
      });
      clients.push(socket);
      const connected = event(socket, "connect");
      socket.connect();
      await connected;
      return socket;
    }
    const fixtures = await Promise.all(Array.from({ length: pairs }, async (_, index) => {
      const location = { lat: -50 + (index % 50) * 2, lon: index < 50 ? 32 : 34 };
      const ownerService = services[index % 2];
      const owner = accounts[index * 2];
      const [victim, volunteer] = await Promise.all([
        connect(ownerService, owner), connect(services[1 - index % 2], accounts[index * 2 + 1]),
      ]);
      await message(volunteer, "volunteer-online", location);
      return { location, victim, volunteer, ownerService, ownerToken: token(owner) };
    }));
    const results = await Promise.allSettled(fixtures.map(async ({ location, victim, volunteer, ownerService, ownerToken }) => {
      const start = performance.now();
      const delivered = event(volunteer, "incoming-alert");
      const [{ incident }, offer] = await Promise.all([message(victim, "sos-alert", location), delivered]);
      assert.equal(offer.emergencyId, incident.emergencyId, "Alert matched the wrong incident.");
      const deliveryMs = performance.now() - start;
      const { emergencyId } = incident;
      await Promise.all([
        event(victim, "alert-confirmed", (data) => data.emergencyId === emergencyId && data.notified === 1),
        message(volunteer, "volunteer-alert-received", { emergencyId }),
      ]);
      const [{ mission }] = await Promise.all([
        message(volunteer, "volunteer-responding", { emergencyId, ...location }),
        event(victim, "volunteer-accepted", (data) => data.emergencyId === emergencyId),
      ]);
      assert.equal(mission.emergencyId, incident.emergencyId, "Assignment matched the wrong incident.");
      const acceptanceMs = performance.now() - start;
      const uploadStart = performance.now();
      await uploadEvidence(ownerService, ownerToken, incident.emergencyId);
      return { deliveryMs, acceptanceMs, uploadMs: performance.now() - uploadStart };
    }));
    const passed = results.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
    console.log(JSON.stringify({
      connections: pairs * 2, incidents: pairs, passed: passed.length, failed: pairs - passed.length,
      ...(passed.length ? {
        deliveryMs: summarize(passed.map(({ deliveryMs }) => deliveryMs)),
        acceptanceMs: summarize(passed.map(({ acceptanceMs }) => acceptanceMs)),
        uploadMs: summarize(passed.map(({ uploadMs }) => uploadMs)),
      } : {}),
    }, null, 2));
    for (const row of results.filter(({ status }) => status === "rejected").slice(0, 4)) console.error(row.reason.message);
    if (passed.length !== pairs) process.exitCode = 1;
  } finally {
    for (const socket of clients) socket.disconnect();
    try {
      await cleanup(accounts);
    } finally {
      await mongoose.disconnect();
    }
  }
}

run().catch((error) => {
  const message = error.name === "AssertionError" || error.constructor === Error ? error.message : error.name;
  console.error(message);
  process.exitCode = 1;
});
