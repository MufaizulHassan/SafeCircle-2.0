const { z } = require("zod");
const {
  normalizeName, nameError, normalizeEmail, emailError, normalizeMobile, contactErrors,
} = require("../../safecircle-react/src/auth/rules.mjs");
const { passwordStrengthError } = require("../services/passwords");

const email = z.string().max(320).transform(normalizeEmail).refine((value) => !emailError(value), "Enter a valid email address.");
const mobile = z.string().max(30).transform(normalizeMobile).refine(Boolean, "Enter a valid Indian mobile number.");
const name = z.string().max(200).refine((value) => !nameError(value), "Enter a real name using letters and name punctuation.").transform(normalizeName);
const password = z.string().min(1, "Enter your password.").max(1024);
const newPassword = z.string().max(256);
const challengeId = z.uuid();
const captcha = z.string().min(1, "Complete the security check.").max(2048);
const agreement = z.literal(true, { error: "Accept the terms to continue." });
const contacts = z.array(z.object({ name: z.string().max(200), phone: z.string().max(40) }).strict()).max(5);
const text = (max) => z.string().trim().max(max).refine((value) => !/[\u0000-\u0008\u000b-\u001f\u007f<>]/u.test(value), "Remove unsupported characters.");
const requiredText = (max) => text(max).refine(Boolean, "Enter a value.");
function issue(ctx, field, message) {
  ctx.addIssue({ code: "custom", path: field.split(".").map((part) => /^\d+$/.test(part) ? Number(part) : part), message });
}

const signupSchema = z.object({
  name, email, phone: mobile, password: newPassword, confirmPassword: newPassword,
  trustedContacts: contacts.default([]), termsAccepted: agreement, challengeId,
}).strict().superRefine((data, ctx) => {
  const error = passwordStrengthError(data.password, data);
  if (error) issue(ctx, "password", error);
  if (data.confirmPassword !== data.password) issue(ctx, "confirmPassword", "Passwords must match.");
  for (const [field, message] of Object.entries(contactErrors(data.trustedContacts, data.phone))) issue(ctx, field, message);
});

const loginSchema = z.object({
  email: z.string().trim().min(1, "Enter your email address.").max(320).transform(normalizeEmail),
  password,
}).strict();

const updateProfileSchema = z.object({
  name: z.string().max(200).optional(),
  phone: z.string().max(40).optional(),
  trustedContacts: contacts.optional(),
}).strict();

const changePasswordSchema = z.object({ currentPassword: password, newPassword, confirmPassword: newPassword }).strict()
  .superRefine((data, ctx) => {
    if (data.confirmPassword !== data.newPassword) issue(ctx, "confirmPassword", "Passwords must match.");
  });

const startSchema = z.object({ email, phone: mobile, captchaToken: captcha }).strict();
const startContactSchema = z.object({ phone: mobile, captchaToken: captcha }).strict();
const sendSchema = z.object({ challengeId, channel: z.enum(["email", "sms"]) }).strict();
const checkSchema = sendSchema.extend({ code: z.string().regex(/^\d{6}$/, "Enter the six-digit code.") });
const finishContactSchema = z.object({ challengeId, phone: mobile }).strict();
const volunteerSchema = z.object({
  fullName: name, city: requiredText(100), age: z.coerce.number().int().min(18).max(120),
  availability: requiredText(100), transport: requiredText(60), languages: text(160).default(""),
  note: text(500).default(""), emergencyContactName: name, emergencyContactPhone: mobile, agree: agreement,
}).strict();
const reviewSchema = z.object({ confirmInPerson: z.literal(true), currentPassword: password }).strict();
const roleSchema = z.object({ role: z.enum(["user", "volunteer", "admin"]), currentPassword: password.optional() }).strict();
const passwordCheckSchema = z.object({ password }).strict();

module.exports = {
  signupSchema, loginSchema, updateProfileSchema, changePasswordSchema, startSchema, startContactSchema,
  sendSchema, checkSchema, finishContactSchema, volunteerSchema, reviewSchema, roleSchema, passwordCheckSchema,
};
