// server/db.js
const mongoose = require("mongoose");

const STAGING_DB = "safecircle_staging";

function stagingDatabaseUri() {
  const value = process.env.STAGING_MONGO_URI;
  try {
    const uri = new URL(value);
    if (["mongodb:", "mongodb+srv:"].includes(uri.protocol) && uri.pathname === `/${STAGING_DB}`) return value;
  } catch {
    // Report the configuration problem without logging the connection string.
  }
  throw new Error(`STAGING_MONGO_URI must select the ${STAGING_DB} database.`);
}

const connectDB = async () => {
  const staging = process.env.SAFECIRCLE_STAGING === "true";
  const uri = staging ? stagingDatabaseUri() : process.env.MONGO_URI;
  try {
    // Fix 1C: Strict TLS certificate verification is enabled by default for production.
    // Only allow invalid certs if explicitly opted-in via local .env (e.g. Windows
    // antivirus/proxy TLS inspection during local dev — never set this in production).
    const options = {
      serverSelectionTimeoutMS: 5000,
    };
    if (!staging && process.env.MONGO_ALLOW_INVALID_CERTS === "true") {
      options.tlsAllowInvalidCertificates = true;
    }

    await mongoose.connect(uri, options);

    console.log("✅ MongoDB connected successfully");
  } catch (err) {
    console.error("❌ MongoDB connection failed:", staging ? err.name : err.message);
    process.exit(1);
  }
};

module.exports = connectDB;
module.exports.stagingDatabaseUri = stagingDatabaseUri;
