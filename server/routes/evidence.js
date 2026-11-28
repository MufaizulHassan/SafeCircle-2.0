// server/routes/evidence.js
// Phase 2: GridFS-backed evidence storage.
// Videos are stored as GridFS chunks in MongoDB — no 16MB BSON limit,
// no Base64 bloat, and streaming/seekable playback via Range requests.

const express = require("express");
const router = express.Router();
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const { pipeline } = require("node:stream/promises");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { randomUUID } = require("node:crypto");
const Evidence = require("../models/Evidence");
const Emergency = require("../models/Emergency");
const User = require("../models/User");
const { protect } = require("../middleware/auth");
const { evidenceBucket: getBucket, auditEvidence, purgeEvidence } = require("../services/evidence-storage");
const { router: recoveryUploads } = require("./evidence-uploads");

router.use("/uploads", recoveryUploads);

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  message: { success: false, message: "Too many evidence uploads, please try again later." },
});

const PLAYBACK_AUDIENCE = "safecircle-evidence";
const PLAYBACK_ISSUER = "safecircle";

function canAccess(item, user) {
  return user.role === "admin" || item.user?.toString() === user.id;
}

async function authorizePlayback(req, res, next) {
  if (req.headers.authorization) return protect(req, res, next);
  try {
    const playback = jwt.verify(req.query.playback, process.env.JWT_SECRET, {
      audience: PLAYBACK_AUDIENCE, issuer: PLAYBACK_ISSUER, algorithms: ["HS256"],
    });
    if (playback.file !== req.params.id || !mongoose.isObjectIdOrHexString(playback.sub)) {
      return res.status(403).json({ success: false, message: "Playback link is limited to one recording" });
    }
    req.user = await User.findById(playback.sub).select("role");
    if (!req.user) return res.sendStatus(401);
    req.playbackId = playback.jti;
    next();
  } catch {
    res.status(401).json({ success: false, message: "Playback link has expired or is invalid" });
  }
}

const gridStorage = {
  _handleFile(req, file, callback) {
    const bucket = getBucket();
    const extension = file.mimetype === "video/mp4" ? "mp4" : "webm";
    const filename = `evidence_${req.user.id}_${Date.now()}.${extension}`;
    const destination = bucket.openUploadStream(filename, {
      metadata: { userId: req.user._id, mimeType: file.mimetype },
    });
    const abort = () => file.stream.destroy(new Error("Upload disconnected"));
    req.once("aborted", abort);
    pipeline(file.stream, destination).then(() => {
      callback(null, { fileId: destination.id, size: destination.length });
    }, async (error) => {
      await bucket.delete(destination.id).catch(() => {});
      callback(error);
    }).finally(() => req.off("aborted", abort));
  },
  _removeFile(_req, file, callback) {
    getBucket().delete(file.fileId).then(() => callback(null), callback);
  },
};

const upload = multer({
  storage: gridStorage,
  limits: { fileSize: 200 * 1024 * 1024, files: 1, fields: 4 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("video/")) {
      cb(null, true);
    } else {
      cb(new Error("Only video files are allowed"), false);
    }
  },
});

function handleVideoUpload(req, res, next) {
  upload.single("video")(req, res, (err) => {
    if (err) {
      const status = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      return res.status(status).json({ success: false, message: err.message || "Invalid upload" });
    }
    next();
  });
}

// ===== UPLOAD EVIDENCE (POST /api/evidence) =====
router.post("/", protect, uploadLimiter, handleVideoUpload, async (req, res) => {
  try {
    if (!req.file?.size) {
      if (req.file) await getBucket().delete(req.file.fileId);
      return res.status(400).json({ success: false, message: "No video file provided" });
    }

    const { lat, lon, incidentId, complete } = req.body;
    if (incidentId !== undefined && (!mongoose.isObjectIdOrHexString(incidentId)
      || !await Emergency.exists({ _id: incidentId, userId: req.user._id }))) {
      await getBucket().delete(req.file.fileId);
      return res.status(404).json({ success: false, message: "Incident not found" });
    }
    const evidence = new Evidence({
      user: req.user._id,
      incident: incidentId,
      complete: complete !== "false",
      fileId: req.file.fileId,
      mimeType: req.file.mimetype,
      lat: lat && Number.isFinite(Number(lat)) ? Number(lat) : undefined,
      lon: lon && Number.isFinite(Number(lon)) ? Number(lon) : undefined,
    });

    await evidence.save();

    res.json({
      success: true,
      message: "Evidence uploaded successfully",
      evidenceId: evidence._id,
    });
  } catch (err) {
    if (req.file?.fileId) await getBucket().delete(req.file.fileId).catch(() => {});
    console.error("Evidence upload error:", err);
    res.status(500).json({ success: false, message: "Upload failed" });
  }
});

