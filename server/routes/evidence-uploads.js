const express = require("express");
const { createHash, randomUUID } = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const mongoose = require("mongoose");
const Emergency = require("../models/Emergency");
const Evidence = require("../models/Evidence");
const { protect } = require("../middleware/auth");
const { evidenceBucket, deletedRecording, removeEvidenceFile } = require("../services/evidence-storage");

const router = express.Router();
const PART_BYTES = 1024 * 1024;
const MAX_BYTES = 200 * PART_BYTES;
const STAGE_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const LEASE_MS = 5 * 60 * 1000;
const isRecordingId = (id) => typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const uploads = () => mongoose.connection.db.collection("evidence_uploads");
const parts = () => mongoose.connection.db.collection("evidence_upload_parts");
const expiry = () => new Date(Date.now() + STAGE_FOR_MS);
const fail = (res, code, message) => res.status(code).json({ success: false, message });

function existingEvidence(req) {
  return Evidence.findOne({ recordingId: req.params.id, user: req.user._id }).select("_id incident deleteRequestedAt");
}

function uploadFor(req) {
  return { _id: req.params.id, owner: req.user._id };
}

function sameManifest(upload, body) {
  return upload.incident.toString() === body.incidentId.toLowerCase() && upload.size === body.size
    && upload.mimeType === body.mimeType && upload.complete === body.complete;
}

router.use("/:id", protect, (req, res, next) => {
  if (!isRecordingId(req.params.id)) return fail(res, 400, "Invalid recording ID");
  next();
});

router.use("/:id", async (req, res, next) => {
  if (await deletedRecording(req.user._id, req.params.id)) return fail(res, 410, "This recording was removed from the server.");
  next();
});

router.put("/:id", async (req, res) => {
  const body = req.body || {};
  const { incidentId, size, mimeType, complete, lat, lon } = body;
  if (!mongoose.isObjectIdOrHexString(incidentId) || !Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES
    || typeof mimeType !== "string" || !/^video\/(webm|mp4|ogg)(?:;[\w\s=.,-]+)?$/i.test(mimeType)
    || typeof complete !== "boolean") {
    return fail(res, 400, "Invalid recording metadata or size");
  }
  const existing = await existingEvidence(req);
  if (existing?.deleteRequestedAt) return fail(res, 410, "This recording was removed from the server.");
  if (existing) return existing.incident?.toString() === incidentId.toLowerCase()
    ? res.json({ success: true, evidenceId: existing.id })
    : fail(res, 409, "Recording metadata changed");
  if (!await Emergency.exists({ _id: incidentId, userId: req.user._id })) {
    return fail(res, 404, "Incident not found");
  }
  const key = uploadFor(req);
  const count = Math.ceil(size / PART_BYTES);
  let upload;
  try {
    upload = await uploads().findOneAndUpdate(key, {
      $setOnInsert: {
        incident: new mongoose.Types.ObjectId(incidentId), size, count, mimeType, complete,
        ...(Number.isFinite(lat) && Math.abs(lat) <= 90 ? { lat } : {}),
        ...(Number.isFinite(lon) && Math.abs(lon) <= 180 ? { lon } : {}),
        recordedAt: new Date(), expiresAt: expiry(),
      },
    }, { upsert: true, returnDocument: "after" });
  } catch (err) {
    if (err.code !== 11000) throw err;
    upload = await uploads().findOne(key);
  }
  if (!upload || !sameManifest(upload, body)) return fail(res, 409, "Recording metadata changed");
  await uploads().updateOne(key, { $set: { expiresAt: expiry() } });
  const stored = await parts().find({ recordingId: req.params.id, owner: req.user._id }, {
    projection: { part: 1 },
  }).toArray();
  res.json({ success: true, received: stored.map((item) => item.part), partBytes: PART_BYTES });
});

