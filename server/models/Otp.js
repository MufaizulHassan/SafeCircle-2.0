// server/models/Otp.js
// Stores OTPs in MongoDB with a TTL index so they auto-expire after 10 minutes.
// This replaces the in-memory otpStore = {} which wiped on every Render restart.

const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const otpSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    lowercase: true,
    unique: true, // one pending OTP per email at a time
  },
  otpHash: {
    type: String,
    required: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
    expires: 600, // TTL: MongoDB auto-deletes this document after 600 seconds (10 min)
  },
});

// Save a new OTP for an email (overwrites any existing pending OTP)
otpSchema.statics.saveOtp = async function (email, plainOtp) {
  const salt = await bcrypt.genSalt(10);
  const otpHash = await bcrypt.hash(plainOtp, salt);
  // findOneAndUpdate with upsert replaces any existing record for this email
  await this.findOneAndUpdate(
    { email: email.toLowerCase() },
    { otpHash, createdAt: new Date() },
    { upsert: true, new: true }
  );
};

// Verify an OTP — returns true/false and deletes the record on success
otpSchema.statics.verifyOtp = async function (email, plainOtp) {
  const record = await this.findOne({ email: email.toLowerCase() });
  if (!record) return false;

  const isMatch = await bcrypt.compare(plainOtp, record.otpHash);
  if (isMatch) {
    await record.deleteOne(); // consumed — delete immediately
  }
  return isMatch;
};

module.exports = mongoose.model("Otp", otpSchema);
