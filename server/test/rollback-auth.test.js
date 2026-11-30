const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const net = require("node:net");
const path = require("node:path");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const bcrypt = require("bcryptjs");
const { MongoClient, ObjectId } = require("mongoose").mongo;
const { io } = require("socket.io-client");

const required = process.env.TEST_MONGO_URI && process.env.AUTH_RECOVERY_PRIMARY_WORKTREE;

async function startApp(root, settings) {
  const finder = net.createServer();
  finder.listen(0, "127.0.0.1");
  await once(finder, "listening");
  const { port } = finder.address();
  await new Promise((resolve, reject) => finder.close((error) => error ? reject(error) : resolve()));
  const child = spawn(process.execPath, ["server/server.js"], {
    cwd: root, windowsHide: true, env: { ...process.env, ...settings, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = new Promise((resolve) => { child.once("close", resolve); child.once("error", resolve); });
  let startupOutput = "";
  const record = (chunk) => { startupOutput = (startupOutput + chunk.toString()).slice(-3000); };
  child.stdout.on("data", record);
  child.stderr.on("data", record);
  const origin = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  };
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      const ready = await fetch(`${origin}/readyz`, { signal: AbortSignal.timeout(400) }).catch(() => null);
      if (ready?.status === 200) return { origin, stop };
      await delay(120);
    }
    throw new Error(`Local rollback test server did not start. ${startupOutput}`);
  } catch (error) {
    await stop();
    throw error;
  }
}

