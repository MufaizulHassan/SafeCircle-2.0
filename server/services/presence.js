const mongoose = require("mongoose");

const PRESENCE_MS = 45_000;
const collection = () => mongoose.connection.db.collection("volunteer_presence");
const live = (filter) => ({ ...filter, expiresAt: { $gt: new Date() } });
const expiry = () => new Date(Date.now() + PRESENCE_MS);

async function initPresence() {
  await Promise.all([
    collection().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    collection().createIndex({ userId: 1, expiresAt: 1 }),
    collection().createIndex({ emergencyId: 1, lat: 1, expiresAt: 1 }),
  ]);
}

async function upsertPresence(volunteer) {
  await collection().updateOne({ _id: volunteer.socketId }, {
    $set: { ...volunteer, expiresAt: expiry() },
  }, { upsert: true });
}

function listPresence(filter = {}) {
  return collection().find(live(filter), { projection: { _id: 0, expiresAt: 0 } }).toArray();
}

function deletePresence(socketId) {
  return collection().deleteOne({ _id: socketId });
}

function setPresenceLocation(socketId, location) {
  return collection().findOneAndUpdate({ _id: socketId }, {
    $set: { ...location, expiresAt: expiry() },
  }, { returnDocument: "after", projection: { _id: 0, expiresAt: 0 } });
}

function assignPresence(filter, emergencyId) {
  return collection().updateMany(live(filter), { $set: { emergencyId, isBusy: Boolean(emergencyId) } });
}

module.exports = { initPresence, upsertPresence, listPresence, deletePresence, setPresenceLocation, assignPresence, PRESENCE_MS };
