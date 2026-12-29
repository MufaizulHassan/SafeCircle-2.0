const mongoose = require("mongoose");
const { decodeSession, sessionMatchesUser } = require("./middleware/auth");
const User = require("./models/User");
const Emergency = require("./models/Emergency");
const { upsertPresence, listPresence: readPresence, deletePresence, setPresenceLocation, assignPresence, PRESENCE_MS } = require("./services/presence");
const { classifyTranscript } = require("./services/nlp-client");
const { configureNlpRelay } = require("./services/nlp-relay");
const { SEVERITY_LEVELS, evaluateEmergencySafety, resolveTranscriptCandidate } = require("./services/emergency-safety");

const OPEN = ["SEARCHING", "ACTIVE"];
const SEARCH_INTERVAL = 30_000;
const LOCATION_HANDOFF_INTERVAL = 20_000;
const DELIVERY_INTERVAL = 10_000;
const MAX_CONCURRENT_DISPATCHES = 6;
const MISSION_LEASE = PRESENCE_MS + SEARCH_INTERVAL;
const MAX_RADIUS = 25;
const MAX_RESPONDERS = 5;
const DISTRESS_KEYWORDS = [
  "help", "please", "scared", "fear", "danger", "run", "following", "hurry",
  "emergency", "stop", "leave me", "bachao", "darr", "madad", "chod", "ruk",
  "mat", "chhod", "bhago", "koi hai", "ayuda", "socorro", "au secours",
  "aidez", "por favor", "hilfe", "aiuto", "pomoc",
];

const incidentRoom = (id) => `emergency_${id}`;
const userRoom = (id) => `user:${id}`;
const isId = (id) => typeof id === "string" && mongoose.isObjectIdOrHexString(id);
const canRespond = (user) => ["volunteer", "admin"].includes(user.role);

function coordinates(data) {
  const { lat, lon } = data || {};
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }
  return { lat, lon };
}

function distanceKm(a, b) {
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const dLat = radians(b.lat - a.lat);
  const dLon = radians(b.lon - a.lon);
  const distance = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, distance)));
}

