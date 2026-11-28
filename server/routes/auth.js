// server/routes/auth.js

const rateLimit = require("express-rate-limit");

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  message: { success: false, message: "Too many attempts, please try again later." },
});

const otpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 5,
  message: { success: false, message: "Too many OTP requests, try again later." },
});


const express = require("express");
const router = express.Router();
const bcrypt = require("bcryptjs");
const { randomInt } = require("node:crypto");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
// Fix 1B: Import MongoDB-backed OTP model (replaces in-memory otpStore = {})
const Otp = require("../models/Otp");
const { protect, requireRole } = require("../middleware/auth");
const validate = require("../middleware/validate");
const { signupSchema, loginSchema, updateProfileSchema, changePasswordSchema } = require("../middleware/schemas");

const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_APP_PASSWORD,
  },
});

// ===== SIGNUP =====
router.post("/signup", authLimiter, validate(signupSchema), async (req, res) => {
  try {
    const { name, email, phone, password, trustedContacts } = req.body;

    const existing = await User.findOne({ email });
    if (existing) {
      return res.status(400).json({ success: false, message: "Email already registered" });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const user = new User({
      name,
      email,
      phone,
      password: hashedPassword,
      trustedContacts: trustedContacts || [],
    });

    await user.save();

    // Fix 1A: Added role to JWT payload so RBAC works without extra DB lookups
    const token = jwt.sign(
      { id: user._id, email: user.email, name: user.name, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "30d" }
    );

    res.json({
      success: true,
      message: "Account created successfully",
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        volunteerStatus: user.volunteerStatus,
      },
    });
  } catch (err) {
    console.error("Signup error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ===== LOGIN =====
router.post("/login", authLimiter, validate(loginSchema), async (req, res) => {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ success: false, message: "Invalid email or password" });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: "Invalid email or password" });
    }

    // Fix 1A: Added role to JWT payload
    const token = jwt.sign(
      { id: user._id, email: user.email, name: user.name, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "30d" }
    );

    res.json({
      success: true,
      message: "Login successful",
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        volunteerStatus: user.volunteerStatus,
      },
    });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ===== GET PROFILE =====
router.get("/profile", protect, async (req, res) => {
  res.json({ success: true, user: req.user });
});