// ===== LIST EVIDENCE (GET /api/evidence) =====
router.get("/", protect, async (req, res) => {
  try {
    const filter = { deleteRequestedAt: null, ...(req.user.role === "admin" ? {} : { user: req.user._id }) };
    const evidence = await Evidence.find(filter)
      .select("-video")
      .populate("user", "name email")
      .sort({ recordedAt: -1 });

    res.json({ success: true, evidence });
  } catch (err) {
    console.error("Evidence list error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

router.post("/:id/playback", protect, async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.sendStatus(400);
  const item = await Evidence.findOne({ _id: req.params.id, deleteRequestedAt: null }).select("user incident");
  if (!item) return res.sendStatus(404);
  if (!canAccess(item, req.user)) return res.sendStatus(403);
  const playback = jwt.sign({ file: item.id }, process.env.JWT_SECRET, {
    audience: PLAYBACK_AUDIENCE, issuer: PLAYBACK_ISSUER,
    subject: req.user.id, jwtid: randomUUID(), expiresIn: "10m",
  });
  res.set("Cache-Control", "private, no-store");
  res.json({ success: true, path: `/api/evidence/${item.id}/file?playback=${encodeURIComponent(playback)}` });
});

// ===== STREAM VIDEO FILE (GET /api/evidence/:id/file) =====
// Supports HTTP Range requests so the video player can seek
router.get("/:id/file", authorizePlayback, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: "Invalid ID" });
    }

    const item = await Evidence.findOne({ _id: req.params.id, deleteRequestedAt: null }).select("-video");
    if (!item) return res.status(404).json({ success: false, message: "Not found" });

    if (!canAccess(item, req.user)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const bucket = getBucket();
    let fileSize;
    let video;
    if (item.fileId) {
      const file = await bucket.find({ _id: item.fileId }).next();
      fileSize = file?.length;
    } else {
      const legacy = await Evidence.collection.findOne(
        { _id: item._id },
        { projection: { video: 1 }, promoteBuffers: true },
      );
      video = legacy?.video;
      fileSize = video?.length;
    }
    if (!Number.isSafeInteger(fileSize)) {
      return res.status(404).json({ success: false, message: "Video file not found in storage" });
    }

    res.set({
      "Content-Type": item.mimeType || "video/webm",
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    if (req.query.download === "1") {
      const ext = item.mimeType?.match(/^video\/(mp4|ogg)/)?.[1] || "webm";
      res.attachment(`evidence-${item.id}.${ext}`);
      res.type(item.mimeType || "video/webm");
    }
    const ranges = req.headers.range ? req.range(fileSize) : null;
    if (ranges && (!Array.isArray(ranges) || ranges.type !== "bytes" || ranges.length !== 1)) {
      return res.status(416).set("Content-Range", `bytes */${fileSize}`).end();
    }
    const start = ranges?.[0].start ?? 0;
    const end = ranges ? ranges[0].end + 1 : fileSize;
    if (req.method !== "HEAD") {
      await auditEvidence(req.query.download === "1" ? "download" : "view", item, req.user._id, req.playbackId);
    }
    res.set("Content-Length", String(end - start));
    if (ranges) res.status(206).set("Content-Range", `bytes ${start}-${end - 1}/${fileSize}`);
    if (req.method === "HEAD") return res.end();
    if (video) return res.end(video.subarray(start, end));
    await pipeline(bucket.openDownloadStream(item.fileId, { start, end }), res);
  } catch (err) {
    if (!req.aborted && err.code !== "ERR_STREAM_PREMATURE_CLOSE") {
      console.error("Evidence stream error:", err.message);
    }
    if (!res.headersSent && !res.destroyed) {
      res.removeHeader("Content-Length");
      res.removeHeader("Content-Range");
      res.status(500).json({ success: false, message: "Stream error" });
    }
  }
});

// ===== DELETE EVIDENCE (DELETE /api/evidence/:id) =====
router.delete("/:id", protect, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: "Invalid ID" });
    }

    const item = await Evidence.findById(req.params.id).select("-video");
    if (!item) return res.status(404).json({ success: false, message: "Not found" });

    if (!canAccess(item, req.user)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const pending = await Evidence.findOneAndUpdate({ _id: item._id, deleteRequestedAt: null }, {
      $set: { deleteRequestedAt: new Date(), deleteRequestedBy: req.user._id },
    }, { returnDocument: "after" }).select("-video");
    if (pending) await purgeEvidence(pending);
    res.json({ success: true, message: "Evidence deleted" });
  } catch (err) {
    console.error("Evidence delete error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;