function request(origin, route, { body, token, method = body ? "POST" : "GET" } = {}) {
  return fetch(`${origin}/api/${route}`, {
    method, headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
}

async function openSocket(origin, token, event) {
  const socket = io(origin, { auth: { token }, reconnection: false, timeout: 4000, transports: ["websocket"], forceNew: true });
  try {
    const args = await once(socket, event, { signal: AbortSignal.timeout(6000) });
    return { socket, args };
  } catch (error) {
    socket.disconnect();
    throw error;
  }
}

test("rollback preserves passwords, revoked sessions and an active SOS on the same database", {
  skip: !required && "Set a disposable TEST_MONGO_URI and the tested AUTH_RECOVERY_PRIMARY_WORKTREE.",
}, async (t) => {
  const mongo = new URL(process.env.TEST_MONGO_URI);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(mongo.hostname));
  assert.equal(mongo.protocol, "mongodb:");
  const database = `safecircle_rollback_${randomUUID().replaceAll("-", "")}`;
  mongo.pathname = `/${database}`;
  const client = new MongoClient(mongo.href, { serverSelectionTimeoutMS: 5000 });
  const db = client.db();
  assert.equal(db.databaseName, database);
  const settings = {
    MONGO_URI: mongo.href, JWT_SECRET: randomUUID() + randomUUID(),
    SOCKET_ADAPTER: "mongo", SAFECIRCLE_STAGING: "false", AUTH_STAGING_TEST_SECRET: "",
    STAGING_MONGO_URI: "", EVIDENCE_RETENTION_DAYS: "0", RENDER: "false", NLP_SERVICE_URL: "",
    TURNSTILE_SITE_KEY: "rollback-test-fixture", TURNSTILE_SECRET_KEY: "rollback-test-fixture",
    TURNSTILE_HOSTNAMES: "127.0.0.1", RESEND_API_KEY: "rollback-test-fixture",
    RESEND_FROM: "verify@example.test", TWILIO_VERIFY_SERVICE_SID: `VA${"1".repeat(32)}`,
    TWILIO_VERIFY_API_KEY: "rollback-test-fixture", TWILIO_VERIFY_API_SECRET: "rollback-test-fixture",
  };
  const oldPassword = "lavender ships under the spruce bridge";
  const newPassword = "winter marbles above a copper harbour";
  const legacyEmail = "legacy@example.test";
  const migratedEmail = "migrated@example.test";
  const volunteerEmail = "volunteer@example.test";
  const legacy = new ObjectId();
  const migrated = new ObjectId();
  const volunteer = new ObjectId();
  let app;
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.disconnect();
    await app?.stop();
    await db.dropDatabase();
    await client.close();
  });
  const hash = await bcrypt.hash(oldPassword, 4);
  await db.collection("users").insertMany([
    { _id: legacy, email: legacyEmail, name: "Test Legacy", phone: "9000000411", role: "user", password: hash },
    { _id: migrated, email: migratedEmail, name: "Test Migrated", phone: "9000000412", role: "user", password: hash },
    { _id: volunteer, email: volunteerEmail, name: "Test Volunteer", phone: "9000000413", role: "volunteer", password: hash, volunteerStatus: "approved" },
  ]);

  async function signIn(email, password) {
    const response = await request(app.origin, "auth/login", { body: { email, password } });
    assert.equal(response.status, 200);
    return response.json();
  }
  const profile = (token) => request(app.origin, "auth/profile", { token });
  app = await startApp(process.env.AUTH_RECOVERY_PRIMARY_WORKTREE, settings);
  const before = await signIn(migratedEmail, oldPassword);
  const legacyBefore = await signIn(legacyEmail, oldPassword);
  const updated = await request(app.origin, "auth/change-password", {
    method: "PUT", token: before.token,
    body: { currentPassword: oldPassword, newPassword, confirmPassword: newPassword },
  });
  assert.equal(updated.status, 200);
  const afterChange = await updated.json();
  const migratedRecord = await db.collection("users").findOne({ _id: migrated });
  assert.match(migratedRecord.password, /^scrypt-v1\$/);
  assert.equal(migratedRecord.sessionVersion, 1);

  const liveSocket = (await openSocket(app.origin, afterChange.token, "connect")).socket;
  sockets.push(liveSocket);
  const started = await liveSocket.timeout(4500).emitWithAck("sos-alert", { lat: 15, lon: 75 });
  assert.equal(started.success, true);
  const incidentId = started.incident.emergencyId;
  await app.stop();
  app = await startApp(path.resolve(__dirname, "../.."), settings);

  assert.equal((await profile(legacyBefore.token)).status, 200);
  assert.equal((await profile(afterChange.token)).status, 200);
  assert.equal((await profile(before.token)).status, 401);
  assert.equal((await signIn(legacyEmail, oldPassword)).user.id, String(legacy));
  const recovered = await signIn(migratedEmail, newPassword);
  assert.equal(recovered.user.id, String(migrated));
  const rejected = await openSocket(app.origin, before.token, "connect_error");
  sockets.push(rejected.socket);

  const recoveredSocket = (await openSocket(app.origin, recovered.token, "connect")).socket;
  sockets.push(recoveredSocket);
  const resumed = await recoveredSocket.timeout(4500).emitWithAck("sync-emergency", {});
  assert.equal(resumed.incident.emergencyId, incidentId);
  const responder = await signIn(volunteerEmail, oldPassword);
  assert.equal(responder.user.role, "volunteer");
  const responseSocket = (await openSocket(app.origin, responder.token, "connect")).socket;
  sockets.push(responseSocket);
  const online = await responseSocket.timeout(4500).emitWithAck("volunteer-online", { lat: 15, lon: 75 });
  assert.equal(online.success, true);

  const ended = await request(app.origin, `system/emergency/${incidentId}/end`, {
    token: recovered.token, body: { password: newPassword },
  });
  assert.equal(ended.status, 200);
  const persisted = await db.collection("emergencies").findOne({ _id: new ObjectId(incidentId) });
  assert.equal(persisted.status, "COMPLETED");
  const config = await request(app.origin, "auth/verification/config");
  assert.deepEqual(await config.json(), { siteKey: "" });

  const restricted = [
    "signup", "registration/start", "registration/send", "registration/check",
    "contact/start", "contact/send", "contact/check", "contact/complete",
    "send-volunteer-otp", "verify-volunteer-otp",
  ];
  for (const route of restricted) {
    const response = await request(app.origin, `auth/${route}`, { token: recovered.token, body: {} });
    assert.equal(response.status, 503, route);
  }
  assert.equal(await db.collection("users").countDocuments(), 3);
  assert.equal(await db.collection("contact_verifications").countDocuments(), 0);
});