// ===== UPDATE PROFILE =====
router.put("/update-profile", protect, validate(updateProfileSchema), async (req, res) => {
  try {
    const { name, phone, trustedContacts } = req.body;

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { name, phone, trustedContacts: trustedContacts || [] },
      { returnDocument: "after" }
    ).select("-password");

    // Fix 1A: Added role to JWT payload on profile update too
    const newToken = jwt.sign(
      { id: updatedUser._id, email: updatedUser.email, name: updatedUser.name, role: updatedUser.role },
      process.env.JWT_SECRET,
      { expiresIn: "30d" }
    );

    res.json({
      success: true,
      message: "Profile updated successfully",
      token: newToken,
      user: {
        id: updatedUser._id,
        name: updatedUser.name,
        email: updatedUser.email,
        phone: updatedUser.phone,
        role: updatedUser.role,
        volunteerStatus: updatedUser.volunteerStatus,
        trustedContacts: updatedUser.trustedContacts,
      },
    });
  } catch (err) {
    console.error("Update profile error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ===== CHANGE PASSWORD =====
router.put("/change-password", protect, validate(changePasswordSchema), async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const user = await User.findById(req.user._id);

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: "Current password is incorrect" });
    }

    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(newPassword, salt);
    await user.save();

    res.json({ success: true, message: "Password changed successfully" });
  } catch (err) {
    console.error("Change password error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ===== LIST USERS (admin only — powers the Manage Users panel) =====
router.get("/users", protect, requireRole("admin"), async (req, res) => {
  try {
    const users = await User.find().select("-password").sort({ createdAt: -1 });
    res.json({ success: true, users });
  } catch (err) {
    console.error("List users error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ===== UPDATE A USER'S ROLE (admin only) =====
router.put("/users/:id/role", protect, requireRole("admin"), async (req, res) => {
  try {
    const { role } = req.body;

    if (!["user", "volunteer", "admin"].includes(role)) {
      return res.status(400).json({ success: false, message: "Invalid role" });
    }

    const updated = await User.findByIdAndUpdate(
      req.params.id,
      { role, volunteerStatus: role === "user" ? "none" : "approved" },
      { returnDocument: "after" }
    ).select("-password");

    if (!updated) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    req.app.get("io")?.in(`user:${updated.id}`).disconnectSockets(true);
    res.json({ success: true, user: updated });
  } catch (err) {
    console.error("Update role error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});


// ===== VERIFY PASSWORD =====
router.post("/verify-password", protect, authLimiter, async (req, res) => {
  try {
    const { password } = req.body;

    const user = await User.findById(req.user._id);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    const valid = await bcrypt.compare(password, user.password);

    res.json({
      success: true,
      valid
    });

  } catch (err) {
    console.error("Verify password error:", err);

    res.status(500).json({
      success: false,
      message: "Server error"
    });
  }
});

// // ===== APPLY TO BECOME A VOLUNTEER =====
// router.post("/apply-volunteer", protect, async (req, res) => {
//   try {
//     req.user.volunteerStatus = "pending";
//     await req.user.save();
//     res.json({ success: true, volunteerStatus: "pending" });
//   } catch (err) {
//     console.error("Apply volunteer error:", err);
//     res.status(500).json({ success: false, message: "Server error" });
//   }
// });

// // ===== SEND VOLUNTEER OTP (demo mode — logs to server console) =====
// router.post("/send-volunteer-otp", protect, async (req, res) => {
//   const { email } = req.body;
//   if (!email) return res.status(400).json({ success: false, message: "Email required" });

//   const otp = Math.floor(100000 + Math.random() * 900000).toString();
//   otpStore[email] = { otp, expiresAt: Date.now() + 5 * 60 * 1000 };

//   console.log(`📩 [DEMO MODE] OTP for ${email}: ${otp}`);

//   res.json({ success: true, message: "OTP sent (demo mode — check server console)" });
// });

router.post("/send-volunteer-otp", protect, otpLimiter, async (req, res) => {
  const { email } = req.body || {};
  if (typeof email !== "string" || email.trim().toLowerCase() !== req.user.email) {
    return res.status(400).json({ success: false, message: "Use your account email to verify your application." });
  }
  const otp = randomInt(100000, 1000000).toString();

  // Fix 1B: Save OTP to MongoDB (TTL 10 min) instead of in-memory otpStore
  try {
    await Otp.saveOtp(req.user.email, otp);
  } catch (err) {
    console.error("OTP save error:", err);
    return res.status(500).json({ success: false, message: "Failed to generate OTP" });
  }

  try {
    await transporter.sendMail({
      from: `"SafeCircle" <${process.env.GMAIL_USER}>`,
      to: req.user.email,
      subject: "Your SafeCircle Volunteer Verification Code",
      html: `<p>Your OTP for volunteer registration is:</p><h2>${otp}</h2><p>This code expires in 10 minutes.</p>`,
    });
    res.json({ success: true, message: "OTP sent to your email — check inbox" });
  } catch (err) {
    console.error("Email send error:", err);
    res.status(502).json({ success: false, message: "Could not send the verification email. Please try again." });
  }
});



// ===== VERIFY VOLUNTEER OTP =====
// Fix 1B: Uses MongoDB Otp model — survives server restarts on Render free tier
router.post("/verify-volunteer-otp", protect, otpLimiter, async (req, res) => {
  const { email, otp } = req.body || {};

  if (typeof email !== "string" || email.trim().toLowerCase() !== req.user.email || typeof otp !== "string" || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({ success: false, message: "Enter the six-digit code for your account email." });
  }

  try {
    const valid = await Otp.verifyOtp(req.user.email, otp);
    res.json({ success: true, valid, message: valid ? "OTP verified" : "OTP expired or incorrect" });
  } catch (err) {
    console.error("OTP verify error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ===== APPLY TO BECOME A VOLUNTEER (full form) =====
router.post("/apply-volunteer", protect, async (req, res) => {
  try {
    if (req.user.volunteerStatus === "pending") {
      return res.json({ success: true, volunteerStatus: "pending" });
    }
    if (req.user.role !== "user") {
      return res.status(409).json({ success: false, message: "This account already has responder access." });
    }
    if (!await Otp.hasVerifiedEmail(req.user.email)) {
      return res.status(403).json({ success: false, message: "Verify your account email before applying." });
    }
    const {
      fullName, city, age, availability, transport, languages, note,
      emergencyContactName, emergencyContactPhone, idProof,
    } = req.body || {};

    req.user.volunteerStatus = "pending";
    req.user.volunteerApplication = {
      fullName, city, age, availability, transport, languages, note,
      emergencyContactName, emergencyContactPhone, idProof,
      submittedAt: new Date(),
    };
    await req.user.save();

    res.json({ success: true, volunteerStatus: "pending" });
  } catch (err) {
    console.error("Apply volunteer error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});



module.exports = router;
