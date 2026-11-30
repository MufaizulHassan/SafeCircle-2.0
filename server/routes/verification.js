const router = require("express").Router();
const { ipKeyGenerator } = require("express-rate-limit");
const User = require("../models/User");
const validate = require("../middleware/validate");
const { protect } = require("../middleware/auth");
const { startSchema, startContactSchema, sendSchema, checkSchema, finishContactSchema } = require("../middleware/schemas");
const { normalizeMobile } = require("../../safecircle-react/src/auth/rules.mjs");
const { VerificationError, clientConfig, createChallenge, sendCode, checkCode, takeProof, throttle } = require("../services/contact-verification");

function authAction(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error instanceof VerificationError) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      console.error("Authentication request failed:", error.name);
      res.status(500).json({ success: false, message: "The request could not be completed. Please try again." });
    }
  };
}

const duplicateMessage = "These contact details cannot be used for a new or changed account. If you already have an account, sign in.";

function mobilePattern(phone) {
  const separator = "[\\s().-]*";
  const prefix = `(?:(?:\\+?9${separator}1|0)${separator})?`;
  return `^${separator}${prefix}${phone.slice(-10).split("").join(separator)}${separator}$`;
}

function phoneInUse(phone, owner) {
  return User.exists({
    ...(owner ? { _id: { $ne: owner } } : {}),
    $or: [{ verifiedPhone: phone }, { phone: { $regex: mobilePattern(phone) } }],
  });
}

const requestSource = (req) => req.ip ? ipKeyGenerator(req.ip) : "unknown";

function limit(scope, max, window = 15 * 60_000, subject = requestSource) {
  return (req, res, next) => {
    throttle(scope, subject(req) || "unknown", max, window).then(() => next()).catch((error) => {
      if (error instanceof VerificationError) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      console.error("Authentication rate limit failed:", error.name);
      return res.status(503).json({ success: false, message: "Authentication is temporarily unavailable. Please try again." });
    });
  };
}

router.get("/verification/config", (_req, res) => res.json(clientConfig()));

function begin(ownerRequired) {
  return authAction(async (req, res) => {
    const email = ownerRequired ? req.user.email : req.body.email;
    const owner = ownerRequired ? req.user.id : null;
    const challengeId = await createChallenge({ ...req.body, email, owner });
    res.status(201).json({ success: true, challengeId });
  });
}

function codeAction(verify, ownerRequired) {
  return authAction(async (req, res) => {
    const { challengeId, channel, code } = req.body;
    const owner = ownerRequired ? req.user.id : null;
    const result = await (verify ? checkCode(challengeId, owner, channel, code) : sendCode(challengeId, owner, channel));
    res.json({ success: true, ...result });
  });
}

router.post("/registration/start", limit("registration-start", 12), validate(startSchema), begin(false));
router.post("/registration/send", limit("registration-send", 30), validate(sendSchema), codeAction(false, false));
router.post("/registration/check", limit("registration-check", 60), validate(checkSchema), codeAction(true, false));
router.post("/contact/start", protect, limit("contact-start", 8), validate(startContactSchema), begin(true));
router.post(["/contact/send", "/send-volunteer-otp"], protect, limit("contact-send", 24), validate(sendSchema), codeAction(false, true));
router.post(["/contact/check", "/verify-volunteer-otp"], protect, limit("contact-check", 60), validate(checkSchema), codeAction(true, true));
router.post("/contact/complete", protect, limit("contact-complete", 12), validate(finishContactSchema), authAction(async (req, res) => {
  const { challengeId, phone } = req.body;
  const user = req.user;
  if (user.trustedContacts.some((item) => normalizeMobile(item.phone || "") === phone)) {
    throw new VerificationError(400, "Remove this number from your emergency contacts before using it as your own.");
  }
  const proof = await takeProof(challengeId, user.id, user.email, phone);
  if (!proof) throw new VerificationError(403, "Verify both your email and mobile before saving.");
  if (await phoneInUse(phone, user._id)) throw new VerificationError(409, duplicateMessage);
  try {
    const updated = await User.findOneAndUpdate({
      _id: user.id, phone: user.phone,
      trustedContacts: { $not: { $elemMatch: { phone: { $regex: mobilePattern(phone) } } } },
    }, {
      $set: {
        phone, verifiedPhone: phone,
        emailVerifiedAt: proof.checks.email.verifiedAt,
        phoneVerifiedAt: proof.checks.sms.verifiedAt,
      },
      ...(normalizeMobile(user.phone) !== phone ? { $unset: { identityReview: "" } } : {}),
    }, { returnDocument: "after" });
    if (!updated) throw new VerificationError(409, "Your contact details changed. Verify the new number again.");
    res.json({ success: true, phone: updated.phone, emailVerifiedAt: updated.emailVerifiedAt, phoneVerifiedAt: updated.phoneVerifiedAt });
  } catch (error) {
    if (error.code === 11000) throw new VerificationError(409, duplicateMessage);
    throw error;
  }
}));

module.exports = { verificationRoutes: router, authAction, limit, requestSource, duplicateMessage, phoneInUse };
