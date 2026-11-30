export const TERMS_VERSION = "2026-11";

export function normalizeName(value) {
  return value.normalize("NFC").trim().replace(/[\p{Zs}]+/gu, " ");
}

export function nameError(value) {
  const name = normalizeName(value);
  const letters = name.replace(/[^\p{L}]/gu, "");
  if ([...name].length > 100 || !letters ||
      !/^(?:\p{L}\p{M}*)+(?:[’'·-](?:\p{L}\p{M}*)+|\.(?= |$)| (?:\p{L}\p{M}*)+)*$/u.test(name) ||
      /^(?:test(?: user)?|fake(?: user)?|unknown|anonymous|asdf|qwerty|none|null|n\/a)$/iu.test(name) ||
      /^(\p{L})\1{3,}$/iu.test(letters)) {
    return "Enter a real name using letters, spaces, and name punctuation.";
  }
  return "";
}

export function normalizeEmail(value) {
  return value.trim().toLowerCase();
}

export function emailError(value) {
  const email = normalizeEmail(value);
  if (email.length > 254 || email.split("@")[0].length > 64 ||
      !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(email)) {
    return "Enter a valid email address.";
  }
  return "";
}

export function normalizeMobile(value) {
  const phone = value.normalize("NFKC").trim();
  if (phone.length > 30 || !/^\+?[0-9 ()-]+$/.test(phone)) return "";
  const number = phone.replace(/[ ()-]/g, "");
  if (!/^(?:\+91|91|0)?[6-9]\d{9}$/.test(number)) return "";
  const national = number.slice(-10);
  if (/^(\d)\1{9}$/.test(national)) return "";
  return `+91${national}`;
}

const common = /^(?:password|passphrase|admin|administrator|welcome|letmein|changeme|qwerty(?:uiop)?|iloveyou|loveyou|india|hindustan|safecircle|abcd(?:efgh)?|1234567890?|9876543210|incorrect|monkey|sunshine|princess|football|dragon|trustnoone|passwordpassword|iloveyouiloveyou|qwertyqwerty|123123123|abc123|correcthorsebatterystaple)$/;

export function passwordError(password, { email, name, phone } = {}) {
  const length = [...password].length;
  if (length < 15 || length > 128 || /\p{Cc}/u.test(password) || !password.trim()) {
    return "Use 15 to 128 characters. A long, unique passphrase works well.";
  }
  const simple = password.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");
  const base = simple.replace(/\d+$/, "");
  const identity = [email?.split("@")[0], name, phone].filter(Boolean)
    .map((part) => part.toLowerCase().replace(/[^a-z0-9]/g, ""));
  if (common.test(simple) || common.test(base) ||
      /^(.)\1+$|^(.{1,8})\2{2,}$/.test(password) ||
      identity.some((part) => part.length >= 4 && [simple, base].includes(part))) {
    return "Choose a less common password and avoid using your account details.";
  }
  return "";
}

export function contactErrors(contacts, phone) {
  const fields = {};
  const own = normalizeMobile(phone);
  const seen = new Set();
  contacts.forEach((contact, index) => {
    const name = nameError(contact.name);
    if (name) fields[`trustedContacts.${index}.name`] = name;
    const number = normalizeMobile(contact.phone);
    if (!number) fields[`trustedContacts.${index}.phone`] = "Enter a valid Indian mobile number.";
    else if (number === own) fields[`trustedContacts.${index}.phone`] = "Use a number other than your own.";
    else if (seen.has(number)) fields[`trustedContacts.${index}.phone`] = "This number is already listed.";
    if (number) seen.add(number);
  });
  return fields;
}
