// server/models/Emergency.js
const mongoose = require("mongoose");

const responderSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  status: {
    type: String,
    enum: ["PENDING", "ACCEPTED", "REJECTED", "EXPIRED", "CANCELLED"],
    default: "PENDING",
  },
  notifiedAt: {
    type: Date,
    default: Date.now,
  },
  respondedAt: Date,
  deliveredAt: Date,
  nextDeliveryAt: Date,
  needsDelivery: Boolean,
  leaseUntil: Date,
});

const emergencySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    status: {
      type: String,
      enum: ["SEARCHING", "ACTIVE", "COMPLETED", "CANCELLED"],
      default: "SEARCHING",
    },
    lat: { type: Number, required: true },
    lon: { type: Number, required: true },

    // Every volunteer request for this emergency
    responders: [responderSchema],

    // Quick-lookup set of volunteer user IDs already contacted
    notifiedVolunteerIds: [{ type: mongoose.Schema.Types.ObjectId }],

    // Search state
    currentRadius: { type: Number, default: 5 },
    searchRound: { type: Number, default: 1 },
    nextSearchAt: Date,
    nextDispatchAt: Date,
    publisherSocketId: String,
    publisherExpiresAt: Date,
    acceptedVolunteerIds: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
    // Only open incidents created by the current server have this key.
    // Legacy incidents are still found by their owner and status.
    activeKey: String,
    // Highest published severity while the incident remains open.
    severityRank: { type: Number, min: 0, max: 3 },

    // Timestamps for terminal states
    completedAt: Date,
    cancelledAt: Date,
  },
  { timestamps: true }
);

// Fast lookup: find a user's active emergency
emergencySchema.index({ userId: 1, status: 1 });
emergencySchema.index({ activeKey: 1 }, { unique: true, sparse: true });
emergencySchema.index({ status: 1, currentRadius: 1, nextSearchAt: 1 });
emergencySchema.index({ status: 1, nextDispatchAt: 1 });
emergencySchema.index({ status: 1, "responders.leaseUntil": 1 });
emergencySchema.index({ publisherSocketId: 1 }, { sparse: true });
emergencySchema.index({ acceptedVolunteerIds: 1 }, {
  unique: true,
  partialFilterExpression: { status: { $in: ["SEARCHING", "ACTIVE"] }, acceptedVolunteerIds: { $type: "objectId" } },
});

// Phase 2: Auto-archive resolved emergencies after 90 days to protect Atlas free tier quota
emergencySchema.index({ completedAt: 1 }, { expireAfterSeconds: 7776000, partialFilterExpression: { status: { $in: ["COMPLETED", "CANCELLED"] } } });

module.exports = mongoose.model("Emergency", emergencySchema);
