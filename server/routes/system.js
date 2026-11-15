// server/routes/system.js
const express = require("express");
const crypto = require("crypto");
const router = express.Router();
const Emergency = require("../models/Emergency");
const User = require("../models/User");
const { protect, requireRole } = require("../middleware/auth");

// The real password lives only in .env on the server.
// Client sends a guess and gets true/false.
// Uses timing-safe comparison to prevent timing attacks.
router.post("/verify-stop-password", (req, res) => {
  const { password } = req.body;
  const expected = process.env.EMERGENCY_STOP_PASSWORD || "";

  let valid = false;
  if (typeof password === "string" && password.length > 0 && expected.length > 0) {
    const pwBuf = Buffer.from(password);
    const expectedBuf = Buffer.from(expected);
    // timingSafeEqual requires equal-length buffers
    if (pwBuf.length === expectedBuf.length) {
      valid = crypto.timingSafeEqual(pwBuf, expectedBuf);
    }
  }

  res.json({
    success: true,
    valid
  });
});

// Admin resolve an emergency (MongoDB single source of truth)
router.patch("/emergency/:id/resolve", protect, requireRole("admin"), async (req, res) => {
  try {
    const emergency = await Emergency.findById(req.params.id);
    if (!emergency) {
      return res.status(404).json({ success: false, message: "Emergency not found" });
    }
    if (emergency.status === "COMPLETED" || emergency.status === "CANCELLED") {
      return res.json({ success: true, message: "Emergency already resolved" });
    }

    emergency.status = "COMPLETED";
    emergency.completedAt = new Date();

    for (const resp of emergency.responders) {
      if (resp.status === "ACCEPTED") {
        await User.findByIdAndUpdate(resp.userId, { volunteerAvailability: "AVAILABLE" });
      }
    }

    await emergency.save();

    const io = req.app.get("io");
    if (io) {
      const now = new Date().toISOString();
      io.to(`emergency_${emergency._id}`).emit("emergency-stopped", {
        time: now,
        emergencyId: emergency._id.toString()
      });
      io.to("admins").emit("admin-emergency-ended", {
        time: now,
        emergencyId: emergency._id.toString()
      });
      io.in(`emergency_${emergency._id}`).socketsLeave(`emergency_${emergency._id}`);
    }

    res.json({ success: true, message: "Emergency marked as completed" });
  } catch (err) {
    console.error("Admin resolve error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;