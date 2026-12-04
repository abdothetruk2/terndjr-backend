const express = require("express");
const { getWelcomeOffer, claimWelcomeCoupon, quoteWelcome } = require("../controllers/welcomeCouponController");
const { optionalUser } = require("../middleware/auth");
const rateLimit = require("../utils/rateLimit");

// The welcome coupon popup: visitors and signed-in customers (who are told apart)
const router = express.Router();
router.use(optionalUser);
router.get("/", getWelcomeOffer);
router.post("/", rateLimit({ windowMs: 10 * 60 * 1000, max: 20, message: "Too many requests. Please wait a moment and try again." }), claimWelcomeCoupon);
router.post("/quote", rateLimit({ windowMs: 10 * 60 * 1000, max: 120, message: "Too many requests. Please wait a moment and try again." }), quoteWelcome);

module.exports = router;
