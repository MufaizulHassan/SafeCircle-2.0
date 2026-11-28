// server/models/Evidence.js
// Phase 2: Migrated from storing raw video Buffer (hits 16MB BSON limit)
// to storing a GridFS file ID reference. The actual video bytes live in
// MongoDB GridFS chunks — only the metadata lives here.
const mongoose = require("mongoose");

const evidenceSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    default: null,
  },
  // GridFS file ID — use this to stream the video via /api/evidence/:id/file
  fileId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true,
  },
  incident: { type: mongoose.Schema.Types.ObjectId, ref: "Emergency" },
  recordingId: String,
  complete: Boolean,
  deleteRequestedAt: Date,
  deleteRequestedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  mimeType: {
    type: String,
    default: "video/webm",
  },
  lat: Number,
  lon: Number,
  recordedAt: {
    type: Date,
    default: Date.now,
  },
});

evidenceSchema.index({ recordingId: 1 }, { sparse: true, unique: true });
evidenceSchema.index({ user: 1, recordedAt: -1 });
evidenceSchema.index({ deleteRequestedAt: 1, recordedAt: 1 });

module.exports = mongoose.model("Evidence", evidenceSchema);
