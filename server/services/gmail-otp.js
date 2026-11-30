const { emailError, normalizeEmail } = require("../../safecircle-react/src/auth/rules.mjs");

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const TIMEOUT_MS = 8000;
let tokenCache;

function gmailOtpConfigured() {
  const { GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET, GMAIL_OAUTH_REFRESH_TOKEN, GMAIL_OTP_FROM } = process.env;
  return Boolean(GMAIL_OAUTH_CLIENT_ID?.trim() && GMAIL_OAUTH_CLIENT_SECRET?.trim() &&
    GMAIL_OAUTH_REFRESH_TOKEN?.trim() && GMAIL_OTP_FROM && !emailError(GMAIL_OTP_FROM));
}

async function refreshAccessToken(form) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: form,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Gmail authorization failed.");
  }
  const { access_token: value, expires_in: seconds } = await response.json();
  if (typeof value !== "string" || !/^[A-Za-z0-9._~+/-]+=*$/.test(value) ||
      !Number.isFinite(seconds) || seconds <= 0) {
    throw new Error("Gmail returned an invalid access token.");
  }
  return { value, renewAt: Date.now() + Math.max(0, seconds - 60) * 1000 };
}

function accessToken(cache) {
  if (cache.token?.renewAt > Date.now()) return cache.token;
  cache.pending ||= refreshAccessToken(cache.form)
    .then((token) => (cache.token = token))
    .finally(() => { cache.pending = undefined; });
  return cache.pending;
}

async function sendMessage(raw, token) {
  const response = await fetch(SEND_URL, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${token.value}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw }),
  });
  await response.body?.cancel().catch(() => {});
  return response.status;
}

async function sendGmailOtp(email, code) {
  if (!gmailOtpConfigured() || emailError(email) || !/^\d{6}$/.test(code)) {
    throw new Error("Gmail OTP settings or message are invalid.");
  }
  const { GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET, GMAIL_OAUTH_REFRESH_TOKEN, GMAIL_OTP_FROM } = process.env;
  const form = new URLSearchParams({
    client_id: GMAIL_OAUTH_CLIENT_ID.trim(),
    client_secret: GMAIL_OAUTH_CLIENT_SECRET.trim(),
    refresh_token: GMAIL_OAUTH_REFRESH_TOKEN.trim(),
    grant_type: "refresh_token",
  });
  if (tokenCache?.form.toString() !== form.toString()) tokenCache = { form };
  const cache = tokenCache;
  const message = [
    `From: SafeCircle <${normalizeEmail(GMAIL_OTP_FROM)}>`,
    `To: <${normalizeEmail(email)}>`,
    "Subject: Your SafeCircle verification code",
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "",
    `Your SafeCircle verification code is ${code}. It expires in five minutes.`,
    "If you did not request it, you can ignore this message.",
    "",
  ].join("\r\n");
  const raw = Buffer.from(message, "utf8").toString("base64url");
  const token = await accessToken(cache);
  let status = await sendMessage(raw, token);
  if (status === 401) {
    if (cache.token === token) cache.token = undefined;
    status = await sendMessage(raw, await accessToken(cache));
  }
  if (status < 200 || status >= 300) throw new Error("Gmail rejected the verification email.");
}

module.exports = { gmailOtpConfigured, sendGmailOtp };
