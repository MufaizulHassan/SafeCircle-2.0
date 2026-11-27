// server/middleware/schemas.js
// Phase 3: Zod schemas for request body validation on all sensitive routes.

const { z } = require("zod");

const signupSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters").max(100),
  email: z.string().email("Invalid email address").toLowerCase(),
  phone: z.string().min(7, "Phone number too short").max(20),
  password: z.string().min(8, "Password must be at least 8 characters"),
  trustedContacts: z
    .array(
      z.object({
        name: z.string().min(1),
        phone: z.string().min(7),
      })
    )
    .max(5, "Maximum 5 trusted contacts")
    .optional(),
});

const loginSchema = z.object({
  email: z.string().email("Invalid email").toLowerCase(),
  password: z.string().min(1, "Password required"),
});

const updateProfileSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  phone: z.string().min(7).max(20).optional(),
  trustedContacts: z
    .array(
      z.object({
        name: z.string().min(1),
        phone: z.string().min(7),
      })
    )
    .max(5)
    .optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password required"),
  newPassword: z.string().min(8, "New password must be at least 8 characters"),
});

module.exports = {
  signupSchema,
  loginSchema,
  updateProfileSchema,
  changePasswordSchema,
};
