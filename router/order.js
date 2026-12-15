const express = require("express");
const {
  quoteOrder,
  createOrder,
  getMyOrders,
  getOrderById,
  cancelOrder,
  claimOrderGift,
  getAllOrders,
  updateOrderStatus,
  updatePaymentStatus,
  withdrawOrder,
} = require("../controllers/orderController");
const { protect, admin, optionalUser } = require("../middleware/auth");
const rateLimit = require("../utils/rateLimit");

const router = express.Router();

const placeOrderLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 30, message: "Too many orders from this connection. Please try again later." });
const quoteLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 300 });
const withdrawalLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 15, message: "Too many requests. Please wait a moment and try again." });

// Withdrawal function ("Withdraw from contract here"): open without signing in, by law
router.post("/withdrawal", withdrawalLimit, optionalUser, withdrawOrder);

router.use(protect); // every other order route requires login

router.post("/quote", quoteLimit, quoteOrder);
router.post("/", placeOrderLimit, createOrder);
router.get("/my-orders", getMyOrders); // must stay before "/:id"
router.get("/", admin, getAllOrders);
router.get("/:id", getOrderById);
router.patch("/:id/cancel", cancelOrder);
router.patch("/:id/gift", claimOrderGift);
router.patch("/:id/status", admin, updateOrderStatus);
router.patch("/:id/payment", admin, updatePaymentStatus);

module.exports = router;
