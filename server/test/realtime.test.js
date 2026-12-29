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
const configureSocketAdapter = require("../services/socket-adapter");
const { initPresence } = require("../services/presence");
const { initEvidenceUploads } = require("../routes/evidence-uploads");
const { startEvidenceCleanup } = require("../services/evidence-storage");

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
  await Promise.all([Emergency.init(), Evidence.init(), initPresence(), initEvidenceUploads()]);
  app.use(express.json());
  app.set("resolveEmergency", realtime.resolveEmergency);
  app.use("/api/system", systemRoutes);
  app.use("/api/auth", authRoutes);
  app.use("/api/evidence", evidenceRoutes);
  let modelResponse;
  app.post("/test-nlp", (_req, res) => modelResponse ? res.json(modelResponse) : res.sendStatus(503));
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
  const unconfirmed = (await request(firstTab, "sync-emergency")).incident;
  assert.equal(unconfirmed.saved, true);
  assert.equal(unconfirmed.attempted, 1);
  assert.equal(unconfirmed.notified, 0);
  assert.equal(unconfirmed.accepted, 0);
  const received = waitFor(firstTab, "alert-confirmed", (data) => data.notified === 1);
  assert.equal((await request(nearby, "volunteer-alert-received", { emergencyId })).success, true);
  assert.equal((await received).accepted, 0);
  assert.equal((await request(farAway, "volunteer-alert-received", { emergencyId })).success, false);
  assert.equal((await request(farAway, "volunteer-responding", { emergencyId, lat: 40, lon: 40 })).success, false);

  const unrelatedUpdates = [];
  farAway.on("sos-severity-update", (data) => unrelatedUpdates.push(data));
  const pendingSeverity = waitFor(nearby, "sos-severity-update");
  const ownerSeverity = waitFor(firstTab, "sos-severity-update");
  firstTab.emit("sos-transcript-chunk", { emergencyId, text: "Help please" });
  assert.equal((await ownerSeverity).severity, "high");
  assert.equal((await pendingSeverity).text, undefined);
  assert.deepEqual(unrelatedUpdates, []);
  modelResponse = { emotion: "joy", severity: "low", intensity: 0.199, severity_score: 0 };
  const primarySeverity = waitFor(firstTab, "sos-severity-update");
  firstTab.emit("sos-transcript-chunk", { emergencyId, text: "Help please" });
  const prediction = await primarySeverity;
  assert.equal(prediction.severity, "low");
  assert.equal(prediction.severity_score, 0);
  assert.equal(prediction.keyword_triggered, false);
  modelResponse = undefined;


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

  await t.test("a slow volunteer lookup does not delay another new SOS", async (test) => {
    const slowArea = { lat: -72, lon: 120 };
    const fastArea = { lat: -68, lon: 120 };
    const [slowOwner, fastOwner, slowVolunteer, fastVolunteer] = await Promise.all([
      account("slow-dispatch-owner", "user"),
      account("fast-dispatch-owner", "user"),
      account("slow-dispatch-volunteer", "volunteer"),
      account("fast-dispatch-volunteer", "volunteer"),
    ]);
    const [fromSlow, fromFast, deliverSlow, deliverFast] = await Promise.all([
      socketFor(slowOwner), socketFor(fastOwner), socketFor(slowVolunteer), socketFor(fastVolunteer),
    ]);
    await request(deliverSlow, "volunteer-online", slowArea);
    await request(deliverFast, "volunteer-online", fastArea);

    const collectionPrototype = Object.getPrototypeOf(mongoose.connection.db.collection("volunteer_presence"));
    const find = collectionPrototype.find;
    let markBlocked;
    let releaseLookup;
    const blocked = new Promise((resolve) => { markBlocked = resolve; });
    const gate = new Promise((resolve) => { releaseLookup = resolve; });
    test.mock.method(collectionPrototype, "find", function (filter, ...args) {
      const cursor = find.call(this, filter, ...args);
      if (this.collectionName === "volunteer_presence" && filter?.lat?.$gte === slowArea.lat - 5 / 110) {
        const toArray = cursor.toArray.bind(cursor);
        cursor.toArray = async () => {
          markBlocked();
          await gate;
          return toArray();
        };
      }
      return cursor;
    });

    const slowOffer = waitFor(deliverSlow, "incoming-alert");
    slowOffer.catch(() => {});
    let slowId;
    try {
      slowId = (await request(fromSlow, "sos-alert", slowArea)).incident.emergencyId;
      await Promise.race([blocked, delay(2000).then(() => { throw new Error("Expected the first lookup to pause."); })]);
      const fastOffer = waitFor(deliverFast, "incoming-alert");
      const fast = await request(fromFast, "sos-alert", fastArea);
      assert.equal((await fastOffer).emergencyId, fast.incident.emergencyId);
    } finally {
      releaseLookup();
    }
    assert.equal((await slowOffer).emergencyId, slowId);
  });

  await t.test("a reopened responder slot reoffers previously delivered alerts", async () => {
    const owner = await account("waiting-owner", "user");
    const waiting = await account("waiting-volunteer", "volunteer");
    const volunteer = await socketFor(waiting);
    const area = { lat: 55, lon: 40 };
    await request(volunteer, "volunteer-online", area);
    const reopened = waitFor(volunteer, "incoming-alert");
    const disconnected = new mongoose.Types.ObjectId();
    const stillAssigned = Array.from({ length: 4 }, () => new mongoose.Types.ObjectId());
    const incident = await Emergency.create({
      userId: owner.id, ...area, status: "ACTIVE", activeKey: owner.id,
      acceptedVolunteerIds: [disconnected, ...stillAssigned],
      notifiedVolunteerIds: [waiting.id, disconnected, ...stillAssigned],
      responders: [
        { userId: waiting.id, status: "PENDING", deliveredAt: new Date(), nextDeliveryAt: new Date(Date.now() + 60_000) },
        { userId: disconnected, status: "ACCEPTED", leaseUntil: new Date(0) },
        ...stillAssigned.map((userId) => ({ userId, status: "ACCEPTED", leaseUntil: new Date(Date.now() + 60_000) })),
      ],
    });
    assert.equal((await reopened).emergencyId, incident.id);
    const saved = await Emergency.findById(incident.id);
    assert.equal(saved.status, "SEARCHING");
    assert.equal(saved.acceptedVolunteerIds.length, 4);
    const row = saved.responders.find((item) => item.userId.toString() === waiting.id);
    assert.ok(row.deliveredAt);
    assert.equal(row.needsDelivery, true);
    await request(volunteer, "volunteer-alert-received", { emergencyId: incident.id });
    assert.equal(await Emergency.exists({ _id: incident.id, "responders.needsDelivery": true }), null);
  });

  await t.test("legacy accounts can sign in without losing SOS access", async () => {
    const signin = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "victim@example.test", password }),
    });
    assert.equal(signin.status, 200);
    const auth = await signin.json();
    assert.equal(auth.user.id, victim.id);
    const legacy = await socketFor(auth);
    assert.equal((await request(legacy, "sync-emergency")).success, true);
    const existing = await fetch(`${base}/api/auth/profile`, {
      headers: { Authorization: `Bearer ${victim.token}` },
    });
    assert.equal(existing.status, 200);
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

  await t.test("multipart recovery survives partial upload, duplicate parts and lost completion replies", async () => {
    const recordingId = randomUUID();
    const path = `/api/evidence/uploads/${recordingId}`;
    const metadata = { incidentId: emergencyId, size: 1024 * 1024 + 3, mimeType: "video/webm", complete: false };
    const send = (route, account = victim, method = "PUT", body = metadata) => fetch(base + route, {
      method,
      headers: {
        Authorization: `Bearer ${account.token}`,
        "Content-Type": Buffer.isBuffer(body) ? "application/octet-stream" : "application/json",
      },
      body: method === "GET" ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    assert.equal((await send(path, outside)).status, 404);
    assert.deepEqual((await (await send(path)).json()).received, []);
    const first = Buffer.alloc(1024 * 1024, 65);
    assert.equal((await send(`${path}/parts/0`, outside, "PUT", first)).status, 404);
    assert.equal((await send(`${path}/parts/0`, victim, "PUT", first)).status, 200);
    assert.equal((await send(`${path}/parts/0`, victim, "PUT", first)).status, 200);
    assert.equal((await send(`${path}/parts/0`, victim, "PUT", Buffer.alloc(first.length, 66))).status, 409);
    assert.deepEqual((await (await send(path)).json()).received, [0]);
    assert.equal((await send(`${path}/complete`, victim, "POST")).status, 409);
    assert.equal((await send(`${path}/parts/1`, victim, "PUT", Buffer.from("end"))).status, 200);
    const complete = await send(`${path}/complete`, victim, "POST");
    const result = await complete.json();
    assert.equal(complete.status, 200, JSON.stringify(result));
    assert.equal((await (await send(`${path}/complete`, victim, "POST")).json()).evidenceId, result.evidenceId);
    assert.equal((await (await send(path)).json()).evidenceId, result.evidenceId);
    const evidence = await Evidence.findById(result.evidenceId);
    assert.equal(evidence.incident.toString(), emergencyId);
    assert.equal(evidence.complete, false);
    const grant = `/api/evidence/${evidence.id}/playback`;
    assert.equal((await send(grant, outside, "POST")).status, 403);
    const playback = (await (await send(grant, victim, "POST")).json()).path;
    const suffix = await fetch(base + playback, { headers: { Range: "bytes=-3" } });
    assert.equal(suffix.status, 206);
    assert.equal(await suffix.text(), "end");
    const attachment = await fetch(base + playback + "&download=1", { headers: { Range: "bytes=0-0" } });
    assert.equal(attachment.status, 206);
    assert.match(attachment.headers.get("content-disposition"), /attachment/);
    await attachment.arrayBuffer();
    assert.equal((await fetch(base + playback.replace(evidence.id, emergencyId))).status, 403);
    assert.equal((await fetch(`${base}/api/evidence?token=${victim.token}`)).status, 401);
    const scopedToken = new URL(base + playback).searchParams.get("playback");
    assert.equal((await fetch(base + "/api/evidence", { headers: { Authorization: `Bearer ${scopedToken}` } })).status, 401);
    const audit = mongoose.connection.db.collection("evidence_audit");
    assert.equal(await audit.countDocuments({ evidenceId: evidence._id, action: "view" }), 1);
    assert.equal(await audit.countDocuments({ evidenceId: evidence._id, action: "download" }), 1);
    await mongoose.connection.db.collection("evidence_videos.files").deleteOne({ _id: evidence.fileId });
    const chunks = mongoose.connection.db.collection("evidence_videos.chunks");
    assert.ok(await chunks.countDocuments({ files_id: evidence.fileId }));
    assert.equal((await send(`/api/evidence/${evidence.id}`, victim, "DELETE")).status, 200);
    assert.equal(await chunks.countDocuments({ files_id: evidence.fileId }), 0);
    assert.equal((await fetch(base + playback)).status, 404);
    assert.equal(await audit.countDocuments({ evidenceId: evidence._id, action: "deleted" }), 1);
    assert.equal((await send(path)).status, 410);
  });

  await t.test("retention keeps historical recordings by default and purges them when enabled", async () => {
    const raw = {
      user: new mongoose.Types.ObjectId(victim.id), video: Buffer.from("older video"),
      mimeType: "video/webm", recordedAt: new Date(Date.now() - 2 * 86_400_000),
    };
    const old = (await Evidence.collection.insertOne(raw)).insertedId;
    const pending = (await Evidence.collection.insertOne({
      ...raw, _id: new mongoose.Types.ObjectId(), deleteRequestedAt: new Date(), deleteRequestedBy: raw.user,
    })).insertedId;
    async function untilDeleted(id) {
      for (let tries = 0; tries < 40 && await Evidence.exists({ _id: id }); tries++) await delay(25);
      assert.equal(await Evidence.exists({ _id: id }), null);
    }
    const standard = startEvidenceCleanup();
    try {
      await untilDeleted(pending);
      assert.ok(await Evidence.exists({ _id: old }));
    } finally {
      standard();
    }
    const retention = startEvidenceCleanup("1");
    try {
      await untilDeleted(old);
      assert.equal(await mongoose.connection.db.collection("evidence_audit").countDocuments({
        evidenceId: old, action: "retention-deleted",
      }), 1);
    } finally {
      retention();
    }
  });

  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  await t.test("separate backend nodes share SOS delivery, failover and assignment limits", {
    skip: !hello.setName && "Requires a local MongoDB replica set.",
  }, async (test) => {
    realtime.stop();
    const previousStaging = process.env.SAFECIRCLE_STAGING;
    const previousSafety = process.env.SEVERITY_SAFETY_FLOOR;
    process.env.SAFECIRCLE_STAGING = "true";
    process.env.SEVERITY_SAFETY_FLOOR = "true";
    test.after(() => {
      if (previousStaging === undefined) delete process.env.SAFECIRCLE_STAGING;
      else process.env.SAFECIRCLE_STAGING = previousStaging;
      if (previousSafety === undefined) delete process.env.SEVERITY_SAFETY_FLOOR;
      else process.env.SEVERITY_SAFETY_FLOOR = previousSafety;
    });
    const nodes = [0, 1].map(() => {
      const http = require("node:http").createServer();
      const socketServer = new Server(http);
      return { http, socketServer, realtime: registerRealtime(socketServer) };
    });
    test.after(async () => {
      for (const node of nodes) node.realtime.stop();
      await Promise.all(nodes.map((node) => node.socketServer.close()));
    });
    for (const node of nodes) {
      await configureSocketAdapter(node.socketServer, mongoose.connection.db, "mongo");
      await node.realtime.restoreSearches();
      node.http.listen(0, "127.0.0.1");
      await once(node.http, "listening");
    }
    const open = async (node, account) => {
      const socket = connect(`http://127.0.0.1:${node.http.address().port}`, {
        transports: ["websocket"], auth: { token: account.token }, forceNew: true, reconnection: false,
      });
      await waitFor(socket, "connect");
      return socket;
    };
    const area = { lat: -30, lon: 40 };
    const volunteer = await account("distributed-volunteer", "volunteer");
    const distributedOwner = await account("distributed-owner-a", "user");
    const [ownerA, ownerB, volunteerA, volunteerB] = await Promise.all([
      open(nodes[0], distributedOwner),
      open(nodes[1], await account("distributed-owner-b", "user")),
      open(nodes[0], volunteer), open(nodes[1], volunteer),
    ]);
    await request(volunteerB, "volunteer-online", area);
    const remoteAlert = waitFor(volunteerB, "incoming-alert");
    const a = (await request(ownerA, "sos-alert", area)).incident.emergencyId;
    assert.equal((await remoteAlert).emergencyId, a);
    assert.equal((await request(ownerA, "sync-emergency")).incident.notified, 0);
    const ownerOnB = await open(nodes[1], distributedOwner);
    assert.equal((await request(ownerOnB, "sync-emergency")).incident.emergencyId, a);

    // A later context-only chunk and a delayed Low prediction cannot lower a live incident.
    const incidentUpdate = (socket, text) => waitFor(socket, "sos-severity-update", (update) => update.text === text);
    modelResponse = { emotion: "joy", severity: "low", intensity: 0.199, severity_score: 0 };
    const drill = "This is a drill. Someone is not breathing.";
    const quiet = incidentUpdate(ownerA, drill);
    ownerOnB.emit("sos-transcript-chunk", { emergencyId: a, text: drill });
    assert.equal((await quiet).severity_source, "context");
    const active = "मेरी माँ बेहोश हैं और साँस नहीं ले रही हैं।";
    const serious = incidentUpdate(ownerOnB, active);
    ownerA.emit("sos-transcript-chunk", { emergencyId: a, text: active });
    const floor = await serious;
    assert.equal(floor.severity, "critical");
    assert.equal(floor.severity_source, "safety_floor");
    assert.equal(floor.severity_score, null);
    const benign = "I am reading a book.";
    const retained = incidentUpdate(ownerA, benign);
    ownerOnB.emit("sos-transcript-chunk", { emergencyId: a, text: benign });
    assert.equal((await retained).severity_source, "incident_peak");
    const reconnection = await open(nodes[1], distributedOwner);
    const snapshot = (await request(reconnection, "sync-emergency")).incident;
    assert.equal(snapshot.severity, "critical");
    assert.equal(snapshot.severity_source, "incident_peak");
    assert.equal((await Emergency.findById(a).lean()).severityRank, 3);
    modelResponse = undefined;

    nodes[0].realtime.stop();
    const retried = waitFor(volunteerB, "incoming-alert", ({ emergencyId }) => emergencyId === a);
    await Emergency.updateOne({ _id: a }, { $set: { nextDispatchAt: new Date(0), "responders.$[].nextDeliveryAt": new Date(0) } });
    assert.equal((await retried).emergencyId, a);
    const ack = waitFor(ownerA, "alert-confirmed", ({ notified }) => notified === 1);
    await request(volunteerB, "volunteer-alert-received", { emergencyId: a });
    assert.equal((await ack).emergencyId, a);
    const b = (await request(ownerB, "sos-alert", area)).incident.emergencyId;
    await request(volunteerA, "volunteer-online", area);
    const attempts = await Promise.all([
      request(volunteerA, "volunteer-responding", { emergencyId: a, ...area }),
      request(volunteerB, "volunteer-responding", { emergencyId: b, ...area }),
    ]);
    assert.equal(attempts.filter(({ success }) => success).length, 1);
    assert.equal(await Emergency.countDocuments({
      _id: { $in: [a, b] }, responders: { $elemMatch: { userId: volunteer.id, status: "ACCEPTED" } },
    }), 1);
    await mongoose.connection.db.collection("volunteer_presence").deleteOne({ _id: volunteerB.id });
    const expired = waitFor(volunteerB, "volunteer-presence-expired");
    volunteerB.emit("volunteer-location-update", area);
    await expired;
    const restored = await request(volunteerB, "volunteer-online", area);
    assert.equal(restored.mission.emergencyId, attempts.find(({ success }) => success).mission.emergencyId);
  });
});
