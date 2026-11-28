const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const bcrypt = require("bcryptjs");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { Server } = require("socket.io");
const { io: connect } = require("socket.io-client");
const registerRealtime = require("../realtime");
const systemRoutes = require("../routes/system");
const authRoutes = require("../routes/auth");
const evidenceRoutes = require("../routes/evidence");
const User = require("../models/User");
const Emergency = require("../models/Emergency");
const Evidence = require("../models/Evidence");
const Otp = require("../models/Otp");

function waitFor(socket, event, match = () => true) {
  return new Promise((resolve, reject) => {
    function listener(payload) {
      if (!match(payload)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(payload);
    }
    const timer = setTimeout(() => {
      socket.off(event, listener);
      reject(new Error(`Timed out waiting for ${event}`));
    }, 3500);
    socket.on(event, listener);
  });
}

test("legacy admin ignores a closure for an incident outside its current view", () => {
  const handlers = new Map();
  const open = { id: "emr-current", dataset: { emergencyId: "current" }, style: {}, querySelector: () => null };
  const socket = { on: (name, handler) => handlers.set(name, handler) };
  let requests = 0;
  const document = {
    addEventListener() {},
    getElementById(id) {
      if (id === open.id) return open;
      if (id === "alertsList") return { querySelectorAll: () => [open], prepend() {} };
      return null;
    },
    createElement: () => ({ style: {} }),
  };
  const code = readFileSync(path.join(__dirname, "../../client/js/admin.js"), "utf8");
  vm.runInNewContext(code, {
    document, io: () => socket, L: { icon: () => ({}) },
    localStorage: { getItem: () => "test-token" },
    fetch: async () => { requests += 1; return { ok: true }; },
    console: { log() {} },
  });
  // Unknown closures should leave the visible incident alone and make no HTTP request.
  handlers.get("admin-emergency-ended")({ emergencyId: "unknown" });
  assert.equal(open.dataset.resolved, undefined);
  assert.equal(requests, 0);
});

test("SOS retries, late dispatch, mission recovery, transcript privacy and verified closure", {
  skip: !process.env.TEST_MONGO_URI && "Set TEST_MONGO_URI to a disposable local MongoDB instance.",
}, async (t) => {
  const clients = [];
  const app = express();
  const server = require("node:http").createServer(app);
  const io = new Server(server);
  const realtime = registerRealtime(io);
  process.env.JWT_SECRET = randomUUID();
  await mongoose.connect(process.env.TEST_MONGO_URI, {
    dbName: `safecircle_test_${randomUUID().replaceAll("-", "")}`,
  });
  t.after(async () => {
    realtime.stop();
    for (const client of clients) client.disconnect();
    await io.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  await Emergency.init();
  app.use(express.json());
  app.set("resolveEmergency", realtime.resolveEmergency);
  app.use("/api/system", systemRoutes);
  app.use("/api/auth", authRoutes);
  app.use("/api/evidence", evidenceRoutes);
  app.post("/test-nlp", (_req, res) => res.sendStatus(503));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.NLP_SERVICE_URL = `${base}/test-nlp`;

  const password = "fixture-password";
  const hash = await bcrypt.hash(password, 4);
  async function account(name, role) {
    const user = await User.create({
      name, email: `${name}@example.test`, phone: "12345678", password: hash, role,
    });
    return { id: user.id, token: jwt.sign({ id: user.id }, process.env.JWT_SECRET) };
  }
  async function socketFor(account) {
    const client = connect(base, { auth: { token: account.token }, forceNew: true, reconnection: false });
    clients.push(client);
    await waitFor(client, "connect");
    return client;
  }
  const request = (socket, event, data = {}) => socket.timeout(3500).emitWithAck(event, data);
  const location = { lat: 0, lon: 0 };
  const victim = await account("victim", "user");
  const responder = await account("nearby", "volunteer");
  const outside = await account("outside", "volunteer");
  const administrator = await account("administrator", "admin");
  const firstTab = await socketFor(victim);
  const secondTab = await socketFor(victim);
  const nearby = await socketFor(responder);
  const farAway = await socketFor(outside);
  const admin = await socketFor(administrator);

  assert.equal((await request(firstTab, "sos-alert", { lat: 999, lon: 0 })).success, false);
  assert.equal((await request(farAway, "sync-admin")).success, false);
  const otherTabStarted = waitFor(secondTab, "owner-incident-started");
  let publisher;
  for (const tab of [firstTab, secondTab]) {
    tab.on("alert-confirmed", (data) => {
      if (data.status === "SEARCHING") publisher = tab;
    });
  }
  const [first, second] = await Promise.all([
    request(firstTab, "sos-alert", location), request(secondTab, "sos-alert", location),
  ]);
  assert.equal(first.success && second.success, true);
  const emergencyId = first.incident.emergencyId;
  assert.equal(second.incident.emergencyId, emergencyId);
  assert.equal((await otherTabStarted).emergencyId, emergencyId);
  assert.equal(await Emergency.countDocuments(), 1);
  assert.equal((await request(secondTab, "sync-emergency")).incident.emergencyId, emergencyId);
  const observer = publisher === firstTab ? secondTab : firstTab;
  const initialAdmin = await request(admin, "sync-admin");
  assert.deepEqual(initialAdmin.incidents.map((incident) => incident.emergencyId), [emergencyId]);

  assert.equal((await request(farAway, "volunteer-online", { lat: 40, lon: 40 })).success, true);
  const alert = waitFor(nearby, "incoming-alert");
  const standby = await request(nearby, "volunteer-online", location);
  assert.equal(standby.success, true);
  assert.deepEqual(standby.alerts.map((item) => item.emergencyId), [emergencyId]);
  assert.equal((await alert).emergencyId, emergencyId);
  assert.equal((await request(farAway, "volunteer-responding", { emergencyId, lat: 40, lon: 40 })).success, false);

  const unrelatedUpdates = [];
  farAway.on("sos-severity-update", (data) => unrelatedUpdates.push(data));
  const pendingSeverity = waitFor(nearby, "sos-severity-update");
  const ownerSeverity = waitFor(firstTab, "sos-severity-update");
  firstTab.emit("sos-transcript-chunk", { emergencyId, text: "Help please" });
  assert.equal((await ownerSeverity).severity, "high");
  assert.equal((await pendingSeverity).text, undefined);
  assert.deepEqual(unrelatedUpdates, []);

  const responderTab = await socketFor(responder);
  await request(responderTab, "volunteer-online", location);
  const roster = waitFor(observer, "incident-responders", (data) => data.responders.length === 1);
  const otherResponderTab = waitFor(responderTab, "volunteer-mission");
  const acceptance = await request(nearby, "volunteer-responding", { emergencyId, ...location });
  assert.equal(acceptance.mission.emergencyId, emergencyId);
  assert.equal((await roster).responders[0].volunteerUserId, responder.id);
  assert.equal((await otherResponderTab).emergencyId, emergencyId);
  const repeated = await request(nearby, "volunteer-responding", { emergencyId, ...location });
  assert.equal(repeated.success, true);
  const saved = await Emergency.findById(emergencyId);
  assert.equal(saved.responders.filter((item) => item.status === "ACCEPTED").length, 1);

  const rosterCleared = waitFor(observer, "incident-responders", (data) => data.responders.length === 0);
  nearby.disconnect();
  responderTab.disconnect();
  await rosterCleared;
  const restored = await socketFor(responder);
  assert.equal((await request(restored, "volunteer-online", location)).mission.emergencyId, emergencyId);

  const movedVolunteer = waitFor(admin, "admin-volunteer-online", (data) => data.userId === responder.id && data.lon === 0.01);
  restored.emit("volunteer-location-update", { emergencyId, lat: 0, lon: 0.01 });
  assert.equal((await movedVolunteer).emergencyId, emergencyId);
  const position = waitFor(restored, "victim-location-update");
  const adminPosition = waitFor(admin, "admin-incident-updated", (data) => data.emergencyId === emergencyId && data.lat === 0.01);
  publisher.emit("victim-location-update", { emergencyId, lat: 0.01, lon: 0 });
  assert.equal((await position).lat, 0.01);
  assert.equal((await adminPosition).lat, 0.01);

  observer.emit("victim-location-update", { emergencyId, lat: 1, lon: 1 });
  await delay(100);
  assert.equal((await Emergency.findById(emergencyId)).lat, 0.01);
  const publishingId = publisher.id;
  const publisherDisconnected = once(io.sockets.sockets.get(publishingId), "disconnect");
  publisher.disconnect();
  await publisherDisconnected;
  const handedOff = waitFor(restored, "victim-location-update");
  observer.emit("victim-location-update", { emergencyId, lat: 0.02, lon: 0 });
  assert.equal((await handedOff).lat, 0.02);
  assert.equal((await request(observer, "emergency-ended", { emergencyId })).success, false);

  const close = (account, value) => fetch(`${base}/api/system/emergency/${emergencyId}/end`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${account.token}` },
    body: JSON.stringify({ password: value }),
  });
  assert.equal((await close(victim, "wrong")).status, 403);
  assert.equal((await close(outside, password)).status, 404);
  const ended = waitFor(restored, "emergency-stopped");
  assert.equal((await close(victim, password)).status, 200);
  assert.equal((await ended).emergencyId, emergencyId);
  const completed = await Emergency.findById(emergencyId);
  assert.equal(completed.status, "COMPLETED");
  assert.equal(completed.activeKey, undefined);
  assert.equal((await request(observer, "sync-emergency")).incident, null);
  assert.equal((await request(admin, "sync-admin")).incidents.length, 0);

  await t.test("a volunteer snapshot removes a closed alert missed during a disconnect", async () => {
    const opened = await request(observer, "sos-alert", location);
    assert.equal(opened.success, true);
    const id = opened.incident.emergencyId;
    const queue = await request(farAway, "volunteer-online", location);
    assert.ok(queue.alerts.some((item) => item.emergencyId === id));
    farAway.disconnect();
    const response = await fetch(`${base}/api/system/emergency/${id}/resolve`, {
      method: "PATCH", headers: { Authorization: `Bearer ${administrator.token}` },
    });
    assert.equal(response.status, 200);
    const reconnected = await socketFor(outside);
    const fresh = await request(reconnected, "volunteer-online", location);
    assert.equal(fresh.alerts.some((item) => item.emergencyId === id), false);
  });

  await t.test("recovering a mission keeps other pending alerts and respects explicit offline", async () => {
    const another = await socketFor(await account("another", "user"));
    const available = await socketFor(outside);
    await request(available, "volunteer-online", location);
    const [a, b] = await Promise.all([
      request(observer, "sos-alert", location), request(another, "sos-alert", location),
    ]);
    const firstId = a.incident.emergencyId;
    const secondId = b.incident.emergencyId;
    const queue = await request(available, "volunteer-online", location);
    assert.deepEqual(new Set(queue.alerts.map((item) => item.emergencyId)), new Set([firstId, secondId]));
    assert.equal((await request(available, "volunteer-responding", { emergencyId: firstId, ...location })).success, true);
    const active = await request(available, "volunteer-online", location);
    assert.equal(active.mission.emergencyId, firstId);
    assert.deepEqual(active.alerts.map((item) => item.emergencyId), [secondId]);

    // Both sockets represent the same volunteer. The other tab must go offline before the assignment is released.
    io.in(available.id).disconnectSockets(true);
    const fresh = await socketFor(outside);
    assert.equal((await request(fresh, "volunteer-offline")).success, true);
    for (const other of (await request(admin, "sync-admin")).volunteers.filter((item) => item.userId === outside.id)) {
      io.in(other.socketId).disconnectSockets(true);
    }
    assert.equal((await request(fresh, "volunteer-offline")).success, true);
    assert.equal((await request(fresh, "resume-emergency", { asVolunteer: true })).incident, null);
  });

  await t.test("an overdue search continues from its persisted state", async () => {
    const open = await Emergency.create({
      userId: outside.id, lat: 80, lon: 0,
      nextSearchAt: new Date(Date.now() - 1000),
    });
    await realtime.restoreSearches();
    let restoredSearch;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      restoredSearch = await Emergency.findById(open.id);
      if (restoredSearch.currentRadius === 10) break;
      await delay(25);
    }
    assert.equal(restoredSearch.currentRadius, 10);
    assert.equal(restoredSearch.searchRound, 2);
    assert.ok(restoredSearch.nextSearchAt > new Date());
  });

  await t.test("only account-email verification unlocks a volunteer application", async () => {
    process.env.ADMIN_EMAILS = "new@example.test";
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "New account", email: "new@example.test", phone: "12345678", password }),
    });
    const auth = await signup.json();
    assert.equal(auth.user.role, "user");
    const post = (route, data) => fetch(`${base}/api/auth/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth.token}` },
      body: JSON.stringify(data),
    });
    const application = { fullName: "New account", city: "Test city", availability: "Weekends" };
    assert.equal((await post("apply-volunteer", application)).status, 403);
    await Otp.saveOtp("new@example.test", "123456");
    assert.equal((await post("verify-volunteer-otp", { email: "different@example.test", otp: "123456" })).status, 400);
    const verify = await post("verify-volunteer-otp", { email: "new@example.test", otp: "123456" });
    assert.equal((await verify.json()).valid, true);
    assert.equal((await post("apply-volunteer", application)).status, 200);
  });

  await t.test("evidence stays owner-scoped and supports ranges for both storage formats", async () => {
    const form = new FormData();
    form.append("video", new Blob(["recording"], { type: "video/webm" }), "evidence.webm");
    form.append("lat", "0");
    const upload = await fetch(`${base}/api/evidence`, {
      method: "POST", headers: { Authorization: `Bearer ${victim.token}` }, body: form,
    });
    const uploaded = await upload.json();
    assert.equal(upload.status, 200, JSON.stringify(uploaded));
    assert.equal((await Evidence.findById(uploaded.evidenceId)).lat, 0);
    const older = await Evidence.collection.insertOne({
      user: new mongoose.Types.ObjectId(victim.id), video: Buffer.from("recording"),
      mimeType: "video/webm", recordedAt: new Date(),
    });
    for (const id of [uploaded.evidenceId, older.insertedId]) {
      const url = `${base}/api/evidence/${id}/file`;
      const authorized = { Authorization: `Bearer ${victim.token}` };
      const full = await fetch(url, { headers: authorized });
      assert.equal(full.status, 200);
      assert.equal(await full.text(), "recording");
      const suffix = await fetch(url, { headers: { ...authorized, Range: "bytes=-3" } });
      assert.equal(suffix.status, 206);
      assert.equal(await suffix.text(), "ing");
      const invalid = await fetch(url, { headers: { ...authorized, Range: "bytes=999-" } });
      assert.equal(invalid.status, 416);
      assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${outside.token}` } })).status, 403);
    }
    const list = await fetch(`${base}/api/evidence`, { headers: { Authorization: `Bearer ${victim.token}` } });
    const data = await list.json();
    assert.equal(data.evidence.length, 2);
    assert.equal(data.evidence.some((item) => Object.hasOwn(item, "video")), false);
  });
});
