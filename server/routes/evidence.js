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
const Evidence = require("../models/Evidence");
const { protect } = require("../middleware/auth");

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  message: { success: false, message: "Too many evidence uploads, please try again later." },
});

function getBucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "evidence_videos" });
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

    const { lat, lon } = req.body;
    const evidence = new Evidence({
      user: req.user._id,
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
    const filter = req.user.role === "admin" ? {} : { user: req.user._id };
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

// ===== STREAM VIDEO FILE (GET /api/evidence/:id/file) =====
// Supports HTTP Range requests so the video player can seek
router.get("/:id/file", protect, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: "Invalid ID" });
    }

    const item = await Evidence.findById(req.params.id).select("-video");
    if (!item) return res.status(404).json({ success: false, message: "Not found" });

    const isOwner = item.user && item.user.toString() === req.user._id.toString();
    if (req.user.role !== "admin" && !isOwner) {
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
    });
    const ranges = req.headers.range ? req.range(fileSize) : null;
    if (ranges && (!Array.isArray(ranges) || ranges.type !== "bytes" || ranges.length !== 1)) {
      return res.status(416).set("Content-Range", `bytes */${fileSize}`).end();
    }
    const start = ranges?.[0].start ?? 0;
    const end = ranges ? ranges[0].end + 1 : fileSize;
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

    const isOwner = item.user && item.user.toString() === req.user._id.toString();
    if (req.user.role !== "admin" && !isOwner) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    if (item.fileId) {
      const bucket = getBucket();
      if (await bucket.find({ _id: item.fileId }).hasNext()) await bucket.delete(item.fileId);
    }

    await item.deleteOne();
    res.json({ success: true, message: "Evidence deleted" });
  } catch (err) {
    console.error("Evidence delete error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;
