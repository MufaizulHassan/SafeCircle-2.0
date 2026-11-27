// server/routes/evidence.js
// Phase 2: GridFS-backed evidence storage.
// Videos are stored as GridFS chunks in MongoDB — no 16MB BSON limit,
// no Base64 bloat, and streaming/seekable playback via Range requests.

const express = require("express");
const router = express.Router();
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const { GridFSBucket } = require("mongodb");
const mongoose = require("mongoose");
const Evidence = require("../models/Evidence");
const { protect } = require("../middleware/auth");

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  message: { success: false, message: "Too many evidence uploads, please try again later." },
});

// Multer: store upload in memory temporarily before streaming to GridFS
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 200 * 1024 * 1024 }, // 200 MB max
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
      return res.status(400).json({ success: false, message: err.message || "Invalid upload" });
    }
    next();
  });
}

function getBucket() {
  return new GridFSBucket(mongoose.connection.db, { bucketName: "evidence_videos" });
}

// ===== UPLOAD EVIDENCE (POST /api/evidence) =====
router.post("/", protect, uploadLimiter, handleVideoUpload, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: "No video file provided" });
    }

    const { lat, lon } = req.body;
    const bucket = getBucket();
    const mimeType = req.file.mimetype || "video/webm";
    const filename = `evidence_${req.user._id}_${Date.now()}.webm`;

    // Stream buffer into GridFS
    const uploadStream = bucket.openUploadStream(filename, {
      metadata: { userId: req.user._id, mimeType },
      contentType: mimeType,
    });

    uploadStream.end(req.file.buffer);

    await new Promise((resolve, reject) => {
      uploadStream.on("finish", resolve);
      uploadStream.on("error", reject);
    });

    const evidence = new Evidence({
      user: req.user._id,
      fileId: uploadStream.id,
      mimeType,
      lat: lat ? parseFloat(lat) : undefined,
      lon: lon ? parseFloat(lon) : undefined,
    });

    await evidence.save();

    res.json({
      success: true,
      message: "Evidence uploaded successfully",
      evidenceId: evidence._id,
    });
  } catch (err) {
    console.error("Evidence upload error:", err);
    res.status(500).json({ success: false, message: "Upload failed" });
  }
});

// ===== LIST EVIDENCE (GET /api/evidence) =====
router.get("/", protect, async (req, res) => {
  try {
    const filter = req.user.role === "admin" ? {} : { user: req.user._id };
    const evidence = await Evidence.find(filter)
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

    const item = await Evidence.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: "Not found" });

    const isOwner = item.user && item.user.toString() === req.user._id.toString();
    if (req.user.role !== "admin" && !isOwner) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    const bucket = getBucket();

    // Get file size from GridFS files collection
    const files = await bucket.find({ _id: item.fileId }).toArray();
    if (!files || files.length === 0) {
      return res.status(404).json({ success: false, message: "Video file not found in storage" });
    }

    const file = files[0];
    const fileSize = file.length;
    const mimeType = item.mimeType || "video/webm";

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      // Partial content — enables seeking in video player
      const parts = rangeHeader.replace(/bytes=/, "").split("-");
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      const chunkSize = end - start + 1;

      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunkSize,
        "Content-Type": mimeType,
      });

      bucket.openDownloadStream(item.fileId, { start, end: end + 1 }).pipe(res);
    } else {
      // Full file
      res.writeHead(200, {
        "Content-Length": fileSize,
        "Content-Type": mimeType,
        "Accept-Ranges": "bytes",
      });
      bucket.openDownloadStream(item.fileId).pipe(res);
    }
  } catch (err) {
    console.error("Evidence stream error:", err);
    if (!res.headersSent) {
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

    const item = await Evidence.findById(req.params.id);
    if (!item) return res.status(404).json({ success: false, message: "Not found" });

    const isOwner = item.user && item.user.toString() === req.user._id.toString();
    if (req.user.role !== "admin" && !isOwner) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }

    // Delete GridFS file first
    try {
      const bucket = getBucket();
      await bucket.delete(item.fileId);
    } catch (gridErr) {
      console.warn("GridFS delete warning (file may already be gone):", gridErr.message);
    }

    await item.deleteOne();
    res.json({ success: true, message: "Evidence deleted" });
  } catch (err) {
    console.error("Evidence delete error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;
