const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const User = require("./models/User");
const Emergency = require("./models/Emergency");

const OPEN = ["SEARCHING", "ACTIVE"];
const SEARCH_INTERVAL = 30_000;
const LOCATION_HANDOFF_INTERVAL = 20_000;
const MAX_RADIUS = 25;
const MAX_RESPONDERS = 5;
const DISTRESS_KEYWORDS = [
  "help", "please", "scared", "fear", "danger", "run", "following", "hurry",
  "emergency", "stop", "leave me", "bachao", "darr", "madad", "chod", "ruk",
  "mat", "chhod", "bhago", "koi hai", "ayuda", "socorro", "au secours",
  "aidez", "por favor", "hilfe", "aiuto", "pomoc",
];
const SEVERITY_ORDER = { low: 0, medium: 1, high: 2, critical: 3 };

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

async function classifyTranscript(text) {
  try {
    const headers = { "Content-Type": "application/json" };
    if (process.env.NLP_SECRET) headers["x-nlp-secret"] = process.env.NLP_SECRET;
    const response = await fetch(process.env.NLP_SERVICE_URL || "http://localhost:8000/classify", {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(1500),
      body: JSON.stringify({ text }),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

function registerRealtime(io) {
  const volunteers = new Map();
  const searchTimers = new Map();
  const disconnectTimers = new Map();
  const accepting = new Set();
  const releasing = new Map();
  const locationPublishers = new Map();
  const locationWrites = new Map();
  let stopping = false;

  function connectedResponders(emergencyId) {
    const responders = [...volunteers.values()].filter((volunteer) => volunteer.emergencyId === emergencyId);
    return [...new Map(responders.map((volunteer) => [volunteer.userId, volunteer])).values()].map((volunteer) => ({
      volunteerUserId: volunteer.userId,
      volunteerSocketId: volunteer.socketId,
      volunteerName: volunteer.name,
      lat: volunteer.lat,
      lon: volunteer.lon,
    }));
  }

  function broadcastResponders(emergencyId) {
    io.to([incidentRoom(emergencyId), "admins"]).emit("incident-responders", {
      emergencyId,
      responders: connectedResponders(emergencyId),
    });
  }

  function snapshot(incident) {
    return {
      emergencyId: incident.id,
      victimSocketId: incident.userId.toString(),
      lat: incident.lat,
      lon: incident.lon,
      status: incident.status,
      notified: incident.notifiedVolunteerIds.length,
      time: incident.createdAt,
      responders: connectedResponders(incident.id),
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
    };
  }

  function broadcastIncident(incident) {
    io.to("admins").emit("admin-incident-updated", snapshot(incident));
  }

  function report(error) {
    console.error("Realtime operation failed:", error.name, error.code || "");
  }

  function cancelTimer(timers, id) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }

  function setTimer(timers, id, delay, action) {
    if (stopping || timers.has(id)) return;
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      action().catch(report);
    }, delay));
  }

  function scheduleSearch(incident) {
    if (incident.status !== "SEARCHING" || incident.currentRadius >= MAX_RADIUS) return;
    const delay = incident.nextSearchAt ? Math.max(0, incident.nextSearchAt - Date.now()) : SEARCH_INTERVAL;
    setTimer(searchTimers, incident.id, delay, async () => {
      try {
        const expanded = await Emergency.findOneAndUpdate(
          {
            _id: incident.id,
            status: "SEARCHING",
            currentRadius: incident.currentRadius,
            $or: [{ nextSearchAt: { $lte: new Date() } }, { nextSearchAt: null }],
          },
          {
            $inc: { currentRadius: 5, searchRound: 1 },
            $set: { nextSearchAt: new Date(Date.now() + SEARCH_INTERVAL) },
          },
          { returnDocument: "after" },
        );
        if (expanded) await search(expanded);
        else {
          const current = await Emergency.findById(incident.id);
          if (current) scheduleSearch(current);
        }
      } catch (error) {
        report(error);
        scheduleSearch({
          id: incident.id,
          status: incident.status,
          currentRadius: incident.currentRadius,
          nextSearchAt: new Date(Date.now() + SEARCH_INTERVAL),
        });
      }
    });
  }

  async function notifyVolunteer(incident, volunteer, replay = false) {
    if (volunteer.emergencyId || !volunteers.has(volunteer.socketId)) return;
    const distance = distanceKm(incident, volunteer);
    if (distance > incident.currentRadius) return;

    const result = await Emergency.findOneAndUpdate(
      { _id: incident.id, status: "SEARCHING", notifiedVolunteerIds: { $ne: volunteer.userId } },
      {
        $addToSet: { notifiedVolunteerIds: volunteer.userId },
        $push: { responders: { userId: volunteer.userId, status: "PENDING" } },
      },
      { returnDocument: "after" },
    );
    const updated = result || (replay && await Emergency.findOne({
      _id: incident.id,
      status: "SEARCHING",
      responders: { $elemMatch: { userId: volunteer.userId, status: { $in: ["PENDING", "CANCELLED"] } } },
    }));
    if (!updated || volunteers.get(volunteer.socketId) !== volunteer || volunteer.emergencyId) return;
    io.to(volunteer.socketId).emit("incoming-alert", alertOf(updated, volunteer));
    if (result && replay) broadcastIncident(result);
  }

  async function search(incident, replay = false) {
    scheduleSearch(incident);
    const available = [...new Map([...volunteers.values()].map((vol) => [vol.userId, vol])).values()];
    await Promise.all(available.map((volunteer) => notifyVolunteer(incident, volunteer, replay)));
    const current = await Emergency.findById(incident.id);
    if (current && OPEN.includes(current.status)) {
      io.to(incidentRoom(incident.id)).emit("alert-confirmed", {
        emergencyId: incident.id,
        notified: current.notifiedVolunteerIds.length,
      });
      broadcastIncident(current);
    }
  }

  async function resolveEmergency(id, userId) {
    const query = { _id: id, status: { $in: OPEN } };
    if (userId) query.userId = userId;
    const incident = await Emergency.findOneAndUpdate(query, {
      $set: { status: "COMPLETED", completedAt: new Date() },
      $unset: { activeKey: "", nextSearchAt: "" },
    }, { returnDocument: "after" });
    if (!incident) {
      const existing = await Emergency.exists({ _id: id, ...(userId ? { userId } : {}) });
      return Boolean(existing);
    }

    cancelTimer(searchTimers, id);
    locationPublishers.delete(id);
    const payload = { emergencyId: id, time: incident.completedAt.toISOString() };
    const recipients = [incidentRoom(id), userRoom(incident.userId), ...incident.notifiedVolunteerIds.map(userRoom)];
    io.to(recipients).emit("emergency-stopped", payload);
    io.to("admins").emit("admin-emergency-ended", payload);
    io.in(incidentRoom(id)).socketsLeave(incidentRoom(id));

    for (const volunteer of volunteers.values()) {
      if (volunteer.emergencyId !== id) continue;
      volunteer.emergencyId = null;
      volunteer.isBusy = false;
      io.to("admins").emit("admin-volunteer-online", volunteer);
    }
    const responders = incident.responders.filter((item) => item.status === "ACCEPTED");
    await User.updateMany({ _id: { $in: responders.map((item) => item.userId) } }, {
      $set: { volunteerAvailability: "AVAILABLE" },
    }).catch(report);
    return true;
  }

  function releaseMission(userId) {
    if (releasing.has(userId)) return releasing.get(userId);
    const release = removeAssignment(userId).finally(() => releasing.delete(userId));
    releasing.set(userId, release);
    return release;
  }

  async function removeAssignment(userId) {
    if ([...volunteers.values()].some((vol) => vol.userId === userId)) return;
    const incident = await Emergency.findOneAndUpdate({
      status: { $in: OPEN },
      responders: { $elemMatch: { userId, status: "ACCEPTED" } },
    }, {
      $set: { "responders.$.status": "CANCELLED", status: "SEARCHING" },
    }, { returnDocument: "after" });
    if (!incident) return;
    io.to(userRoom(userId)).emit("volunteer-mission-released", { emergencyId: incident.id });
    await User.updateOne({ _id: userId }, { $set: { volunteerAvailability: "AVAILABLE" } });
    await search(incident, true);
  }

  io.use(async (socket, next) => {
    try {
      const decoded = jwt.verify(socket.handshake.auth?.token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.id).select("name role");
      if (!user) return next(new Error("Authentication required"));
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
        scheduleSearch(incident);
      }
      return incident;
    }

    handle("sync-emergency", async () => {
      const incident = await Emergency.findOne({ userId: user.id, status: { $in: OPEN } });
      if (incident) {
        socket.join(incidentRoom(incident.id));
        scheduleSearch(incident);
      }
      return { success: true, incident: incident ? snapshot(incident) : null };
    });

    handle("resume-emergency", async ({ emergencyId, asVolunteer }) => {
      const incident = await joinActiveIncident(emergencyId, asVolunteer);
      return { success: true, incident: incident ? snapshot(incident) : null };
    });

    socket.on("admin-online", () => {
      if (user.role !== "admin") return;
      socket.join("admins");
      for (const volunteer of volunteers.values()) socket.emit("admin-volunteer-online", volunteer);
      Emergency.find({ status: { $in: OPEN } }).then((incidents) => {
        for (const incident of incidents) socket.emit("admin-new-alert", snapshot(incident));
      }).catch(report);
    });

    handle("sync-admin", async () => {
      if (user.role !== "admin") return { success: false, message: "Admin access required." };
      socket.join("admins");
      const incidents = await Emergency.find({ status: { $in: OPEN } }).sort({ createdAt: -1 });
      return { success: true, incidents: incidents.map(snapshot), volunteers: [...volunteers.values()] };
    });

    handle("volunteer-online", async (data) => {
      const location = coordinates(data);
      if (!canRespond(user) || !location) return { success: false, message: "A volunteer account and valid GPS location are required." };
      const version = ++presenceVersion;
      await releasing.get(user.id);
      const mission = await Emergency.findOne({
        status: { $in: OPEN },
        responders: { $elemMatch: { userId: user.id, status: "ACCEPTED" } },
      });
      if (!socket.connected || presenceVersion !== version) return { success: false, message: "Volunteer presence changed." };
      cancelTimer(disconnectTimers, user.id);
      const volunteer = {
        ...location,
        name: typeof data.name === "string" && data.name.trim() ? data.name.trim().slice(0, 100) : user.name,
        socketId: socket.id,
        userId: user.id,
        isBusy: Boolean(mission),
        emergencyId: mission?.id || null,
      };
      volunteers.set(socket.id, volunteer);
      io.to("admins").emit("admin-volunteer-online", volunteer);
      if (mission) {
        socket.join(incidentRoom(mission.id));
        scheduleSearch(mission);
        broadcastResponders(mission.id);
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
        if (active) {
          socket.join(incidentRoom(activeId));
          broadcastResponders(activeId);
        }
        io.to("admins").emit("admin-volunteer-online", volunteer);
      }
      return {
        success: true,
        alerts: pending.filter((incident) => incident.id !== activeId).map((incident) => alertOf(incident, volunteer)),
        mission: active ? snapshot(active) : null,
      };
    });

    function offline() {
      presenceVersion += 1;
      const volunteer = volunteers.get(socket.id);
      if (!volunteer) return;
      volunteers.delete(socket.id);
      io.to("admins").emit("admin-volunteer-offline", { socketId: socket.id });
      if (volunteer.emergencyId) {
        socket.leave(incidentRoom(volunteer.emergencyId));
        broadcastResponders(volunteer.emergencyId);
        setTimer(disconnectTimers, user.id, SEARCH_INTERVAL, () => releaseMission(user.id));
      }
    }

    handle("volunteer-offline", async () => {
      if (!canRespond(user)) return { success: false };
      offline();
      cancelTimer(disconnectTimers, user.id);
      await releaseMission(user.id);
      return { success: true };
    });
    socket.on("disconnect", offline);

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
            nextSearchAt: new Date(Date.now() + SEARCH_INTERVAL),
          } },
          { returnDocument: "after", upsert: true, includeResultMetadata: true },
        );
        incident = result.value;
        created = !result.lastErrorObject.updatedExisting;
      }

      const state = snapshot(incident);
      socket.join(incidentRoom(incident.id));
      if (created) {
        locationPublishers.set(incident.id, { socketId: socket.id, updatedAt: Date.now() });
        io.in(userRoom(user.id)).socketsJoin(incidentRoom(incident.id));
        io.to(userRoom(user.id)).emit("owner-incident-started", state);
        socket.emit("alert-confirmed", state);
        io.to("admins").emit("admin-new-alert", state);
      } else {
        socket.emit("existing-emergency-restored", state);
      }
      if (incident.status === "SEARCHING") search(incident).catch(report);
      return { success: true, incident: state };
    });

    handle("volunteer-responding", async (data) => {
      const volunteer = volunteers.get(socket.id);
      const location = coordinates(data);
      const reject = (message) => {
        socket.emit("emergency-error", { message });
        return { success: false, message };
      };
      if (!canRespond(user) || !volunteer || !location || !isId(data.emergencyId)) {
        return reject("Go online with a valid location before accepting an alert.");
      }
      if (accepting.has(user.id)) return reject("A response is already being processed.");
      accepting.add(user.id);
      try {
        const mission = await Emergency.findOne({
          status: { $in: OPEN },
          responders: { $elemMatch: { userId: user.id, status: "ACCEPTED" } },
        });
        if (mission && mission.id !== data.emergencyId) return reject("You already have an active mission.");
        let incident = mission;
        if (!incident) {
          if (volunteers.get(socket.id) !== volunteer) return reject("Volunteer presence changed.");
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
            responders: { $map: {
              input: "$responders",
              as: "responder",
              in: { $cond: [
                { $eq: ["$$responder.userId", userId] },
                { $mergeObjects: ["$$responder", { status: "ACCEPTED", respondedAt: new Date() }] },
                "$$responder",
              ] },
            } },
          } }], { returnDocument: "after", updatePipeline: true });
        }
        if (!incident) return reject("This alert is closed, full, or no longer assigned to you.");

        const connections = [...volunteers.values()].filter((item) => item.userId === user.id);
        if (!connections.length) {
          if (socket.connected) await releaseMission(user.id);
          else setTimer(disconnectTimers, user.id, SEARCH_INTERVAL, () => releaseMission(user.id));
          return reject("Volunteer presence changed. Reconnect to check your assignment.");
        }
        if (!mission) {
          User.updateOne({ _id: user.id }, { $set: { volunteerAvailability: "BUSY" } }).catch(report);
        }
        for (const presence of connections) {
          presence.isBusy = true;
          presence.emergencyId = incident.id;
          io.in(presence.socketId).socketsJoin(incidentRoom(incident.id));
          io.to("admins").emit("admin-volunteer-online", presence);
        }
        Object.assign(volunteer, location);
        if (incident.status === "ACTIVE") {
          cancelTimer(searchTimers, incident.id);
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
          const assignment = snapshot(incident);
          io.to(connections.map((presence) => presence.socketId)).emit("volunteer-mission", assignment);
          broadcastResponders(incident.id);
          broadcastIncident(incident);
        }
        return { success: true, mission: snapshot(incident) };
      } finally {
        accepting.delete(user.id);
      }
    });

    handle("victim-location-update", async (data) => {
      const location = coordinates(data);
      if (!location || !isId(data.emergencyId) || !socket.rooms.has(incidentRoom(data.emergencyId))) return;
      const id = data.emergencyId;
      const write = (locationWrites.get(id) || Promise.resolve()).catch(report).then(async () => {
        if (!socket.connected || !socket.rooms.has(incidentRoom(id))) return;
        const publisher = locationPublishers.get(id);
        if (publisher && publisher.socketId !== socket.id && io.sockets.sockets.has(publisher.socketId)
          && Date.now() - publisher.updatedAt < LOCATION_HANDOFF_INTERVAL) return;
        const incident = await Emergency.findOneAndUpdate(
          { _id: id, userId: user.id, status: { $in: OPEN } },
          { $set: location },
          { returnDocument: "after", timestamps: false },
        );
        if (!incident || !socket.rooms.has(incidentRoom(id))) return;
        locationPublishers.set(id, { socketId: socket.id, updatedAt: Date.now() });
        socket.to(incidentRoom(id)).emit("victim-location-update", { ...location, emergencyId: id });
        broadcastIncident(incident);
      });
      locationWrites.set(id, write);
      try {
        await write;
      } finally {
        if (locationWrites.get(id) === write) locationWrites.delete(id);
      }
    });

    handle("volunteer-location-update", async (data) => {
      const location = coordinates(data);
      const volunteer = volunteers.get(socket.id);
      if (!location || !canRespond(user) || !volunteer) return;
      if (!volunteer.emergencyId && !data.emergencyId) {
        Object.assign(volunteer, location);
        io.to("admins").emit("admin-volunteer-online", volunteer);
        return;
      }
      if (!volunteer.emergencyId || volunteer.emergencyId !== data.emergencyId) return;
      if (!socket.rooms.has(incidentRoom(data.emergencyId))) return;
      Object.assign(volunteer, location);
      io.to("admins").emit("admin-volunteer-online", volunteer);
      socket.to(incidentRoom(data.emergencyId)).emit("volunteer-location-update", {
        ...location, emergencyId: data.emergencyId, volunteerSocketId: socket.id, volunteerUserId: user.id,
      });
    });

    handle("sos-transcript-chunk", async (data) => {
      const text = typeof data.text === "string" ? data.text.trim().slice(0, 2000) : "";
      if (!text || !isId(data.emergencyId) || !socket.rooms.has(incidentRoom(data.emergencyId))) return;
      const query = { _id: data.emergencyId, userId: user.id, status: { $in: OPEN } };
      if (!await Emergency.exists(query)) return;
      const normalized = text.toLowerCase();
      const keywordHit = DISTRESS_KEYWORDS.some((word) => normalized.includes(word));
      const result = await classifyTranscript(text);
      const current = await Emergency.findOne(query).select("responders");
      if (!current) return;
      const keywordSeverity = keywordHit ? "high" : "low";
      const modelSeverity = Object.hasOwn(SEVERITY_ORDER, result?.severity) ? result.severity : "low";
      const severity = SEVERITY_ORDER[modelSeverity] >= SEVERITY_ORDER[keywordSeverity] ? modelSeverity : keywordSeverity;
      const summary = {
        severity, emergencyId: data.emergencyId, victimSocketId: user.id,
        emotion: result?.emotion || "unclassified", intensity: result?.intensity ?? null,
        severity_score: result?.severity_score ?? null, confidence_profile: result?.confidence_profile,
        keyword_triggered: keywordHit && severity !== modelSeverity, time: new Date().toISOString(),
      };
      io.to([incidentRoom(data.emergencyId), "admins"]).emit("sos-severity-update", { ...summary, text });
      const pending = current.responders.filter((item) => item.status === "PENDING");
      if (pending.length) {
        io.to(pending.map((item) => userRoom(item.userId))).except("admins").emit("sos-severity-update", summary);
      }
    });

    handle("emergency-ended", async () => ({
      success: false,
      message: "Use account password verification to end this emergency.",
    }));
  });

  return {
    resolveEmergency,
    async restoreSearches() {
      const incidents = await Emergency.find({ status: { $in: OPEN } });
      for (const incident of incidents) {
        for (const responder of incident.responders) {
          if (responder.status !== "ACCEPTED") continue;
          const userId = responder.userId.toString();
          if (![...volunteers.values()].some((volunteer) => volunteer.userId === userId)) {
            setTimer(disconnectTimers, userId, SEARCH_INTERVAL, () => releaseMission(userId));
          }
        }
      }
      await Promise.all(incidents.filter((incident) => incident.status === "SEARCHING").map((incident) => search(incident)));
    },
    stop() {
      stopping = true;
      for (const timer of [...searchTimers.values(), ...disconnectTimers.values()]) clearTimeout(timer);
      searchTimers.clear();
      disconnectTimers.clear();
    },
  };
}

module.exports = registerRealtime;
