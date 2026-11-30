// server/routes/system.js
const express = require("express");
const crypto = require("crypto");
const { matchesPassword } = require("../services/passwords");
const rateLimit = require("express-rate-limit");
const mongoose = require("mongoose");
const router = express.Router();
const User = require("../models/User");
const { protect, requireRole } = require("../middleware/auth");

// The real password lives only in .env on the server.
// Client sends a guess and gets true/false.
// Uses timing-safe comparison to prevent timing attacks.
const stopLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  message: { success: false, message: "Too many attempts. Please try again later." },
});

router.post("/verify-stop-password", protect, stopLimiter, (req, res) => {
  const { password } = req.body || {};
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

  res.status(valid ? 200 : 403).json({
    success: true,
    valid
  });
});

async function resolve(req, res, ownerId) {
  if (!mongoose.isObjectIdOrHexString(req.params.id)) {
    return res.status(400).json({ success: false, message: "Invalid emergency ID" });
  }
  const completed = await req.app.get("resolveEmergency")(req.params.id, ownerId);
  if (!completed) return res.status(404).json({ success: false, message: "Emergency not found" });
  res.json({ success: true, message: "Emergency marked as completed" });
}

router.post("/emergency/:id/end", protect, stopLimiter, async (req, res) => {
  const { password } = req.body || {};
  if (typeof password !== "string" || !password || password.length > 1024) {
    return res.status(400).json({ success: false, message: "Enter your account password." });
  }
  const user = await User.findById(req.user.id).select("+password");
  if (!user || !await matchesPassword(password, user.password)) {
    return res.status(403).json({ success: false, message: "Incorrect password. The emergency stays active." });
  }
  return resolve(req, res, req.user.id);
});

router.patch("/emergency/:id/resolve", protect, requireRole("admin"), async (req, res) => {
  return resolve(req, res);
});

module.exports = router;
