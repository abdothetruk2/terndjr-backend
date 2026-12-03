const express = require("express");
const {
  register, login, logout, me, updateMe, resetPassword, googleLogin, facebookLogin, authOptions,
  facebookDataDeletion, facebookDeletionStatus,
} = require("../controllers/authController");
const { protect } = require("../middleware/auth");
const rateLimit = require("../utils/rateLimit");

const router = express.Router();

// New accounts per client IP (failed logins have their own limiter in the controller)
router.post("/register", rateLimit({ windowMs: 60 * 60 * 1000, max: 20, message: "Too many new accounts from this connection. Please try again later." }), register);
router.post("/login", login);
// Sign in with Google (ID token from Google Identity Services) and the sign-in options
const socialLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: "Too many sign-in attempts. Please try again later." });
router.post("/google", socialLimit, googleLogin);
router.post("/facebook", socialLimit, facebookLogin);
// Meta's data deletion callback (signed by Meta) and the status of a request
router.post("/facebook/data-deletion", socialLimit, facebookDataDeletion);
router.get("/facebook/data-deletion/:code", facebookDeletionStatus);
router.get("/options", authOptions);
router.post("/logout", protect, logout);
router.get("/me", protect, me);
router.patch("/me", protect, updateMe);
router.post("/resetPassword", protect, resetPassword);

module.exports = router;
