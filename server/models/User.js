// server/models/User.js
const mongoose = require("mongoose");

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true
  },
  phone: {
    type: String,
    required: true
  },
  verifiedPhone: { type: String, select: false },
  phoneVerifiedAt: Date,
  emailVerifiedAt: Date,
  termsAcceptedAt: Date,
  termsVersion: String,
  sessionVersion: { type: Number, default: 0 },
  identityReview: {
    reviewedAt: Date,
    reviewer: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    applicationAt: Date,
  },
  password: {
    type: String,
    required: true,
    select: false,
  },
  trustedContacts: [
    {
      name: String,
      phone: String
    }
  ],
  role: {
    type: String,
    enum: ["user", "volunteer", "admin"],
    default: "user"
  },
  volunteerApplication: {
    fullName: String,
    city: String,
    age: Number,
    availability: String,
    transport: String,
    languages: String,
    note: String,
    emergencyContactName: String,
    emergencyContactPhone: String,
    submittedAt: Date,
  },
  volunteerStatus: {
    type: String,
    enum: ["none", "pending", "approved"],
    default: "none",
  },
  volunteerAvailability: {
    type: String,
    enum: ["AVAILABLE", "BUSY"],
    default: "AVAILABLE",
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// Legacy numbers stay untouched. Only ownership-verified, canonical numbers are indexed.
userSchema.index({ verifiedPhone: 1 }, {
  unique: true,
  partialFilterExpression: { verifiedPhone: { $type: "string" } },
});

module.exports = mongoose.model("User", userSchema);
