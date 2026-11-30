const router = require("express").Router();
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { protect, requireRole } = require("../middleware/auth");
const validate = require("../middleware/validate");
const {
  signupSchema, loginSchema, updateProfileSchema, changePasswordSchema,
  volunteerSchema, reviewSchema, roleSchema, passwordCheckSchema,
} = require("../middleware/schemas");
const { authAction, limit, requestSource, duplicateMessage, phoneInUse, verificationRoutes } = require("./verification");
const { VerificationError, takeProof } = require("../services/contact-verification");
const { hashPassword, matchesPassword, passwordStrengthError } = require("../services/passwords");
const {
  TERMS_VERSION, normalizeName, nameError, normalizeMobile, contactErrors,
} = require("../../safecircle-react/src/auth/rules.mjs");

router.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
router.use(verificationRoutes);

function publicUser(user) {
  const result = user.toObject();
  delete result.password;
  delete result.verifiedPhone;
  delete result.sessionVersion;
  if (result.volunteerApplication) delete result.volunteerApplication.idProof;
  return result;
}

function session(user) {
  const token = jwt.sign({ id: user.id, sv: user.sessionVersion || 0 }, process.env.JWT_SECRET, { expiresIn: "30d", algorithm: "HS256" });
  const { name, email, phone, role, volunteerStatus, phoneVerifiedAt, emailVerifiedAt, trustedContacts } = user;
  return { token, user: { id: user.id, name, email, phone, role, volunteerStatus, phoneVerifiedAt, emailVerifiedAt, trustedContacts } };
}

function normalizeContacts(contacts) {
  return contacts.map(({ name, phone }) => ({ name: normalizeName(name), phone: normalizeMobile(phone) }));
}

router.post("/signup", limit("signup", 12), validate(signupSchema), authAction(async (req, res) => {
  const { name, email, phone, password, trustedContacts, challengeId } = req.body;
  const proof = await takeProof(challengeId, null, email, phone);
  if (!proof) throw new VerificationError(403, "Verify your email and mobile before creating an account.");
  if (await User.exists({ email }) || await phoneInUse(phone)) throw new VerificationError(409, duplicateMessage);
  try {
    const user = await User.create({
      name, email, phone, verifiedPhone: phone, password: await hashPassword(password),
      trustedContacts: normalizeContacts(trustedContacts),
      emailVerifiedAt: proof.checks.email.verifiedAt, phoneVerifiedAt: proof.checks.sms.verifiedAt,
      termsVersion: TERMS_VERSION, termsAcceptedAt: new Date(),
    });
    res.status(201).json({ success: true, message: "Account created successfully", ...session(user) });
  } catch (error) {
    if (error.code === 11000) throw new VerificationError(409, duplicateMessage);
    throw error;
  }
}));

router.post("/login", limit("login-ip", 35), validate(loginSchema),
  limit("login-account-ip", 10, 15 * 60_000, (req) => `${requestSource(req)}:${req.body.email}`),
  authAction(async (req, res) => {
    const { email, password } = req.body;
    const user = await User.findOne({ email }).select("+password");
    if (!await matchesPassword(password, user?.password)) {
      throw new VerificationError(400, "Invalid email or password.");
    }
    res.json({ success: true, message: "Login successful", ...session(user) });
  }));

router.get("/profile", protect, (req, res) => res.json({ success: true, user: publicUser(req.user) }));

router.put("/update-profile", protect, validate(updateProfileSchema), authAction(async (req, res) => {
  const { name, phone, trustedContacts } = req.body;
  const user = req.user;
  if (phone !== undefined && phone !== user.phone && (!normalizeMobile(phone) || normalizeMobile(phone) !== normalizeMobile(user.phone))) {
    throw new VerificationError(403, "Verify the new mobile number before changing it.");
  }
  const update = {};
  if (name !== undefined && name !== user.name) {
    if (nameError(name)) throw new VerificationError(400, nameError(name));
    update.name = normalizeName(name);
  }
  if (trustedContacts !== undefined) {
    const stored = user.trustedContacts.map(({ name, phone }) => ({ name, phone }));
    if (JSON.stringify(stored) !== JSON.stringify(trustedContacts)) {
      const errors = contactErrors(trustedContacts, user.phone);
      if (Object.keys(errors).length) {
        return res.status(400).json({ success: false, message: Object.values(errors)[0],
          errors: Object.entries(errors).map(([field, message]) => ({ field, message })) });
      }
      update.trustedContacts = normalizeContacts(trustedContacts);
    }
  }
  const version = user.sessionVersion || 0;
  const changed = Object.keys(update).length
    ? await User.findOneAndUpdate({
        _id: user.id, phone: user.phone,
        ...(version ? { sessionVersion: version } : { $or: [{ sessionVersion: 0 }, { sessionVersion: { $exists: false } }] }),
      }, { $set: update }, { returnDocument: "after" })
    : user;
  if (!changed) throw new VerificationError(409, "Your session changed. Sign in again.");
  res.json({ success: true, message: "Profile updated successfully", ...session(changed) });
}));

router.put("/change-password", protect, limit("password-change", 8, 15 * 60_000, (req) => req.user.id),
  validate(changePasswordSchema), authAction(async (req, res) => {
    const { currentPassword, newPassword } = req.body;
    const user = await User.findById(req.user.id).select("+password");
    if (!user) throw new VerificationError(401, "Sign in again.");
    if (!await matchesPassword(currentPassword, user.password)) throw new VerificationError(400, "Current password is incorrect.");
    const weak = passwordStrengthError(newPassword, user);
    if (weak) throw new VerificationError(400, weak);
    if (newPassword === currentPassword) throw new VerificationError(400, "Choose a different password.");
    const changed = await User.findOneAndUpdate({ _id: user.id, password: user.password }, {
      $set: { password: await hashPassword(newPassword) }, $inc: { sessionVersion: 1 },
    }, { returnDocument: "after" });
    if (!changed) throw new VerificationError(409, "Your password has already changed. Sign in again.");
    req.app.get("io")?.in(`user:${user.id}`).disconnectSockets(true);
    res.json({ success: true, message: "Password changed successfully", ...session(changed) });
  }));

