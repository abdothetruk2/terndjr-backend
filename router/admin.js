const express = require("express");
const { protect, admin } = require("../middleware/auth");
const { getStats, getInventorySummary } = require("../controllers/adminController");
const { getAdminProducts, getAdminProduct } = require("../controllers/productController");
const { getAdminCategories } = require("../controllers/categoryController");
const { listCustomers, getCustomer, updateCustomer } = require("../controllers/customerController");
const { listSubscribers, deleteSubscriber } = require("../controllers/newsletterController");
const { uploadMedia, uploadFromUrl, uploadStatus, MEDIA_TYPES, MAX_BYTES } = require("../controllers/uploadController");
const { productFromUrl, productFromHtml, testShopify } = require("../controllers/productFromUrlController");
const bulkUrlImport = require("../controllers/bulkUrlImportController");
const googleSearch = require("../controllers/googleSearchController");
const apify = require("../controllers/apifyController");
const { translate, translationStatus, testDeepl } = require("../controllers/translateController");
const { refreshRates } = require("../controllers/currencyController");
const settings = require("../controllers/settingsController");
const payments = require("../controllers/paymentController");
const mail = require("../controllers/mailController");
const media = require("../controllers/mediaController");
const importer = require("../controllers/importController");
const bulk = require("../controllers/bulkController");
const cache = require("../utils/cache");
const rateLimit = require("../utils/rateLimit");
const plugins = require("../utils/plugins");
const pluginStore = require("../controllers/pluginStoreController");
const { giftStats } = require("../controllers/orderController");

const router = express.Router();

// Every route below needs a valid token AND role "admin" (checked on the server,
// from the database, on every request).
router.use(protect, admin);

router.get("/stats", getStats);
router.get("/inventory/summary", getInventorySummary);

router.get("/products/export", bulk.exportProducts); // before "/products/:id"
router.post("/products/bulk", express.json({ limit: "1mb" }), bulk.bulkProducts);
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
router.post("/translate/test", testDeepl);

// Shopify Admin API key check (Admin > Sign-in & services, Shopify panel)
router.post("/shopify/test", testShopify);

// Apify token: in use? and a check that costs no Apify credit (Admin > Sign-in & services, Apify panel)
router.get("/apify/status", apify.status);
router.post("/apify/test", apify.test);

// Fetch fresh exchange rates now (they also refresh by themselves)
router.post("/currency/refresh", refreshRates);

// Payments: which providers work, the webhook URLs to paste, and a key check
router.get("/payments", payments.adminStatus);
router.post("/payments/test", payments.adminTest);

// Email: which service sends the order emails, and a test email (at most 30 in 10 minutes)
router.get("/mail", mail.status);
router.post("/mail/test", rateLimit({ windowMs: 10 * 60 * 1000, max: 30, message: "Too many test emails. Please wait a few minutes." }), mail.test);

// Free gifts (Admin > Free gifts; the gifts themselves are the settings section "gifts")
router.get("/gifts/stats", giftStats);

// Appearance: colors, fonts, logo, banner, custom code
router.get("/settings", settings.getAdminSettings);
router.put("/settings", express.json({ limit: "1mb" }), settings.updateSettings);

// Plugins: list, turn on/off, configure; admin routes of a plugin at /plugins/<name>/api/...
router.get("/plugins", settings.listPlugins);
router.put("/plugins/:name", settings.updatePlugin);
// Key-value storage of a plugin (used by React plugin pages: usePluginStore)
router.get("/plugins/:name/store", pluginStore.listKeys);
router.get("/plugins/:name/store/:key", pluginStore.getKey);
router.put("/plugins/:name/store/:key", express.json({ limit: "300kb" }), pluginStore.putKey);
router.delete("/plugins/:name/store/:key", pluginStore.deleteKey);
router.use("/plugins/:plugin/api", plugins.adminHandler);

// Media manager: files, where each image is used, replace a path everywhere
router.get("/media", media.listMedia);
router.get("/media/references", media.getReferences);
router.post("/media/replace", media.replaceMedia);
router.delete("/media", media.deleteMedia);
router.post("/media/delete", media.deleteMany);
router.post("/media/attach", bulk.attachMedia);

