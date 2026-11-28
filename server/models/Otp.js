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
  verifiedAt: Date,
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
    { $set: { otpHash, createdAt: new Date() }, $unset: { verifiedAt: "" } },
    { upsert: true, returnDocument: "after" }
  );
};

otpSchema.statics.verifyOtp = async function (email, plainOtp) {
  const cutoff = new Date(Date.now() - 600_000);
  const record = await this.findOne({ email, createdAt: { $gt: cutoff }, verifiedAt: { $exists: false } });
  if (!record) return false;

  if (!await bcrypt.compare(plainOtp, record.otpHash)) return false;
  const result = await this.updateOne({
    _id: record.id,
    otpHash: record.otpHash,
    createdAt: { $gt: new Date(Date.now() - 600_000) },
    verifiedAt: { $exists: false },
  }, { $set: { verifiedAt: new Date() } });
  return result.modifiedCount === 1;
};

otpSchema.statics.hasVerifiedEmail = function (email) {
  return this.exists({
    email,
    verifiedAt: { $exists: true },
    createdAt: { $gt: new Date(Date.now() - 600_000) },
  });
};

module.exports = mongoose.model("Otp", otpSchema);
