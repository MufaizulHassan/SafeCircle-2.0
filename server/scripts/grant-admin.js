require("dotenv").config({ quiet: true });
const mongoose = require("mongoose");
const connectDB = require("../db");
const User = require("../models/User");

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error("Usage: npm run admin:grant -- <account-email>");
  await connectDB();
  try {
    const user = await User.findOneAndUpdate({ email }, {
      role: "admin", volunteerStatus: "approved",
    }, { returnDocument: "after" }).select("_id");
    if (!user) throw new Error("Register the account before granting admin access.");
    console.log("Admin access granted. Sign in again to use the admin dashboard.");
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
