require("dotenv").config({ quiet: true });
const mongoose = require("mongoose");
const connectDB = require("../db");
const User = require("../models/User");

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error("Usage: npm run admin:grant -- <account-email>");
  await connectDB();
  try {
    if (await User.exists({ email, role: "admin" })) {
      console.log("This account already has administrator access.");
      return;
    }
    const firstAdmin = !await User.exists({ role: "admin" });
    const contactProof = { email, emailVerifiedAt: { $type: "date" }, phoneVerifiedAt: { $type: "date" } };
    if (firstAdmin && !process.argv.includes("--verified-in-person")) {
      throw new Error("For the first administrator, check the applicant's original photo ID in person and rerun with --verified-in-person.");
    }
    const candidate = firstAdmin ? contactProof : {
      ...contactProof,
      "identityReview.reviewedAt": { $type: "date" },
      $expr: { $eq: ["$identityReview.applicationAt", "$volunteerApplication.submittedAt"] },
    };
    const user = await User.findOneAndUpdate(candidate, {
      $set: { role: "admin", volunteerStatus: "approved" },
    }, { returnDocument: "after" }).select("_id");
    if (!user) throw new Error("The account must complete contact verification and applicable identity review before receiving administrator access.");
    console.log("Admin access granted. Sign in again to use the admin dashboard.");
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error.name === "MongoServerError" ? "The administrator update could not be saved." : error.message);
  process.exitCode = 1;
});
