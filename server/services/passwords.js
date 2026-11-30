const { randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const bcrypt = require("bcryptjs");
const zxcvbn = require("zxcvbn");
const { passwordError } = require("../../safecircle-react/src/auth/rules.mjs");

const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
// Fixed dummy verifier for unknown emails to avoid a fast negative login path.
const dummy = `scrypt-v1$${"0".repeat(32)}$${"0".repeat(64)}`;

async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 32, options);
  return `scrypt-v1$${salt.toString("hex")}$${hash.toString("hex")}`;
}

async function matchesPassword(password, stored) {
  if (typeof stored === "string" && /^\$2[aby]\$/.test(stored)) {
    return bcrypt.compare(password, stored);
  }
  const [, salt, expected] = stored?.match(/^scrypt-v1\$([a-f0-9]{32})\$([a-f0-9]{64})$/) || dummy.split("$");
  const actual = await derive(password, Buffer.from(salt, "hex"), 32, options);
  const matched = timingSafeEqual(actual, Buffer.from(expected, "hex"));
  return Boolean(stored && matched);
}

function passwordStrengthError(password, account = {}) {
  const issue = passwordError(password, account);
  if (issue) return issue;
  const inputs = [account.name, account.email?.split("@")[0], account.phone].filter(Boolean);
  if (zxcvbn(password, inputs).score < 3) {
    return "Choose a more unusual passphrase with several unrelated words.";
  }
  return "";
}

module.exports = { hashPassword, matchesPassword, passwordStrengthError };