router.post("/verify-password", protect, limit("password-verification", 15, 15 * 60_000, (req) => req.user.id),
  validate(passwordCheckSchema), authAction(async (req, res) => {
    const user = await User.findById(req.user.id).select("+password");
    const valid = Boolean(user && await matchesPassword(req.body.password, user.password));
    res.json({ success: true, valid });
  }));

router.get("/users", protect, requireRole("admin"), authAction(async (_req, res) => {
  const users = await User.find().select("-password -volunteerApplication.idProof").sort({ createdAt: -1 });
  res.json({ success: true, users: users.map(publicUser) });
}));

function verifiedContacts(user) {
  return Boolean(user.emailVerifiedAt && user.phoneVerifiedAt);
}

async function confirmAdministrator(req) {
  const admin = await User.findById(req.user.id).select("+password");
  if (!req.body.currentPassword || admin?.role !== "admin" || admin.sessionVersion !== req.user.sessionVersion ||
      !await matchesPassword(req.body.currentPassword, admin.password)) {
    throw new VerificationError(403, "Confirm your administrator password to continue.");
  }
}

const adminLimit = limit("privileged-auth", 20, 15 * 60_000, (req) => req.user.id);
router.put("/users/:id/identity-review", protect, requireRole("admin"), adminLimit, validate(reviewSchema), authAction(async (req, res) => {
  if (!/^[a-f0-9]{24}$/i.test(req.params.id) || req.params.id === req.user.id) {
    throw new VerificationError(400, "Select another applicant for identity review.");
  }
  await confirmAdministrator(req);
  const target = await User.findOneAndUpdate({
    _id: req.params.id, role: "user", volunteerStatus: "pending", emailVerifiedAt: { $type: "date" },
    phoneVerifiedAt: { $type: "date" }, "volunteerApplication.submittedAt": { $type: "date" },
  }, [{
    $set: { identityReview: { reviewedAt: "$$NOW", reviewer: req.user._id, applicationAt: "$volunteerApplication.submittedAt" } },
  }], { returnDocument: "after", updatePipeline: true });
  if (!target) throw new VerificationError(409, "The applicant must submit an application and verify both contact channels first.");
  res.json({ success: true, user: publicUser(target) });
}));

router.put("/users/:id/role", protect, requireRole("admin"), adminLimit, validate(roleSchema), authAction(async (req, res) => {
  const { role } = req.body;
  if (!/^[a-f0-9]{24}$/i.test(req.params.id)) throw new VerificationError(404, "User not found.");
  const user = await User.findById(req.params.id);
  if (!user) throw new VerificationError(404, "User not found.");
  if (role === user.role) return res.json({ success: true, user: publicUser(user) });
  if (req.user.id === user.id) throw new VerificationError(403, "Ask another administrator to change your role.");
  await confirmAdministrator(req);
  const filter = { _id: user.id, role: user.role };
  if (role !== "user") {
    if (!verifiedContacts(user) || !user.identityReview?.reviewedAt ||
        +user.identityReview.applicationAt !== +user.volunteerApplication?.submittedAt) {
      throw new VerificationError(403, "Verify the applicant's contacts and record an in-person identity review first.");
    }
    Object.assign(filter, {
      emailVerifiedAt: user.emailVerifiedAt, phoneVerifiedAt: user.phoneVerifiedAt,
      "identityReview.reviewedAt": user.identityReview.reviewedAt,
      "volunteerApplication.submittedAt": user.volunteerApplication.submittedAt,
    });
  }
  const updated = await User.findOneAndUpdate(filter, {
    $set: { role, volunteerStatus: role === "user" ? "none" : "approved" },
    ...(role === "user" ? { $unset: { identityReview: "" } } : {}),
  }, { returnDocument: "after" });
  if (!updated) throw new VerificationError(409, "This account changed during review. Refresh and try again.");
  req.app.get("io")?.in(`user:${updated.id}`).disconnectSockets(true);
  res.json({ success: true, user: publicUser(updated) });
}));

router.post("/apply-volunteer", protect, limit("volunteer-apply", 8, 15 * 60_000, (req) => req.user.id),
  validate(volunteerSchema), authAction(async (req, res) => {
    const user = req.user;
    if (user.role !== "user") throw new VerificationError(409, "This account already has responder access.");
    if (!verifiedContacts(user)) throw new VerificationError(403, "Verify your account email and mobile before applying.");
    if (req.body.emergencyContactPhone === normalizeMobile(user.phone)) {
      throw new VerificationError(400, "Use a number other than your own for your emergency contact.");
    }
    if (user.volunteerStatus !== "pending") {
      const { agree, ...application } = req.body;
      const updated = await User.updateOne({
        _id: user.id, role: "user", volunteerStatus: { $ne: "pending" },
        emailVerifiedAt: user.emailVerifiedAt, phoneVerifiedAt: user.phoneVerifiedAt,
      }, {
        $set: { volunteerStatus: "pending", volunteerApplication: { ...application, submittedAt: new Date() } },
        $unset: { identityReview: "" },
      });
      if (!updated.matchedCount) {
        const current = await User.exists({ _id: user.id, volunteerStatus: "pending" });
        if (!current) throw new VerificationError(409, "Your account changed. Refresh and try again.");
      }
    }
    res.json({ success: true, volunteerStatus: "pending" });
  }));

module.exports = router;
