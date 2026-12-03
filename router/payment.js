const express = require("express");
const payment = require("../controllers/paymentController");
const { protect } = require("../middleware/auth");
const rateLimit = require("../utils/rateLimit");

const router = express.Router();

const checkoutLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 40, message: "Too many payment attempts. Please try again later." });
const verifyLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 120 });
// Webhooks come from the providers' servers; this only stops floods
const webhookLimit = rateLimit({ windowMs: 60 * 1000, max: 300 });

router.get("/options", payment.options);
router.post("/orders/:id/checkout", checkoutLimit, protect, payment.checkout);
router.post("/orders/:id/verify", verifyLimit, protect, payment.verify);

// Stripe signs the exact bytes it sends: this route gets the raw body (server.js leaves it
// out of JSON parsing)
router.post("/webhooks/stripe", webhookLimit, express.raw({ type: () => true, limit: "1mb" }), payment.stripeWebhook);
router.post("/webhooks/paypal", webhookLimit, payment.paypalWebhook);
router.post("/webhooks/mollie", webhookLimit, payment.mollieWebhook);

module.exports = router;
