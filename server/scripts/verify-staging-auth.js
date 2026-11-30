const assert = require("node:assert/strict");
const { createHmac, randomBytes, randomInt, randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { stagingDatabaseUri } = require("../db");
const User = require("../models/User");
const { hashPassword } = require("../services/passwords");

const hosts = ["safecircle-staging-api-a.onrender.com", "safecircle-staging-api-b.onrender.com"];
const seed = () => `auth-${randomBytes(12).toString("hex")}@example.test`;
const number = () => `+918${randomInt(100_000_000, 1_000_000_000)}`;
const password = "amber coracles sing beyond the lookout";

async function request(node, path, { method = "GET", body, token } = {}) {
  return fetch(`https://${hosts[node]}${path}`, {
    method, redirect: "error", signal: AbortSignal.timeout(25_000),
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function run() {
  const key = process.env.AUTH_STAGING_TEST_SECRET;
  const secret = process.env.STAGING_JWT_SECRET;
  assert.ok(key?.length >= 32 && secret, "Supply the staging-only fixture and JWT secrets securely.");
  const ready = await Promise.all(hosts.map((_, node) => request(node, "/readyz")));
  const revisions = ready.map((response) => {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-SafeCircle-Environment"), "staging");
    assert.equal(response.headers.get("X-SafeCircle-Socket-Adapter"), "mongo");
    return response.headers.get("X-SafeCircle-Revision");
  });
  assert.ok(revisions[0] && revisions[0] === revisions[1], "The staging APIs must use the same commit.");
  if (process.env.STAGING_EXPECTED_COMMIT) assert.equal(revisions[0], process.env.STAGING_EXPECTED_COMMIT);
  const fixtureEmails = new Set();
  const challengeIds = new Set();
  const hmac = (value) => createHmac("sha256", key).update(value).digest("hex");
  const post = (node, path, body, token, method = "POST") =>
    request(node, `/api/auth/${path}`, { method, body, token });
  const form = (values = {}) => {
    const entry = {
      name: "आशा D’Souza", email: seed(), phone: number(), password, confirmPassword: password,
      trustedContacts: [], termsAccepted: true, challengeId: randomUUID(), ...values,
    };
    fixtureEmails.add(entry.email);
    return entry;
  };
  const codeFor = (challengeId, channel) =>
    (parseInt(hmac(`fixture:otp:${challengeId}:${channel}`).slice(0, 8), 16) % 1_000_000).toString().padStart(6, "0");
  async function begin(account) {
    const nonce = randomUUID();
    const captchaToken = `fixture.${nonce}.${hmac(`fixture:captcha:${account.email}:${nonce}`)}`;
    const response = await post(0, "registration/start", { email: account.email, phone: account.phone, captchaToken });
    assert.equal(response.status, 201, "Start registration on API A.");
    const { challengeId } = await response.json();
    assert.match(challengeId, /^[a-f0-9-]{36}$/);
    challengeIds.add(challengeId);
    return challengeId;
  }
  const send = (node, challengeId, channel) => post(node, "registration/send", { challengeId, channel });
  const check = (node, challengeId, channel, code) => post(node, "registration/check", { challengeId, channel, code });
  async function prove(challengeId, channel) {
    assert.equal((await send(1, challengeId, channel)).status, 200, `${channel} delivery on API B.`);
    const response = await check(0, challengeId, channel, codeFor(challengeId, channel));
    assert.equal(response.status, 200, `${channel} verification on API A.`);
    assert.deepEqual(await response.json(), { success: true, verified: true });
  }

  await mongoose.connect(stagingDatabaseUri(), { serverSelectionTimeoutMS: 8000 });
  const db = mongoose.connection.db;
  assert.equal(db.databaseName, "safecircle_staging");
  try {
    const valid = form();
    assert.equal((await post(1, "signup", { ...valid, name: "123junk!!", phone: "1111" })).status, 400);
    assert.equal((await post(0, "signup", { ...valid, role: "admin", phoneVerifiedAt: new Date() })).status, 400);
    assert.equal((await post(1, "signup", valid)).status, 403);
    const unsigned = await post(0, "registration/start", { email: valid.email, phone: valid.phone, captchaToken: "not-a-provider-token" });
    assert.ok([400, 503].includes(unsigned.status), "An invalid CAPTCHA must not start registration.");
    console.log("PASS invalid form, direct signup bypass and CAPTCHA failure");

    const expiring = form();
    const expires = await begin(expiring);
    assert.equal((await send(1, expires, "email")).status, 200);
    assert.equal((await send(0, expires, "email")).status, 429);
    const wrong = codeFor(expires, "email") === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) assert.equal((await check(i % 2, expires, "email", wrong)).status, 400);
    assert.equal((await check(1, expires, "email", codeFor(expires, "email"))).status, 429);
    assert.equal((await send(0, expires, "sms")).status, 200);
    await db.collection("contact_verifications").updateOne({ _id: expires, email: expiring.email }, {
      $set: { "checks.sms.expiresAt": new Date(Date.now() - 5000) },
    });
    assert.equal((await check(1, expires, "sms", codeFor(expires, "sms"))).status, 400);
    console.log("PASS shared cooldowns, attempt limits and expired codes across both backends");

    valid.challengeId = await begin(valid);
    await prove(valid.challengeId, "email");
    assert.equal((await post(1, "signup", valid)).status, 403);
    await prove(valid.challengeId, "sms");
    const signup = await Promise.all(hosts.map((_, node) => post(node, "signup", valid)));
    assert.deepEqual(signup.map(({ status }) => status).sort(), [201, 403]);
    const account = await signup.find(({ status }) => status === 201).json();
    assert.ok(account.user.emailVerifiedAt && account.user.phoneVerifiedAt && account.token);
    const duplicate = form({ phone: valid.phone.slice(-10) });
    duplicate.challengeId = await begin(duplicate);
    await prove(duplicate.challengeId, "email");
    await prove(duplicate.challengeId, "sms");
    assert.equal((await post(1, "signup", duplicate)).status, 409);
    console.log("PASS both-channel activation, one-use registration and normalized mobile uniqueness");

    const adminEmail = seed();
    fixtureEmails.add(adminEmail);
    const admin = await User.create({
      name: "Staging Review Administrator", email: adminEmail, phone: number(),
      password: await hashPassword(password), role: "admin",
    });
    const adminToken = jwt.sign({ id: admin.id }, secret, { expiresIn: "10m", algorithm: "HS256" });
    const candidate = `users/${account.user.id}`;
    const application = {
      fullName: valid.name, city: "Bengaluru", age: 26, availability: "Weekends", transport: "No vehicle",
      emergencyContactName: "Kiran Mehta", emergencyContactPhone: number(), agree: true,
    };
    assert.equal((await post(1, "apply-volunteer", { ...application, idProof: "fixture" }, account.token)).status, 400);
    assert.equal((await post(1, "apply-volunteer", application, account.token)).status, 200);
    const grant = { role: "volunteer", currentPassword: password };
    assert.equal((await post(0, `${candidate}/role`, grant, account.token, "PUT")).status, 403);
    assert.equal((await post(0, `${candidate}/role`, grant, adminToken, "PUT")).status, 403);
    assert.equal((await post(1, `${candidate}/identity-review`, { confirmInPerson: true, currentPassword: password }, adminToken, "PUT")).status, 200);
    assert.equal((await post(0, `${candidate}/role`, grant, adminToken, "PUT")).status, 200);
    console.log("PASS review-gated volunteer promotion with a synthetic administrator");

    const next = "saffron rails outside the glass workshop";
    const changed = await post(1, "change-password", { currentPassword: password, newPassword: next, confirmPassword: next }, account.token, "PUT");
    assert.equal(changed.status, 200);
    const { token } = await changed.json();
    assert.equal((await request(0, "/api/auth/profile", { token: account.token })).status, 401);
    assert.equal((await request(0, "/api/auth/profile", { token })).status, 200);
    console.log("PASS password change and immediate cross-instance session revocation");
    console.log(`Staging authentication smoke tests passed at ${revisions[0]}.`);
  } finally {
    await Promise.all([
      User.deleteMany({ email: { $in: [...fixtureEmails] } }),
      db.collection("contact_verifications").deleteMany({ _id: { $in: [...challengeIds] }, email: { $in: [...fixtureEmails] } }),
    ]);
    await mongoose.disconnect();
  }
}

run().catch((error) => {
  const diagnostic = error.name === "AssertionError" ? error.message : error.name;
  console.error("Staging authentication checks failed.", diagnostic);
  process.exitCode = 1;
});