function registerRealtime(io) {
  const classifyWithRelay = configureNlpRelay(io);
  const safetyEnabled = process.env.SAFECIRCLE_STAGING === "true" && process.env.SEVERITY_SAFETY_FLOOR === "true";
  let stopping = false;
  let worker;
  let ticking = false;
  const disconnecting = new Set();
  const immediateDispatches = new Set();
  const scheduledDispatches = new Set();
  const activeDispatches = new Set();

  async function listPresence(filter) {
    return (await readPresence(filter)).filter(({ socketId }) => !disconnecting.has(socketId));
  }

  async function connectedResponders(emergencyId) {
    const responders = await listPresence({ emergencyId });
    return [...new Map(responders.map((volunteer) => [volunteer.userId, volunteer])).values()].map((volunteer) => ({
      volunteerUserId: volunteer.userId,
      volunteerSocketId: volunteer.socketId,
      volunteerName: volunteer.name,
      lat: volunteer.lat,
      lon: volunteer.lon,
    }));
  }

  async function broadcastResponders(emergencyId) {
    const responders = await connectedResponders(emergencyId);
    io.to([incidentRoom(emergencyId), "admins"]).emit("incident-responders", { emergencyId, responders });
  }

  function dispatchState(incident) {
    return {
      saved: true,
      attempted: incident.notifiedVolunteerIds.length,
      notified: incident.responders.filter((responder) => responder.deliveredAt || responder.status === "ACCEPTED").length,
      accepted: incident.responders.filter((responder) => responder.status === "ACCEPTED").length,
    };
  }

  function savedSeverity(incident) {
    const severity = safetyEnabled && SEVERITY_LEVELS[incident.severityRank];
    return severity ? { severity, severity_source: "incident_peak" } : {};
  }

  async function snapshot(incident) {
    return {
      emergencyId: incident.id,
      victimSocketId: incident.userId.toString(),
      lat: incident.lat,
      lon: incident.lon,
      status: incident.status,
      ...dispatchState(incident),
      ...savedSeverity(incident),
      time: incident.createdAt,
      responders: await connectedResponders(incident.id),
    };
  }

  function alertOf(incident, volunteer) {
    return {
      emergencyId: incident.id,
      victimSocketId: incident.userId.toString(),
      lat: incident.lat,
      lon: incident.lon,
      time: incident.createdAt,
      distance: distanceKm(incident, volunteer).toFixed(2),
      ...savedSeverity(incident),
    };
  }

  async function broadcastIncident(incident) {
    io.to("admins").emit("admin-incident-updated", await snapshot(incident));
  }

  async function broadcastDispatch(incident) {
    io.to(incidentRoom(incident.id)).emit("alert-confirmed", { emergencyId: incident.id, ...dispatchState(incident) });
    await broadcastIncident(incident);
  }

  function report(error) {
    console.error("Realtime operation failed:", error.name, error.code || "");
  }

  async function notifyVolunteer(incident, volunteer, replay = false) {
    if (volunteer.emergencyId || distanceKm(incident, volunteer) > incident.currentRadius) return;
    const now = new Date();
    const query = { _id: incident.id, status: "SEARCHING", userId: { $ne: volunteer.userId } };
    const scheduled = new Date(+now + DELIVERY_INTERVAL);
    const added = await Emergency.findOneAndUpdate(
      { ...query, notifiedVolunteerIds: { $ne: volunteer.userId } },
      {
        $addToSet: { notifiedVolunteerIds: volunteer.userId },
        $push: { responders: { userId: volunteer.userId, status: "PENDING", nextDeliveryAt: scheduled } },
      },
      { returnDocument: "after" },
    );
    const queued = { userId: volunteer.userId, status: { $in: ["PENDING", "CANCELLED"] } };
    const retry = !added && await Emergency.findOneAndUpdate({
      ...query,
      responders: { $elemMatch: {
        ...queued,
        $and: [
          { $or: [{ deliveredAt: null }, { needsDelivery: true }] },
          { $or: [{ nextDeliveryAt: null }, { nextDeliveryAt: { $lte: now } }] },
        ],
      } },
    }, { $set: { "responders.$.nextDeliveryAt": scheduled } }, { returnDocument: "after" });
    if (added || retry) {
      io.to(volunteer.socketId).emit("incoming-alert", alertOf(added || retry, volunteer));
    } else if (replay) {
      const pending = await Emergency.findOne({ ...query, responders: { $elemMatch: queued } });
      if (pending) io.to(volunteer.socketId).emit("incoming-alert", alertOf(pending, volunteer));
    }
  }

  async function search(incident) {
    const margin = incident.currentRadius / 110;
    const online = await listPresence({ emergencyId: null, lat: { $gte: incident.lat - margin, $lte: incident.lat + margin } });
    const available = new Map();
    for (const volunteer of online) {
      const other = available.get(volunteer.userId);
      if (!other || distanceKm(incident, volunteer) < distanceKm(incident, other)) {
        available.set(volunteer.userId, volunteer);
      }
    }
    await Promise.all([...available.values()].map((volunteer) => notifyVolunteer(incident, volunteer)));
    const current = await Emergency.findOne({ _id: incident.id, status: { $in: OPEN } });
    if (current) await broadcastDispatch(current);
  }

  async function dispatchIncident(id) {
    const now = new Date();
    const expand = {
      $and: [
        { $isNumber: "$currentRadius" },
        { $lt: ["$currentRadius", MAX_RADIUS] },
        { $eq: [{ $type: "$nextSearchAt" }, "date"] },
        { $lte: ["$nextSearchAt", now] },
      ],
    };
    // A single atomic claim prevents both backends from dispatching the same search window.
    const incident = await Emergency.findOneAndUpdate(
      { _id: id, status: "SEARCHING", nextDispatchAt: { $lte: now } },
      [{ $set: {
        nextDispatchAt: new Date(+now + DELIVERY_INTERVAL),
        currentRadius: { $cond: [expand, { $add: ["$currentRadius", 5] }, "$currentRadius"] },
        searchRound: { $cond: [expand, { $add: [{ $ifNull: ["$searchRound", 0] }, 1] }, "$searchRound"] },
        nextSearchAt: { $cond: [expand, new Date(+now + SEARCH_INTERVAL), "$nextSearchAt"] },
        updatedAt: { $cond: [expand, now, "$updatedAt"] },
      } }],
      { returnDocument: "after", timestamps: false, updatePipeline: true },
    );
    if (incident) await search(incident);
  }

  function drainDispatchQueue() {
    while (!stopping && activeDispatches.size < MAX_CONCURRENT_DISPATCHES) {
      const queue = immediateDispatches.size ? immediateDispatches : scheduledDispatches;
      const id = queue.values().next().value;
      if (!id) return;
      queue.delete(id);
      activeDispatches.add(id);
      dispatchIncident(id).catch(report).finally(() => {
        activeDispatches.delete(id);
        drainDispatchQueue();
      });
    }
  }

  function queueDispatch(id, immediate = false) {
    if (stopping || activeDispatches.has(id)) return;
    if (immediate) {
      scheduledDispatches.delete(id);
      immediateDispatches.add(id);
    } else if (!immediateDispatches.has(id)) {
      scheduledDispatches.add(id);
    }
    drainDispatchQueue();
  }

  async function dispatchDue() {
    const now = new Date();
    const due = await Emergency.find({
      status: "SEARCHING", nextDispatchAt: { $lte: now },
    }).select("_id").sort({ nextDispatchAt: 1 }).limit(100).lean();
    for (const { _id } of due) queueDispatch(String(_id));
    const expired = await Emergency.find({
      status: { $in: OPEN }, responders: { $elemMatch: { status: "ACCEPTED", leaseUntil: { $lte: now } } },
    }).select("responders").limit(100);
    for (const incident of expired) {
      for (const responder of incident.responders) {
        if (responder.status === "ACCEPTED" && responder.leaseUntil && responder.leaseUntil <= now) {
          await removeAssignment(responder.userId.toString(), now);
        }
      }
    }
  }

  async function tick() {
    if (stopping || ticking) return;
    ticking = true;
    try {
      await dispatchDue();
    } finally {
      ticking = false;
    }
  }

  async function resolveEmergency(id, userId) {
    const query = { _id: id, status: { $in: OPEN } };
    if (userId) query.userId = userId;
    const incident = await Emergency.findOneAndUpdate(query, {
      $set: { status: "COMPLETED", completedAt: new Date() },
      $unset: { activeKey: "", nextSearchAt: "", nextDispatchAt: "", publisherSocketId: "", publisherExpiresAt: "" },
    }, { returnDocument: "after" });
    if (!incident) {
      const existing = await Emergency.exists({ _id: id, ...(userId ? { userId } : {}) });
      return Boolean(existing);
    }

    const payload = { emergencyId: id, time: incident.completedAt.toISOString() };
    const recipients = [incidentRoom(id), userRoom(incident.userId), ...incident.notifiedVolunteerIds.map(userRoom)];
    io.to(recipients).emit("emergency-stopped", payload);
    io.to("admins").emit("admin-emergency-ended", payload);
    io.in(incidentRoom(id)).socketsLeave(incidentRoom(id));

    await assignPresence({ emergencyId: id }, null);
    for (const volunteer of await listPresence({ userId: { $in: incident.notifiedVolunteerIds.map(String) }, emergencyId: null })) {
      io.to("admins").emit("admin-volunteer-online", volunteer);
    }
    const responders = incident.responders.filter((item) => item.status === "ACCEPTED");
    await User.updateMany({ _id: { $in: responders.map((item) => item.userId) } }, {
      $set: { volunteerAvailability: "AVAILABLE" },
    }).catch(report);
    return true;
  }

  async function updateMissionLease(userId, leaseUntil, emergencyId, shorten = false) {
    await Emergency.updateOne({
      ...(emergencyId ? { _id: emergencyId } : {}),
      status: { $in: OPEN },
      responders: { $elemMatch: { userId, status: "ACCEPTED" } },
    }, { [shorten ? "$min" : "$set"]: { "responders.$.leaseUntil": leaseUntil } }, { timestamps: false });
  }

  async function removeAssignment(userId, due) {
    if ((await listPresence({ userId })).length) return;
    const incident = await Emergency.findOneAndUpdate({
      status: { $in: OPEN },
      responders: { $elemMatch: { userId, status: "ACCEPTED", leaseUntil: { $lte: due } } },
    }, {
      $set: {
        "responders.$[assigned].status": "CANCELLED",
        "responders.$[waiting].needsDelivery": true,
        "responders.$[waiting].nextDeliveryAt": new Date(),
        status: "SEARCHING",
        nextDispatchAt: new Date(),
      },
      $pull: { acceptedVolunteerIds: userId },
    }, {
      returnDocument: "after",
      arrayFilters: [
        { "assigned.userId": userId, "assigned.status": "ACCEPTED", "assigned.leaseUntil": { $lte: due } },
        { "waiting.status": { $in: ["PENDING", "CANCELLED"] } },
      ],
    });
    if (!incident) return;
    io.to(userRoom(userId)).emit("volunteer-mission-released", { emergencyId: incident.id });
    await User.updateOne({ _id: userId }, { $set: { volunteerAvailability: "AVAILABLE" } });
    await broadcastResponders(incident.id);
    await broadcastDispatch(incident);
  }

  io.use(async (socket, next) => {
    try {
      const decoded = decodeSession(socket.handshake.auth?.token);
      const user = await User.findById(decoded.id).select("name role sessionVersion");
      if (!sessionMatchesUser(decoded, user)) return next(new Error("Authentication required"));
      socket.user = { id: user.id, name: user.name, role: user.role };
      next();
    } catch {
      next(new Error("Invalid or expired token"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.user;
    socket.join(userRoom(user.id));
    let presenceVersion = 0;
    let presenceWanted = false;
    let presenceQueue = Promise.resolve();

    function queuePresence(action) {
      presenceQueue = presenceQueue.catch(report).then(action);
      return presenceQueue;
    }

    function handle(event, action) {
      socket.on(event, async (data, reply) => {
        const respond = typeof reply === "function" ? reply : () => {};
        try {
          const result = await action(data || {});
          if (result) respond(result);
        } catch (error) {
          report(error);
          respond({ success: false, message: "Server could not complete the request. Please retry." });
        }
      });
    }

    async function joinActiveIncident(emergencyId, asVolunteer) {
      if (emergencyId && !isId(emergencyId)) return null;
      if (asVolunteer && !canRespond(user)) return null;
      const assigned = { responders: { $elemMatch: { userId: user.id, status: "ACCEPTED" } } };
      const incident = await Emergency.findOne({
        ...(emergencyId ? { _id: emergencyId } : {}),
        status: { $in: OPEN },
        ...(asVolunteer ? assigned : { $or: [{ userId: user.id }, ...(canRespond(user) ? [assigned] : [])] }),
      });
      if (incident) {
        socket.join(incidentRoom(incident.id));
      }
      return incident;
    }

    handle("sync-emergency", async () => {
      const incident = await Emergency.findOne({ userId: user.id, status: { $in: OPEN } });
      if (incident) {
        socket.join(incidentRoom(incident.id));
      }
      return { success: true, incident: incident ? await snapshot(incident) : null };
    });

    handle("resume-emergency", async ({ emergencyId, asVolunteer }) => {
      const incident = await joinActiveIncident(emergencyId, asVolunteer);
      return { success: true, incident: incident ? await snapshot(incident) : null };
    });

    socket.on("admin-online", async () => {
      if (user.role !== "admin") return;
      try {
        socket.join("admins");
        for (const volunteer of await listPresence()) socket.emit("admin-volunteer-online", volunteer);
        const incidents = await Emergency.find({ status: { $in: OPEN } });
        for (const incident of incidents) socket.emit("admin-new-alert", await snapshot(incident));
      } catch (error) {
        report(error);
      }
    });

    handle("sync-admin", async () => {
      if (user.role !== "admin") return { success: false, message: "Admin access required." };
      socket.join("admins");
      const incidents = await Emergency.find({ status: { $in: OPEN } }).sort({ createdAt: -1 });
      return { success: true, incidents: await Promise.all(incidents.map(snapshot)), volunteers: await listPresence() };
    });

    handle("volunteer-online", (data) => queuePresence(async () => {
      const location = coordinates(data);
      if (!canRespond(user) || !location) return { success: false, message: "A volunteer account and valid GPS location are required." };
      const version = ++presenceVersion;
      presenceWanted = true;
      const mission = await Emergency.findOne({
        status: { $in: OPEN },
        responders: { $elemMatch: { userId: user.id, status: "ACCEPTED" } },
      });
      if (!socket.connected || presenceVersion !== version) return { success: false, message: "Volunteer presence changed." };
      const volunteer = {
        ...location,
        name: typeof data.name === "string" && data.name.trim() ? data.name.trim().slice(0, 100) : user.name,
        socketId: socket.id,
        userId: user.id,
        isBusy: Boolean(mission),
        emergencyId: mission?.id || null,
      };
      await upsertPresence(volunteer);
      if (!socket.connected || presenceVersion !== version) {
        if (!socket.connected || !presenceWanted) await deletePresence(socket.id);
        return { success: false, message: "Volunteer presence changed." };
      }
      io.to("admins").emit("admin-volunteer-online", volunteer);
      if (mission) {
        socket.join(incidentRoom(mission.id));
        await updateMissionLease(user.id, new Date(Date.now() + MISSION_LEASE), mission.id);
        await broadcastResponders(mission.id);
      } else {
        const searching = await Emergency.find({ status: "SEARCHING" });
        await Promise.all(searching.map((incident) => notifyVolunteer(incident, volunteer, true)));
      }
      if (!socket.connected || presenceVersion !== version) return { success: false, message: "Volunteer presence changed." };
      const [active, pending] = await Promise.all([
        Emergency.findOne({
          status: { $in: OPEN },
          responders: { $elemMatch: { userId: user.id, status: "ACCEPTED" } },
        }),
        Emergency.find({
          status: "SEARCHING",
          responders: { $elemMatch: { userId: user.id, status: { $in: ["PENDING", "CANCELLED"] } } },
        }).sort({ createdAt: -1 }),
      ]);
      if (!socket.connected || presenceVersion !== version) return { success: false, message: "Volunteer presence changed." };
      const activeId = active?.id || null;
      if (volunteer.emergencyId !== activeId) {
        if (volunteer.emergencyId) socket.leave(incidentRoom(volunteer.emergencyId));
        volunteer.emergencyId = activeId;
        volunteer.isBusy = Boolean(active);
        await assignPresence({ socketId: socket.id }, activeId);
        if (active) {
          socket.join(incidentRoom(activeId));
          await updateMissionLease(user.id, new Date(Date.now() + MISSION_LEASE), activeId);
          await broadcastResponders(activeId);
        }
        io.to("admins").emit("admin-volunteer-online", volunteer);
      }
      return {
        success: true,
        alerts: pending.filter((incident) => incident.id !== activeId).map((incident) => alertOf(incident, volunteer)),
        mission: active ? await snapshot(active) : null,
      };
    }));

    async function offline(immediate = false) {
      presenceVersion += 1;
      presenceWanted = false;
      const [volunteer] = await readPresence({ socketId: socket.id });
      await deletePresence(socket.id);
      io.to("admins").emit("admin-volunteer-offline", { socketId: socket.id });
      if (volunteer?.emergencyId) {
        socket.leave(incidentRoom(volunteer.emergencyId));
        await broadcastResponders(volunteer.emergencyId);
      }
      if (canRespond(user) && !(await listPresence({ userId: user.id })).length) {
        const due = new Date(Date.now() + (immediate ? 0 : SEARCH_INTERVAL));
        await updateMissionLease(user.id, due, undefined, true);
        if (immediate) await removeAssignment(user.id, due);
      }
    }

    handle("volunteer-offline", async () => {
      if (!canRespond(user)) return { success: false };
      await queuePresence(() => offline(true));
      return { success: true };
    });
    socket.on("disconnect", () => {
      if (stopping) return;
      disconnecting.add(socket.id);
      queuePresence(() => offline()).catch(report).finally(() => disconnecting.delete(socket.id));
      Emergency.updateMany({ publisherSocketId: socket.id }, {
        $unset: { publisherSocketId: "", publisherExpiresAt: "" },
      }, { timestamps: false }).catch(report);
    });

    handle("volunteer-alert-received", async ({ emergencyId }) => {
      if (!canRespond(user) || !isId(emergencyId)) return { success: false };
      const delivered = await Emergency.findOneAndUpdate({
        _id: emergencyId, status: "SEARCHING",
        responders: { $elemMatch: { userId: user.id, $or: [{ deliveredAt: null }, { needsDelivery: true }] } },
      }, {
        $set: { "responders.$.deliveredAt": new Date() },
        $unset: { "responders.$.needsDelivery": "" },
      }, { returnDocument: "after" });
      if (delivered) await broadcastDispatch(delivered);
      return { success: Boolean(delivered || await Emergency.exists({ _id: emergencyId, "responders.userId": user.id })) };
    });

    handle("sos-alert", async (data) => {
      const location = coordinates(data);
      if (!location) return { success: false, message: "A valid GPS location is required." };
      let incident = await Emergency.findOne({ userId: user.id, status: { $in: OPEN } });
      let created = false;
      if (!incident) {
        const result = await Emergency.findOneAndUpdate(
          { activeKey: user.id },
          { $setOnInsert: {
            userId: user.id, ...location, status: "SEARCHING", currentRadius: 5,
            nextSearchAt: new Date(Date.now() + SEARCH_INTERVAL), nextDispatchAt: new Date(),
            publisherSocketId: socket.id, publisherExpiresAt: new Date(Date.now() + LOCATION_HANDOFF_INTERVAL),
          } },
          { returnDocument: "after", upsert: true, includeResultMetadata: true },
        );
        incident = result.value;
        created = !result.lastErrorObject.updatedExisting;
      }

      socket.join(incidentRoom(incident.id));
      const state = await snapshot(incident);
      if (created) {
        io.in(userRoom(user.id)).socketsJoin(incidentRoom(incident.id));
        io.to(userRoom(user.id)).emit("owner-incident-started", state);
        socket.emit("alert-confirmed", state);
        io.to("admins").emit("admin-new-alert", state);
      } else {
        socket.emit("existing-emergency-restored", state);
      }
      queueDispatch(incident.id, true);
      return { success: true, incident: state };
    });

    handle("volunteer-responding", async (data) => {
      const [volunteer] = await listPresence({ socketId: socket.id });
      const location = coordinates(data);
      const reject = (message) => {
        socket.emit("emergency-error", { message });
        return { success: false, message };
      };
      if (!canRespond(user) || !volunteer || !location || !isId(data.emergencyId)) {
        return reject("Go online with a valid location before accepting an alert.");
      }
      try {
        let mission = await Emergency.findOne({
          status: { $in: OPEN },
          responders: { $elemMatch: { userId: user.id, status: "ACCEPTED" } },
        });
        if (mission && mission.id !== data.emergencyId) return reject("You already have an active mission.");
        let incident = mission;
        if (!incident) {
          const userId = new mongoose.Types.ObjectId(user.id);
          const accepted = { $size: { $filter: {
            input: "$responders", as: "responder", cond: { $eq: ["$$responder.status", "ACCEPTED"] },
          } } };
          incident = await Emergency.findOneAndUpdate({
            _id: data.emergencyId,
            status: "SEARCHING",
            userId: { $ne: userId },
            responders: { $elemMatch: { userId, status: { $in: ["PENDING", "CANCELLED"] } } },
            $expr: { $lt: [accepted, MAX_RESPONDERS] },
          }, [{ $set: {
            status: { $cond: [{ $gte: [accepted, MAX_RESPONDERS - 1] }, "ACTIVE", "SEARCHING"] },
            acceptedVolunteerIds: { $setUnion: [{ $ifNull: ["$acceptedVolunteerIds", []] }, [userId]] },
            responders: { $map: {
              input: "$responders",
              as: "responder",
              in: { $cond: [
                { $eq: ["$$responder.userId", userId] },
                { $mergeObjects: ["$$responder", { status: "ACCEPTED", respondedAt: new Date(), leaseUntil: new Date(Date.now() + MISSION_LEASE) }] },
                "$$responder",
              ] },
            } },
          } }], { returnDocument: "after", updatePipeline: true });
          if (!incident) {
            mission = await Emergency.findOne({
              _id: data.emergencyId, status: { $in: OPEN },
              responders: { $elemMatch: { userId, status: "ACCEPTED" } },
            });
            incident = mission;
          }
        }
        if (!incident) return reject("This alert is closed, full, or no longer assigned to you.");

        const connections = await listPresence({ userId: user.id });
        if (!connections.length) {
          return reject("Volunteer presence changed. Reconnect to check your assignment.");
        }
        if (!mission) {
          User.updateOne({ _id: user.id }, { $set: { volunteerAvailability: "BUSY" } }).catch(report);
        }
        await assignPresence({ userId: user.id }, incident.id);
        await setPresenceLocation(socket.id, location);
        for (const presence of connections) {
          presence.isBusy = true;
          presence.emergencyId = incident.id;
          io.in(presence.socketId).socketsJoin(incidentRoom(incident.id));
          io.to("admins").emit("admin-volunteer-online", presence);
        }
        Object.assign(volunteer, location);
        if (incident.status === "ACTIVE") {
          const pending = incident.responders.filter((item) => ["PENDING", "CANCELLED"].includes(item.status));
          if (pending.length) {
            io.to(pending.map((item) => userRoom(item.userId))).emit("alert-unavailable", { emergencyId: incident.id });
          }
        }
        if (!mission) {
          const notice = {
            emergencyId: incident.id, volunteerName: volunteer.name, volunteerUserId: user.id,
            volunteerSocketId: socket.id, ...location,
          };
          io.to([incidentRoom(incident.id), "admins"]).emit("volunteer-accepted", notice);
          const assignment = await snapshot(incident);
          io.to(connections.map((presence) => presence.socketId)).emit("volunteer-mission", assignment);
          await broadcastResponders(incident.id);
          await broadcastDispatch(incident);
        }
        return { success: true, mission: await snapshot(incident) };
      } catch (error) {
        if (error.code === 11000) return reject("You already have an active mission.");
        throw error;
      }
    });

    handle("victim-location-update", async (data) => {
      const location = coordinates(data);
      if (!location || !isId(data.emergencyId) || !socket.rooms.has(incidentRoom(data.emergencyId))) return;
      const id = data.emergencyId;
      const now = new Date();
      const incident = await Emergency.findOneAndUpdate({
        _id: id, userId: user.id, status: { $in: OPEN },
        $or: [{ publisherSocketId: socket.id }, { publisherExpiresAt: null }, { publisherExpiresAt: { $lte: now } }],
      }, { $set: {
        ...location, publisherSocketId: socket.id, publisherExpiresAt: new Date(+now + LOCATION_HANDOFF_INTERVAL),
      } }, { returnDocument: "after", timestamps: false });
      if (!incident || !socket.connected || !socket.rooms.has(incidentRoom(id))) return;
      socket.to(incidentRoom(id)).emit("victim-location-update", { ...location, emergencyId: id });
      await broadcastIncident(incident);
    });

    handle("volunteer-location-update", async (data) => {
      const location = coordinates(data);
      if (!location || !canRespond(user)) return;
      const volunteer = await setPresenceLocation(socket.id, location);
      if (!volunteer) {
        if (presenceWanted) socket.emit("volunteer-presence-expired");
        return;
      }
      io.to("admins").emit("admin-volunteer-online", volunteer);
      const id = volunteer.emergencyId;
      if (!id || id !== data.emergencyId || !socket.rooms.has(incidentRoom(id))) return;
      await updateMissionLease(user.id, new Date(Date.now() + MISSION_LEASE), id);
      socket.to(incidentRoom(id)).emit("volunteer-location-update", {
        ...location, emergencyId: id, volunteerSocketId: socket.id, volunteerUserId: user.id,
      });
    });

    handle("sos-transcript-chunk", async (data) => {
      const text = typeof data.text === "string" ? data.text.trim().slice(0, 2000) : "";
      if (!text || !isId(data.emergencyId) || !socket.rooms.has(incidentRoom(data.emergencyId))) return;
      const query = { _id: data.emergencyId, userId: user.id, status: { $in: OPEN } };
      async function publish({ severity, source, result, keywordHit = false }) {
        const proposedRank = SEVERITY_LEVELS.indexOf(severity);
        const current = safetyEnabled
          ? await Emergency.findOneAndUpdate(query, { $max: { severityRank: proposedRank } }, {
            returnDocument: "after", timestamps: false,
          }).select("responders severityRank")
          : await Emergency.findOne(query).select("responders");
        if (!current) return -1;
        const effectiveRank = safetyEnabled ? current.severityRank : proposedRank;
        if (effectiveRank > proposedRank) {
          source = "incident_peak";
          result = null;
        }
        const summary = {
          severity: SEVERITY_LEVELS[effectiveRank], emergencyId: data.emergencyId, victimSocketId: user.id,
          emotion: result?.emotion || "unclassified", intensity: result?.intensity ?? null,
          severity_score: result?.severity_score ?? null, confidence_profile: result?.confidence_profile,
          keyword_triggered: keywordHit, time: new Date().toISOString(),
          ...(safetyEnabled ? { severity_source: source } : {}),
            ...(result?.model ? { severity_model: result.model, severity_model_revision: result.model_revision } : {}),
        };
        io.to([incidentRoom(data.emergencyId), "admins"]).emit("sos-severity-update", { ...summary, text });
        const pending = current.responders.filter((item) => item.status === "PENDING");
        if (pending.length) {
          io.to(pending.map((item) => userRoom(item.userId))).except("admins").emit("sos-severity-update", summary);
        }
        return effectiveRank;
      }

      const safety = safetyEnabled ? evaluateEmergencySafety(text) : null;
      if (safety?.contextOnly) {
        await publish({ severity: "low", source: "context" });
        return;
      }
      let floorRank = -1;
      if (safety?.floor) {
        // Protect explicit danger before asking the optional model.
        floorRank = await publish({ severity: safety.floor, source: "safety_floor" });
        if (floorRank < 0 || floorRank === SEVERITY_LEVELS.length - 1) return;
      } else if (!await Emergency.exists(query)) {
        return;
      }

      let result;
      try {
        result = await classifyTranscript(text, classifyWithRelay);
      } catch (error) {
        if (!safetyEnabled) throw error;
        report(error);
      }
      const keywordHit = !result && DISTRESS_KEYWORDS.some((word) => text.toLowerCase().includes(word));
      const candidate = resolveTranscriptCandidate(result, keywordHit, safety);
      if (SEVERITY_LEVELS.indexOf(candidate.severity) <= floorRank) return;
      await publish(candidate);
    });

    handle("emergency-ended", async () => ({
      success: false,
      message: "Use account password verification to end this emergency.",
    }));
  });

  return {
    resolveEmergency,
    async restoreSearches() {
      const now = new Date();
      await Promise.all([
        Emergency.updateMany({ status: "SEARCHING", nextDispatchAt: null }, [{
          $set: { nextDispatchAt: now, nextSearchAt: { $ifNull: ["$nextSearchAt", now] } },
        }], { timestamps: false, updatePipeline: true }),
        Emergency.updateMany({
          status: { $in: OPEN }, responders: { $elemMatch: { status: "ACCEPTED", leaseUntil: null } },
        }, { $set: { "responders.$[responder].leaseUntil": new Date(+now + MISSION_LEASE) } }, {
          arrayFilters: [{ "responder.status": "ACCEPTED", "responder.leaseUntil": null }], timestamps: false,
        }),
      ]);
      await tick();
      if (!worker && !stopping) {
        worker = setInterval(() => tick().catch(report), 1000);
        worker.unref();
      }
    },
    stop() {
      stopping = true;
      clearInterval(worker);
      immediateDispatches.clear();
      scheduledDispatches.clear();
    },
  };
}

module.exports = registerRealtime;
