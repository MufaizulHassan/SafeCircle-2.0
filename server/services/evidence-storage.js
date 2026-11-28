const mongoose = require("mongoose");
const Evidence = require("../models/Evidence");

function evidenceBucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "evidence_videos" });
}

function deletedRecording(ownerId, recordingId) {
  return mongoose.connection.db.collection("evidence_tombstones").findOne({ _id: `${ownerId}:${recordingId}` });
}

async function removeEvidenceFile(fileId) {
  try {
    await evidenceBucket().delete(fileId);
  } catch (error) {
    if (!(error instanceof mongoose.mongo.MongoRuntimeError) || error.message !== `File not found for id ${fileId}`) throw error;
  }
}

function auditEvidence(action, item, actorId, playbackId) {
  const collection = mongoose.connection.db.collection("evidence_audit");
  const entry = {
    action,
    evidenceId: item._id,
    incidentId: item.incident || null,
    actorId,
    at: new Date(),
  };
  if (playbackId) {
    return collection.updateOne({ _id: `${action}:${playbackId}` }, { $setOnInsert: entry }, { upsert: true })
      .catch((error) => { if (error.code !== 11000) throw error; });
  }
  return collection.insertOne(entry);
}

async function purgeEvidence(item, reason = "deleted") {
  if (item.recordingId) {
    await mongoose.connection.db.collection("evidence_tombstones").updateOne({
      _id: `${item.user}:${item.recordingId}`,
    }, { $setOnInsert: { at: new Date() } }, { upsert: true });
  }
  if (item.fileId) await removeEvidenceFile(item.fileId);
  await auditEvidence(reason, item, item.deleteRequestedBy || null, item.id);
  await Evidence.deleteOne({ _id: item._id, deleteRequestedAt: item.deleteRequestedAt });
}

function startEvidenceCleanup(retentionDays) {
  const days = Number(retentionDays || 0);
  if (!Number.isSafeInteger(days) || days < 0 || days > 36500) {
    throw new Error("EVIDENCE_RETENTION_DAYS must be a whole number between 0 and 36500.");
  }
  let running = false;
  const sweep = async () => {
    if (running) return;
    running = true;
    try {
      if (days) {
        const cutoff = new Date(Date.now() - days * 86_400_000);
        const candidates = await Evidence.find({ deleteRequestedAt: null, recordedAt: { $lt: cutoff } })
          .sort({ recordedAt: 1 }).limit(100).select("_id");
        await Evidence.updateMany({ _id: { $in: candidates.map(({ _id }) => _id) }, deleteRequestedAt: null }, {
          $set: { deleteRequestedAt: new Date() },
        });
      }
      const pending = await Evidence.find({ deleteRequestedAt: { $type: "date" } })
        .sort({ deleteRequestedAt: 1 }).limit(100).select("-video");
      for (const item of pending) {
        await purgeEvidence(item, item.deleteRequestedBy ? "deleted" : "retention-deleted")
          .catch((error) => console.error("Evidence cleanup failed:", error.name));
      }
    } catch (error) {
      console.error("Evidence cleanup failed:", error.name);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(sweep, 60_000);
  timer.unref();
  sweep();
  return () => clearInterval(timer);
}

module.exports = { evidenceBucket, auditEvidence, deletedRecording, removeEvidenceFile, purgeEvidence, startEvidenceCleanup };
