const mongoose = require("mongoose");
const { createHmac, randomInt, randomUUID, timingSafeEqual } = require("node:crypto");

const ACTIVE_MS = 30 * 60_000;
const CODE_MS = 5 * 60_000;
const COOLDOWN_MS = 60_000;
const MAX_SENDS = 4;
const MAX_CHECKS = 5;

class VerificationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function collection(name) {
  return mongoose.connection.db.collection(name);
}
const challenges = () => collection("contact_verifications");
const limits = () => collection("auth_request_limits");

async function initVerification() {
  await Promise.all([
    challenges().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    limits().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ]);
}

function keyed(value, key = process.env.JWT_SECRET) {
  return createHmac("sha256", key).update(value).digest("hex");
}

async function throttle(scope, key, maximum, windowMs) {
  const window = Math.floor(Date.now() / windowMs);
  const id = keyed(`rate:${scope}:${window}:${key}`);
  try {
    await limits().updateOne({ _id: id, count: { $lt: maximum } }, {
      $inc: { count: 1 },
      $setOnInsert: { expiresAt: new Date((window + 2) * windowMs) },
    }, { upsert: true });
  } catch (error) {
    if (error.code === 11000) throw new VerificationError(429, "Too many attempts. Please wait and try again.");
    throw error;
  }
}

function verified(c) {
  return { email: Boolean(c?.checks?.email?.verifiedAt), sms: Boolean(c?.checks?.sms?.verifiedAt) };
}

function stagingFixture(email) {
  return process.env.SAFECIRCLE_STAGING === "true" &&
    mongoose.connection.db?.databaseName === "safecircle_staging" &&
    process.env.AUTH_STAGING_TEST_SECRET?.length >= 32 &&
    /^auth-[a-f0-9]{16,48}@example\.test$/.test(email);
}

function fixtureCode(id, channel) {
  const hex = keyed(`fixture:otp:${id}:${channel}`, process.env.AUTH_STAGING_TEST_SECRET);
  return (parseInt(hex.slice(0, 8), 16) % 1_000_000).toString().padStart(6, "0");
}

function captchaConfigured() {
  const { TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, TURNSTILE_HOSTNAMES } = process.env;
  return Boolean(TURNSTILE_SITE_KEY && TURNSTILE_SECRET_KEY && TURNSTILE_HOSTNAMES &&
    !/^[123]x0{16,}/.test(TURNSTILE_SECRET_KEY));
}

function clientConfig() {
  const ready = captchaConfigured() && verifyApiConfigured() && emailApiConfigured();
  return { siteKey: ready ? process.env.TURNSTILE_SITE_KEY : "" };
}

async function checkCaptcha(token, email) {
  if (stagingFixture(email) && /^fixture\.[a-f0-9-]{36}\.[a-f0-9]{64}$/.test(token)) {
    const [, nonce, signature] = token.split(".");
    const expected = keyed(`fixture:captcha:${email}:${nonce}`, process.env.AUTH_STAGING_TEST_SECRET);
    if (timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
      await throttle("captcha-fixture", nonce, 1, ACTIVE_MS);
      return;
    }
  }
  const { TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, TURNSTILE_HOSTNAMES } = process.env;
  const allowed = (TURNSTILE_HOSTNAMES || "").split(",").map((host) => host.trim()).filter(Boolean);
  if (!captchaConfigured() || !TURNSTILE_SITE_KEY || !allowed.length) {
    throw new VerificationError(503, "Registration verification is temporarily unavailable. Please try again later.");
  }
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ secret: TURNSTILE_SECRET_KEY, response: token }),
  }).catch(() => null);
  const result = response?.ok ? await response.json().catch(() => null) : null;
  if (!result) throw new VerificationError(503, "The security check is temporarily unavailable.");
  if (!result.success || result.action !== "safecircle_verify" || !allowed.includes(result.hostname)) {
    throw new VerificationError(400, "Complete a fresh security check and try again.");
  }
}

function verifyApiConfigured() {
  return /^VA[a-f0-9]{32}$/i.test(process.env.TWILIO_VERIFY_SERVICE_SID || "") &&
    Boolean(process.env.TWILIO_VERIFY_API_KEY && process.env.TWILIO_VERIFY_API_SECRET);
}

function emailApiConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM);
}

async function sendEmail(email, code, generation) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `safecircle-otp-${generation}`,
    },
    body: JSON.stringify({
      from: process.env.RESEND_FROM, to: [email], subject: "Your SafeCircle verification code",
      text: `Your SafeCircle verification code is ${code}. It expires in five minutes. If you did not request it, you can ignore this message.`,
    }),
  }).catch(() => null);
  if (!response?.ok) {
    throw new VerificationError(502, "The verification email could not be sent. Wait a minute and try again.");
  }
}

