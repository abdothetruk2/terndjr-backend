const express = require("express");
const { protect, admin } = require("../middleware/auth");
const { getStats, getInventorySummary } = require("../controllers/adminController");
const { getAdminProducts, getAdminProduct } = require("../controllers/productController");
const { getAdminCategories } = require("../controllers/categoryController");
const { listCustomers, getCustomer, updateCustomer } = require("../controllers/customerController");
const { listSubscribers, deleteSubscriber } = require("../controllers/newsletterController");
const { uploadMedia, uploadStatus, MEDIA_TYPES, MAX_BYTES } = require("../controllers/uploadController");
const { translate, translationStatus } = require("../controllers/translateController");
const { refreshRates } = require("../controllers/currencyController");

const router = express.Router();

// Every route below needs a valid token AND role "admin" (checked on the server,
// from the database, on every request).
router.use(protect, admin);

router.get("/stats", getStats);
router.get("/inventory/summary", getInventorySummary);

router.get("/products", getAdminProducts);
router.get("/products/:id", getAdminProduct);

router.get("/categories", getAdminCategories);

router.get("/customers", listCustomers);
router.get("/customers/:id", getCustomer);
router.patch("/customers/:id", updateCustomer);

// Translation of product/category texts (suggestions only, nothing is saved):
// Claude when ANTHROPIC_API_KEY is set, otherwise a free service (MyMemory)
router.get("/translate/status", translationStatus);
router.post("/translate", translate);

// Fetch fresh exchange rates now (they also refresh by themselves)
router.post("/currency/refresh", refreshRates);

router.get("/subscribers", listSubscribers);
router.delete("/subscribers/:id", deleteSubscriber);

// Where uploads go (Cloudinary or the local uploads/ folder) and the size limits
router.get("/uploads/status", uploadStatus);

// Raw image/video body (no multipart), parsed only after the admin check above
router.post(
  "/uploads",
  express.raw({ type: Object.keys(MEDIA_TYPES), limit: MAX_BYTES }),
  uploadMedia
);

module.exports = router;
