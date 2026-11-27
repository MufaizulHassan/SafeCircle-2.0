// server/db.js
const mongoose = require("mongoose");

const connectDB = async () => {
  try {
    // Fix 1C: Strict TLS certificate verification is enabled by default for production.
    // Only allow invalid certs if explicitly opted-in via local .env (e.g. Windows
    // antivirus/proxy TLS inspection during local dev — never set this in production).
    const options = {
      serverSelectionTimeoutMS: 5000,
    };
    if (process.env.MONGO_ALLOW_INVALID_CERTS === "true") {
      options.tlsAllowInvalidCertificates = true;
    }

    await mongoose.connect(process.env.MONGO_URI, options);

    console.log("✅ MongoDB connected successfully");
  } catch (err) {
    console.error("❌ MongoDB connection failed:", err.message);
    process.exit(1);
  }
};

module.exports = connectDB;