async function smsRequest(path, body) {
  const { TWILIO_VERIFY_SERVICE_SID, TWILIO_VERIFY_API_KEY, TWILIO_VERIFY_API_SECRET } = process.env;
  const call = await fetch(`https://verify.twilio.com/v2/Services/${TWILIO_VERIFY_SERVICE_SID}/${path}`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Basic ${Buffer.from(`${TWILIO_VERIFY_API_KEY}:${TWILIO_VERIFY_API_SECRET}`).toString("base64")}` },
    body: new URLSearchParams(body),
  }).catch(() => null);
  if (path === "VerificationCheck" && call?.status === 404) return null;
  if (!call?.ok) {
    throw new VerificationError(502, "SMS verification is temporarily unavailable. Please try again later.");
  }
  return call.json();
}

function ensureDelivery(email) {
  if (stagingFixture(email)) return;
  if (!emailApiConfigured() || !verifyApiConfigured()) {
    throw new VerificationError(503, "Email or SMS verification is temporarily unavailable. Please try again later.");
  }
}

async function createChallenge({ email, phone, owner = null, captchaToken }) {
  await checkCaptcha(captchaToken, email);
  ensureDelivery(email);
  await throttle("start-email", email, 6, ACTIVE_MS);
  await throttle("start-mobile", phone, 6, ACTIVE_MS);
  const doc = { _id: randomUUID(), email, phone, owner, expiresAt: new Date(Date.now() + ACTIVE_MS) };
  await challenges().insertOne(doc);
  return doc._id;
}

function active(id, owner = null) {
  return { _id: id, owner, expiresAt: { $gt: new Date() } };
}

function otpHash(id, channel, code) {
  return keyed(`verification:${id}:${channel}:${code}`);
}

async function sendCode(id, owner, channel) {
  const filter = active(id, owner);
  const old = await challenges().findOne(filter);
  if (!old) throw new VerificationError(400, "Verification expired. Start again.");
  if (verified(old)[channel]) return { verified: true };
  const now = Date.now();
  const path = `checks.${channel}`;
  const attempt = old.checks?.[channel];
  if (attempt?.sentAt > new Date(now - COOLDOWN_MS)) {
    throw new VerificationError(429, "Wait one minute before requesting another code.");
  }
  if ((attempt?.sends || 0) >= MAX_SENDS) {
    throw new VerificationError(429, "You reached the resend limit. Start a new verification later.");
  }
  await throttle(`send-${channel}`, channel === "email" ? old.email : old.phone, 5, ACTIVE_MS);
  const generation = randomUUID();
  const record = { generation, sentAt: new Date(now), expiresAt: new Date(now + CODE_MS), sends: (attempt?.sends || 0) + 1, attempts: 0 };
  const claimed = await challenges().updateOne({
    ...filter,
    [`${path}.generation`]: attempt?.generation || { $exists: false },
    [`${path}.verifiedAt`]: { $exists: false },
    [`${path}.checkingUntil`]: { $not: { $gt: new Date() } },
  }, { $set: { [path]: record } });
  if (!claimed.modifiedCount) throw new VerificationError(429, "A verification request is already in progress.");

  if (stagingFixture(old.email) || channel === "email") {
    const code = stagingFixture(old.email) ? fixtureCode(id, channel) : randomInt(0, 1_000_000).toString().padStart(6, "0");
    if (!stagingFixture(old.email)) await sendEmail(old.email, code, generation);
    record.codeHash = otpHash(id, channel, code);
  } else {
    const started = await smsRequest("Verifications", { To: old.phone, Channel: "sms" });
    if (!/^VE[a-f0-9]{32}$/i.test(started?.sid || "") || started.to !== old.phone) {
      throw new VerificationError(502, "The verification SMS could not be sent. Wait a minute and try again.");
    }
    record.smsSid = started.sid;
  }
  await challenges().updateOne({ ...filter, [`${path}.generation`]: generation }, { $set: { [path]: record } });
  return { resendAfter: COOLDOWN_MS / 1000 };
}

async function checkCode(id, owner, channel, code) {
  const filter = active(id, owner);
  const path = `checks.${channel}`;
  const now = new Date();
  const found = await challenges().findOneAndUpdate({
    ...filter,
    [`${path}.expiresAt`]: { $gt: now },
    [`${path}.verifiedAt`]: { $exists: false },
    [`${path}.attempts`]: { $lt: MAX_CHECKS },
    [`${path}.checkingUntil`]: { $not: { $gt: now } },
    $or: [{ [`${path}.codeHash`]: { $exists: true } }, { [`${path}.smsSid`]: { $exists: true } }],
  }, {
    $inc: { [`${path}.attempts`]: 1 },
    $set: { [`${path}.checkingUntil`]: new Date(+now + 15_000) },
  }, { returnDocument: "after" });
  if (!found) {
    const current = await challenges().findOne(filter);
    if (verified(current)[channel]) return { verified: true };
    if (current?.checks?.[channel]?.attempts >= MAX_CHECKS) {
      throw new VerificationError(429, "Too many incorrect codes. Request a new code.");
    }
    throw new VerificationError(400, "This code is expired or unavailable. Request a new code.");
  }
  const check = found.checks[channel];
  const claimed = { ...filter, [`${path}.generation`]: check.generation, [`${path}.checkingUntil`]: check.checkingUntil };
  let correct = false;
  try {
    if (check.codeHash) {
      correct = timingSafeEqual(Buffer.from(check.codeHash, "hex"), Buffer.from(otpHash(id, channel, code), "hex"));
    } else {
      const result = await smsRequest("VerificationCheck", { VerificationSid: check.smsSid, Code: code });
      correct = result?.status === "approved" && result.to === found.phone;
    }
    if (correct) {
      const update = await challenges().updateOne({ ...claimed, [`${path}.expiresAt`]: { $gt: new Date() } }, {
        $set: { [`${path}.verifiedAt`]: new Date() },
        $unset: { [`${path}.codeHash`]: "", [`${path}.smsSid`]: "", [`${path}.checkingUntil`]: "" },
      });
      if (update.modifiedCount) return { verified: true };
    }
  } finally {
    await challenges().updateOne(claimed, { $unset: { [`${path}.checkingUntil`]: "" } });
  }
  throw new VerificationError(400, "That code is incorrect or expired.");
}

function takeProof(id, owner, email, phone) {
  return challenges().findOneAndDelete({
    ...active(id, owner), email, phone,
    "checks.email.verifiedAt": { $type: "date" },
    "checks.sms.verifiedAt": { $type: "date" },
  });
}

module.exports = { VerificationError, initVerification, clientConfig, throttle, createChallenge, sendCode, checkCode, takeProof };