// Bulk product import from Excel / CSV / Word / PDF
router.get("/import/template.xlsx", importer.template);
router.post("/import/parse", express.raw({ type: () => true, limit: "25mb" }), importer.parse);
router.post("/import/commit", express.json({ limit: "10mb" }), importer.commit);

// Response cache (Redis or memory)
router.get("/cache", async (req, res) => res.json(await cache.info()));
router.post("/cache/clear", async (req, res) => {
  await cache.clear();
  res.json(await cache.info());
});

router.get("/subscribers", listSubscribers);
router.delete("/subscribers/:id", deleteSubscriber);

// Where uploads go (this server's uploads folder), whether photos are optimized, size limits
router.get("/uploads/status", uploadStatus);

// Raw image/video body (no multipart), parsed only after the admin check above.
// Photos are optimized on this server (utils/imageOptimizer.js).
router.post(
  "/uploads",
  express.raw({ type: Object.keys(MEDIA_TYPES), limit: MAX_BYTES }),
  uploadMedia
);

// Copy a photo (or video) from a web address: the server downloads it (utils/remoteMedia.js)
router.post(
  "/uploads/from-url",
  rateLimit({ windowMs: 10 * 60 * 1000, max: 150, message: "Too many photos copied from the web at once. Please wait a few minutes." }),
  uploadFromUrl
);

// Read a product page of another shop for "Fill from a product page" (saves nothing)
router.post(
  "/products/from-url",
  rateLimit({ windowMs: 10 * 60 * 1000, max: 60, message: "Too many product pages read at once. Please wait a few minutes." }),
  productFromUrl
);
// The same from a product page's code the admin pasted (shops that refuse the store's
// reader). Its large body is read only here, after the admin check (server.js
// LARGE_JSON_ROUTES); the dashboard sends at most 32 million characters of page code
// (Facebook's pages are large), which JSON-escaped needs up to about 64 MB.
router.post(
  "/products/from-html",
  rateLimit({ windowMs: 10 * 60 * 1000, max: 60, message: "Too many product pages read at once. Please wait a few minutes." }),
  express.json({ limit: "64mb" }),
  productFromHtml
);

// Bulk add from links (Admin > Add from URLs): read many product pages (or one listing
// page's products) for a preview, then save the checked ones. Reading saves nothing;
// saving copies the photos into uploads/ and remembers each source page.
router.post(
  "/products/bulk-from-url/preview",
  rateLimit({ windowMs: 10 * 60 * 1000, max: 60, message: "Too many product pages read at once. Please wait a few minutes." }),
  express.json({ limit: "64mb" }), // pasted page code, as /products/from-html above
  bulkUrlImport.preview
);
router.post(
  "/products/bulk-from-url/commit",
  rateLimit({ windowMs: 10 * 60 * 1000, max: 30, message: "Too many products added from links at once. Please wait a few minutes." }),
  express.json({ limit: "10mb" }),
  bulkUrlImport.commit
);

// Google search by a product's name (photos and product pages) through the search service
// set in Admin > Sign-in & services (a search saves nothing; every new one uses a credit
// there). The key can also be typed in the product form: tested, then saved (/key).
router.get("/google-search/status", googleSearch.status);
router.post(
  "/google-search",
  // Searches run as the admin types (a pause of 0.7 s), so the limit is generous
  rateLimit({ windowMs: 10 * 60 * 1000, max: 200, message: "Too many Google searches at once. Please wait a few minutes." }),
  googleSearch.search
);
router.post(
  "/google-search/test",
  rateLimit({ windowMs: 10 * 60 * 1000, max: 10, message: "Too many tests at once. Please wait a few minutes." }),
  googleSearch.test
);
router.post(
  "/google-search/key",
  rateLimit({ windowMs: 10 * 60 * 1000, max: 10, message: "Too many tests at once. Please wait a few minutes." }),
  googleSearch.saveKey
);

module.exports = router;
