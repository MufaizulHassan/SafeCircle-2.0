const router = require("express").Router();

function verificationUnavailable(_req, res) {
  res.set("Cache-Control", "no-store").status(503).json({
    success: false,
    message: "Account verification is temporarily unavailable. Existing users can still sign in.",
  });
}

router.get("/verification/config", (_req, res) => {
  res.set("Cache-Control", "no-store").json({ siteKey: "" });
});
router.use(["/registration", "/contact"], verificationUnavailable);
router.post(["/signup", "/send-volunteer-otp", "/verify-volunteer-otp"], verificationUnavailable);

module.exports = router;