router.put("/:id/parts/:part", express.raw({ type: "application/octet-stream", limit: PART_BYTES }), async (req, res) => {
  const upload = await uploads().findOne(uploadFor(req));
  if (!upload) return fail(res, 404, "Upload not found");
  const part = Number(req.params.part);
  const expectedLength = part === upload.count - 1 ? upload.size - part * PART_BYTES : PART_BYTES;
  if (!/^\d+$/.test(req.params.part) || !Number.isSafeInteger(part) || part >= upload.count
    || !Buffer.isBuffer(req.body) || req.body.length !== expectedLength) {
    return fail(res, 400, "Invalid recording part");
  }
  const key = { recordingId: req.params.id, owner: req.user._id, part };
  const hash = createHash("sha256").update(req.body).digest("hex");
  let stored;
  try {
    stored = await parts().findOneAndUpdate(key, {
      $setOnInsert: { hash, size: req.body.length, data: req.body },
      $set: { expiresAt: expiry() },
    }, { upsert: true, returnDocument: "after", projection: { hash: 1 } });
  } catch (err) {
    if (err.code !== 11000) throw err;
    stored = await parts().findOne(key, { projection: { hash: 1 } });
  }
  if (stored?.hash !== hash) return fail(res, 409, "Recording part does not match the saved copy");
  res.json({ success: true });
});

router.post("/:id/complete", async (req, res) => {
  const alreadySaved = await existingEvidence(req);
  if (alreadySaved?.deleteRequestedAt) return fail(res, 410, "This recording was removed from the server.");
  if (alreadySaved) return res.json({ success: true, evidenceId: alreadySaved.id });
  const key = uploadFor(req);
  const now = new Date();
  const lease = randomUUID();
  const fileId = new mongoose.Types.ObjectId();
  const upload = await uploads().findOneAndUpdate({
    ...key, $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
  }, { $set: { lease, leaseUntil: new Date(+now + LEASE_MS), assemblingFile: fileId, expiresAt: expiry() } });
  if (!upload) return await uploads().findOne(key)
    ? fail(res, 409, "Recording is being finalized. Retry shortly.")
    : fail(res, 404, "Upload not found");

  const partFilter = { recordingId: req.params.id, owner: req.user._id };
  const bucket = evidenceBucket();
  let finalized = false;
  try {
    if (upload.assemblingFile && !await Evidence.exists({ fileId: upload.assemblingFile })) {
      await removeEvidenceFile(upload.assemblingFile);
    }
    const stored = await parts().find(partFilter, { projection: { part: 1, size: 1 } }).sort({ part: 1 }).toArray();
    if (stored.length !== upload.count || stored.some(({ part }, index) => part !== index)
      || stored.reduce((sum, item) => sum + item.size, 0) !== upload.size) {
      return fail(res, 409, "Recording has missing parts. Retry the upload.");
    }
    const cursor = parts().find(partFilter, { projection: { data: 1 }, promoteBuffers: true }).sort({ part: 1 }).batchSize(4);
    let bytes = 0;
    async function* readParts() {
      try {
        for await (const item of cursor) {
          bytes += item.data.length;
          yield item.data;
        }
      } finally {
        await cursor.close();
      }
    }
    await pipeline(Readable.from(readParts()), bucket.openUploadStreamWithId(
      fileId, `evidence_${req.params.id}`,
      { metadata: { userId: req.user._id, incident: upload.incident, mimeType: upload.mimeType } },
    ));
    if (bytes !== upload.size || !await uploads().findOne({ ...key, lease, leaseUntil: { $gt: new Date() } })) {
      return fail(res, 409, "Recording upload expired. Retry the upload.");
    }
    const saved = await Evidence.create({
      user: req.user._id, incident: upload.incident, recordingId: req.params.id,
      fileId, mimeType: upload.mimeType, complete: upload.complete, recordedAt: upload.recordedAt,
      lat: upload.lat, lon: upload.lon,
    });
    finalized = true;
    await parts().deleteMany(partFilter).catch(() => {});
    await uploads().deleteOne({ ...key, lease }).catch(() => {});
    res.json({ success: true, evidenceId: saved.id });
  } finally {
    if (!finalized) {
      await removeEvidenceFile(fileId).catch(() => {});
      await uploads().updateOne({ ...key, lease }, { $unset: { lease: "", leaseUntil: "", assemblingFile: "" } });
    }
  }
});

async function initEvidenceUploads() {
  await Promise.all([
    uploads().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    parts().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    parts().createIndex({ recordingId: 1, owner: 1, part: 1 }, { unique: true }),
  ]);
}

module.exports = { router, initEvidenceUploads };
