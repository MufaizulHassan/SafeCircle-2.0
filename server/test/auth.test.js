const assert = require("node:assert/strict");
const test = require("node:test");
const { once } = require("node:events");
const { createHmac, randomBytes, randomInt, randomUUID } = require("node:crypto");
const bcrypt = require("bcryptjs");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const User = require("../models/User");
const router = require("../routes/auth");
const system = require("../routes/system");
const { initVerification } = require("../services/contact-verification");

const emailFixture = () => `auth-${randomBytes(12).toString("hex")}@example.test`;
const password = "violet coracle beside mossy lighthouse";
const newPassword = "marble canaries outside a midnight bakery";
const options = { skip: !process.env.TEST_MONGO_URI && "Set TEST_MONGO_URI to a disposable local MongoDB replica set." };

test("registration, contact ownership, volunteer approval and session security", options, async (t) => {
  const uri = new URL(process.env.TEST_MONGO_URI);
  assert.ok(["127.0.0.1", "[::1]", "localhost"].includes(uri.hostname), "Authentication tests require an isolated loopback database.");
  process.env.SAFECIRCLE_STAGING = "true";
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  process.env.AUTH_STAGING_TEST_SECRET = randomBytes(32).toString("hex");
  const key = process.env.AUTH_STAGING_TEST_SECRET;
  const hmac = (text) => createHmac("sha256", key).update(text).digest("hex");
  await mongoose.connect(uri.href, { dbName: "safecircle_staging", autoCreate: false, autoIndex: false });
  assert.equal(await mongoose.connection.db.listCollections({}, { nameOnly: true }).hasNext(), false, "Use a fresh database for this test.");
  await Promise.all([User.createIndexes(), initVerification()]);
  const app = express();
  app.use(express.json());
  app.use("/api/auth", router);
  app.use("/api/system", system);
  let closedOwner;
  app.set("resolveEmergency", (_incident, owner) => { closedOwner = owner; return true; });
  const http = app.listen(0, "127.0.0.1");
  await once(http, "listening");
  t.after(async () => {
    await new Promise((resolve) => http.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const base = `http://127.0.0.1:${http.address().port}/api`;
  const numbers = new Set();
  const phoneFixture = () => {
    let phone;
    do { phone = `+918${randomInt(100_000_000, 1_000_000_000)}`; } while (numbers.has(phone));
    numbers.add(phone);
    return phone;
  };
  const form = (overrides) => ({
    name: "आशा D’Souza", email: emailFixture(), phone: phoneFixture(), password, confirmPassword: password,
    termsAccepted: true, trustedContacts: [], challengeId: randomUUID(), ...overrides,
  });
  const auth = (route, body, token, method = "POST", prefix = "auth") => fetch(`${base}/${prefix}/${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: method !== "GET" ? JSON.stringify(body) : undefined,
  });
  const activation = async (record, token) => {
    const nonce = randomUUID();
    const signed = `fixture.${nonce}.${hmac(`fixture:captcha:${record.email.toLowerCase()}:${nonce}`)}`;
    const prefix = token ? "contact" : "registration";
    const result = await auth(`${prefix}/start`, { ...(token ? {} : { email: record.email }), phone: record.phone, captchaToken: signed }, token);
    assert.equal(result.status, 201, `Start verification (${prefix})`);
    return (await result.json()).challengeId;
  };
  const otp = (id, channel) => (parseInt(hmac(`fixture:otp:${id}:${channel}`).slice(0, 8), 16) % 1_000_000).toString().padStart(6, "0");
  const check = (challengeId, channel, code, token) =>
    auth(`${token ? "contact" : "registration"}/check`, { challengeId, channel, code }, token);
  const send = async (challengeId, channel, token) => {
    const response = await auth(`${token ? "contact" : "registration"}/send`, { challengeId, channel }, token);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, resendAfter: 60 });
  };
  async function prove(challengeId, channel, token) {
    await send(challengeId, channel, token);
    const response = await check(challengeId, channel, otp(challengeId, channel), token);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, verified: true });
  }

  await t.test("rejects junk, invalid numbers, weak passwords, missing terms, duplicates and extra fields", async () => {
    const record = form();
    const bad = await auth("signup", {
      ...record, name: "!!!!!123", email: "not-an-email", phone: "1111111111", termsAccepted: false,
    });
    assert.equal(bad.status, 400);
    assert.deepEqual(new Set((await bad.json()).errors.map((entry) => entry.field)), new Set(["name", "email", "phone", "termsAccepted"]));
    const common = "Password123456789";
    const contacts = await auth("signup", {
      ...record, password: common, confirmPassword: "Mismatch",
      trustedContacts: [{name:"Rhea",phone:record.phone}, {name:"Riya",phone:record.phone.slice(-10)}],
    });
    assert.equal(contacts.status, 400);
    const fields = (await contacts.json()).errors.map(({field}) => field);
    for (const field of ["password","confirmPassword","trustedContacts.0.phone","trustedContacts.1.phone"]) assert.ok(fields.includes(field));
    assert.equal((await auth("signup", { ...record, role: "admin", emailVerifiedAt: new Date(), phoneVerifiedAt: new Date() })).status, 400);
    const otherNumber = phoneFixture();
    const repeated = await auth("signup", { ...record, trustedContacts: [
      { name: "Asha", phone: otherNumber }, { name: "Neha", phone: otherNumber.slice(-10) },
    ] });
    assert.equal(repeated.status, 400);
    assert.ok((await repeated.json()).errors.some(({message}) => message.includes("already listed")));
  });

  await t.test("rejects a valid-looking account, rejected CAPTCHA and guessed proof", async () => {
    const record = form();
    assert.equal((await auth("registration/start", { email: record.email, phone: record.phone, captchaToken: "unverified" })).status, 503);
    assert.equal((await auth("signup", record)).status, 403);
    assert.equal((await auth("login", { email: record.email, password })).status, 400);
    assert.equal((await auth("registration/send", { challengeId: record.challengeId, channel: "email" })).status, 400);
  });

  await t.test("expires OTPs, enforces resend windows and locks excessive wrong codes", async () => {
    const id = await activation(form());
    assert.equal((await check(id, "email", otp(id, "email"))).status, 400);
    await send(id, "email");
    assert.equal((await auth("registration/send", { challengeId: id, channel: "email" })).status, 429);
    const wrong = otp(id, "email") === "123456" ? "000000" : "123456";
    for (let count = 0; count < 5; count++) assert.equal((await check(id, "email", wrong)).status, 400);
    assert.equal((await check(id, "email", otp(id, "email"))).status, 429);
    await send(id, "sms");
    await mongoose.connection.db.collection("contact_verifications").updateOne({ _id: id }, {
      $set: { "checks.sms.expiresAt": new Date(Date.now() - 1000) },
    });
    assert.equal((await check(id, "sms", otp(id, "sms"))).status, 400);
  });

  const valid = form();
  let account;
  await t.test("requires both codes and binds one-use proof to the verified email and mobile", async () => {
    valid.challengeId = await activation(valid);
    await prove(valid.challengeId, "email");
    assert.equal((await auth("signup", valid)).status, 403);
    await prove(valid.challengeId, "sms");
    assert.equal((await auth("signup", { ...valid, phone: phoneFixture() })).status, 403);
    assert.equal((await auth("signup", { ...valid, email: emailFixture() })).status, 403);
    const successes = await Promise.all([auth("signup", valid), auth("signup", valid)]);
    assert.deepEqual(successes.map(({ status }) => status).sort(), [201, 403]);
    account = await successes.find((item) => item.status === 201).json();
    assert.ok(account.token && account.user.emailVerifiedAt && account.user.phoneVerifiedAt);
    const stored = await User.findById(account.user.id).select("+verifiedPhone +password");
    assert.equal(stored.name, valid.name);
    assert.equal(stored.verifiedPhone, valid.phone);
    assert.ok(stored.termsAcceptedAt && stored.termsVersion);
    assert.match(stored.password, /^scrypt-v1\$/);
    assert.equal(JSON.stringify(account).includes(stored.password), false);
  });

  await t.test("rejects normalized duplicates and preserves legacy phone ownership", async () => {
    const duplicate = form({ email: valid.email.toUpperCase() });
    duplicate.challengeId = await activation(duplicate);
    await prove(duplicate.challengeId, "email");
    await prove(duplicate.challengeId, "sms");
    assert.equal((await auth("signup", duplicate)).status, 409);
    const mobileDuplicate = form({ phone: valid.phone.slice(-10) });
    mobileDuplicate.challengeId = await activation(mobileDuplicate);
    await prove(mobileDuplicate.challengeId, "email");
    await prove(mobileDuplicate.challengeId, "sms");
    assert.equal((await auth("signup", mobileDuplicate)).status, 409);
    await assert.rejects(User.create({ name: "Nadia", email: emailFixture(), phone: valid.phone, verifiedPhone: valid.phone, password }),
      (error) => error.code === 11000);
    assert.equal((await auth("update-profile", { phone: phoneFixture() }, account.token, "PUT")).status, 403);
  });

  await t.test("uses administrator reauthentication and in-person review for volunteer privileges", async () => {
    const hash = await bcrypt.hash(password, 4);
    const admin = await User.create({ name: "Administrator", email: emailFixture(), phone: phoneFixture(), password: hash, role: "admin" });
    const legacy = await User.create({ name: "Legacy member", email: emailFixture(), phone: phoneFixture(), password: hash });
    const tokenFor = (user) => jwt.sign({ id: user.id }, process.env.JWT_SECRET);
    const adminToken = tokenFor(admin);
    const legacyToken = tokenFor(legacy);
    const candidate = `users/${account.user.id}`;
    const apply = {
      fullName: "आशा D’Souza", city: "Bengaluru", age: 25, availability: "Weekends", transport: "No vehicle",
      emergencyContactName: "Bhavya", emergencyContactPhone: phoneFixture(), agree: true,
    };
    assert.equal((await auth("apply-volunteer", apply, legacyToken)).status, 403);
    const proof = await activation(legacy, legacyToken);
    await prove(proof, "email", legacyToken);
    await prove(proof, "sms", legacyToken);
    assert.equal((await auth("contact/complete", { challengeId: proof, phone: legacy.phone }, account.token)).status, 403);
    assert.equal((await auth("contact/complete", { challengeId: proof, phone: legacy.phone }, legacyToken)).status, 200);
    assert.equal((await auth("apply-volunteer", apply, legacyToken)).status, 200);
    assert.equal((await auth("apply-volunteer", { ...apply, idProof: "test" }, account.token)).status, 400);
    assert.equal((await auth("apply-volunteer", apply, account.token)).status, 200);
    assert.equal((await auth(`${candidate}/role`, { role: "volunteer", currentPassword: password }, account.token, "PUT")).status, 403);
    assert.equal((await auth(`${candidate}/role`, { role: "volunteer", currentPassword: password }, adminToken, "PUT")).status, 403);
    const review = `${candidate}/identity-review`;
    assert.equal((await auth(review, { confirmInPerson: true, currentPassword: "wrong" }, adminToken, "PUT")).status, 403);
    assert.equal((await auth(review, { confirmInPerson: false, currentPassword: password }, adminToken, "PUT")).status, 400);
    assert.equal((await auth(review, { confirmInPerson: true, currentPassword: password }, adminToken, "PUT")).status, 200);
    const granted = await auth(`${candidate}/role`, { role: "volunteer", currentPassword: password }, adminToken, "PUT");
    assert.equal(granted.status, 200);
    assert.equal((await granted.json()).user.role, "volunteer");
  });

  await t.test("rotates password sessions, keeps account-password SOS closure and rejects invalid JWTs", async () => {
    assert.equal((await auth("change-password", { currentPassword: password, newPassword, confirmPassword: "different" }, account.token, "PUT")).status, 400);
    const changed = await auth("change-password", { currentPassword: password, newPassword, confirmPassword: newPassword }, account.token, "PUT");
    assert.equal(changed.status, 200);
    const { token } = await changed.json();
    assert.equal((await auth("profile", null, account.token, "GET")).status, 401);
    assert.equal((await auth("profile", null, token, "GET")).status, 200);
    assert.equal((await auth("login", { email: valid.email, password })).status, 400);
    assert.equal((await auth("login", { email: valid.email.toUpperCase(), password: newPassword })).status, 200);
    const emergency = `emergency/${new mongoose.Types.ObjectId()}/end`;
    assert.equal((await auth(emergency, { password: newPassword }, token, "POST", "system")).status, 200);
    assert.equal(closedOwner, account.user.id);
    const forged = jwt.sign({ id: account.user.id, sv: 1, role: "admin" }, "fixture-invalid-key");
    const otherAudience = jwt.sign({ id: account.user.id, sv: 1 }, process.env.JWT_SECRET, { audience: "evidence" });
    assert.equal((await auth("profile", null, forged, "GET")).status, 401);
    assert.equal((await auth("profile", null, otherAudience, "GET")).status, 401);
  });

  await t.test("validates CAPTCHA context and the HTTPS email and SMS provider contracts", async () => {
    const originalFetch = globalThis.fetch;
    const settings = {
      TURNSTILE_SITE_KEY: "local-captcha-site",
      TURNSTILE_SECRET_KEY: "local-captcha-secret",
      TURNSTILE_HOSTNAMES: "staging.example.test",
      GMAIL_OAUTH_CLIENT_ID: "local-gmail-client",
      GMAIL_OAUTH_CLIENT_SECRET: "local-gmail-secret",
      GMAIL_OAUTH_REFRESH_TOKEN: "local-gmail-refresh",
      GMAIL_OTP_FROM: "verify@example.test",
      TWILIO_VERIFY_SERVICE_SID: `VA${"a".repeat(32)}`,
      TWILIO_VERIFY_API_KEY: "local-sms-fixture",
      TWILIO_VERIFY_API_SECRET: "local-sms-key",
    };
    const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
    Object.assign(process.env, settings);
    const record = form({ email: "staging-delivery@example.test" });
    const sentEmailCodes = new Map();
    let tokenRequests = 0;
    let sendRequests = 0;
    const verificationSid = `VE${"b".repeat(32)}`;
    globalThis.fetch = async (url, options) => {
      if (url.startsWith(base)) return originalFetch(url, options);
      assert.equal(options.method, "POST");
      if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
        assert.equal(options.body.get("secret"), settings.TURNSTILE_SECRET_KEY);
        return Response.json({ success: true, action: "safecircle_verify",
          hostname: options.body.get("response") === "expected-host" ? "staging.example.test" : "other.example.test" });
      }
      if (url === "https://oauth2.googleapis.com/token") {
        assert.equal(options.redirect, "error");
        assert.deepEqual(Object.fromEntries(options.body), {
          client_id: settings.GMAIL_OAUTH_CLIENT_ID,
          client_secret: settings.GMAIL_OAUTH_CLIENT_SECRET,
          refresh_token: settings.GMAIL_OAUTH_REFRESH_TOKEN,
          grant_type: "refresh_token",
        });
        tokenRequests++;
        return Response.json({ access_token: `fixture-token-${tokenRequests}`, expires_in: 3600 });
      }
      if (url === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") {
        assert.equal(options.redirect, "error");
        sendRequests++;
        assert.equal(options.headers.Authorization, `Bearer fixture-token-${tokenRequests}`);
        if (sendRequests === 1) return new Response(null, { status: 401 });
        const { raw } = JSON.parse(options.body);
        assert.match(raw, /^[A-Za-z0-9_-]+$/);
        const message = Buffer.from(raw, "base64url").toString("utf8");
        assert.ok(message.startsWith(`From: SafeCircle <${settings.GMAIL_OTP_FROM}>\r\n`));
        assert.ok(message.includes("\r\nSubject: Your SafeCircle verification code\r\n"));
        const recipient = message.match(/\r\nTo: <([^>]+)>\r\n/)?.[1];
        const code = message.match(/verification code is (\d{6})\./)?.[1];
        assert.ok(recipient && code);
        sentEmailCodes.set(recipient, code);
        return Response.json({ id: "fixture-message" });
      }
      if (url === `https://verify.twilio.com/v2/Services/${settings.TWILIO_VERIFY_SERVICE_SID}/Verifications`) {
        assert.equal(options.body.get("To"), record.phone);
        assert.equal(options.body.get("Channel"), "sms");
        return Response.json({ sid: verificationSid, to: record.phone, status: "pending" });
      }
      if (url === `https://verify.twilio.com/v2/Services/${settings.TWILIO_VERIFY_SERVICE_SID}/VerificationCheck`) {
        assert.equal(options.body.get("VerificationSid"), verificationSid);
        return Response.json({ to: record.phone, status: options.body.get("Code") === "246810" ? "approved" : "pending" });
      }
      throw new Error("Unexpected outbound request in the provider fixture.");
    };
    try {
      const start = (captchaToken) => auth("registration/start", { email: record.email, phone: record.phone, captchaToken });
      assert.equal((await start("incorrect-host")).status, 400);
      const started = await start("expected-host");
      assert.equal(started.status, 201);
      const { challengeId } = await started.json();
      await send(challengeId, "email");
      const emailCode = sentEmailCodes.get(record.email);
      assert.ok(emailCode);
      assert.equal((await check(challengeId, "email", emailCode)).status, 200);
      const second = form({ email: "staging-delivery-second@example.test" });
      const secondStart = await auth("registration/start", {
        email: second.email, phone: second.phone, captchaToken: "expected-host",
      });
      assert.equal(secondStart.status, 201);
      const secondChallenge = (await secondStart.json()).challengeId;
      await send(secondChallenge, "email");
      assert.ok(sentEmailCodes.get(second.email));
      assert.equal((await check(secondChallenge, "email", sentEmailCodes.get(second.email))).status, 200);
      assert.equal(sendRequests, 3);
      assert.equal(tokenRequests, 2);
      await send(challengeId, "sms");
      assert.equal((await check(challengeId, "sms", "111111")).status, 400);
      assert.equal((await check(challengeId, "sms", "246810")).status, 200);
    } finally {
      globalThis.fetch = originalFetch;
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
