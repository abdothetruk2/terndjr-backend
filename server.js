require("dotenv").config();

const express = require("express");
const mongoose = require("mongoose");

const authRoutes = require("./router/user");
const productRoutes = require("./router/product");
const orderRoutes = require("./router/order");
const categoryRoutes = require("./router/category");
const couponRoutes = require("./router/coupon");
const welcomeCouponRoutes = require("./router/welcomeCoupon");
const adminRoutes = require("./router/admin");
const newsletterRoutes = require("./router/newsletter");
const currencyRoutes = require("./router/currency");
const paymentRoutes = require("./router/payment");
const payments = require("./utils/payments");
const mail = require("./utils/mail");
const { corsOriginHandler } = require("./utils/urls");
const { UPLOAD_DIR, COPY_FOLDERS, ensureCopy } = require("./utils/mediaStorage");
const { languageMiddleware } = require("./utils/lang");
const cache = require("./utils/cache");
const plugins = require("./utils/plugins");
const { getPublicSettings, initPluginState, migrateSettings } = require("./controllers/settingsController");
const cors = require("cors");
const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/trendgr";

// Frontend origins allowed to call the API: comma-separated CORS_ORIGIN in .env (utils/urls.js)

if (!process.env.JWT_SECRET) {
  console.error("JWT_SECRET is not set in .env");
  process.exit(1);
}

const app = express();

// Render (like most hosts) runs the app behind a proxy. Trusting it makes req.ip
// the visitor's address, which the rate limits rely on. TRUST_PROXY overrides it
// (a hop count such as "2", or "false" to turn it off).
const trustProxy = process.env.TRUST_PROXY ?? (process.env.RENDER ? "1" : "false");
if (trustProxy !== "false") app.set("trust proxy", /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

app.use(cors({
  origin: corsOriginHandler,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  credentials: true,
  exposedHeaders: ["X-Total-Count"], // lets the frontend read the total of a paginated list
}));
// Large JSON bodies only where they are needed (bulk import, appearance settings);
// those routes parse their own body after the admin check (router/admin.js).
const LARGE_JSON_ROUTES = new Set(["/api/admin/import/commit", "/api/admin/settings", "/api/admin/products/from-html", "/api/admin/products/bulk-from-url/preview", "/api/admin/products/bulk-from-url/commit"]);
// Stripe signs the raw bytes of its webhook: that route reads the body itself (router/payment.js)
const RAW_BODY_ROUTES = new Set(["/api/payments/webhooks/stripe"]);
const jsonParser = express.json();
app.use((req, res, next) => (LARGE_JSON_ROUTES.has(req.path) || RAW_BODY_ROUTES.has(req.path) ? next() : jsonParser(req, res, next)));
app.use(express.urlencoded({ extended: true }));
app.use(languageMiddleware); // req.lang: en | de | ar (Accept-Language)

// Any successful change drops the cached answers (utils/cache.js)
app.use(["/api/products", "/api/categories", "/api/admin", "/api/orders", "/api/coupons", "/api/plugins"], cache.invalidateOnWrite);

// Routes

app.use("/api/auth", authRoutes);
app.use("/api/products", cache.cacheResponse({ publicRoute: true }), productRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/categories", cache.cacheResponse({ publicRoute: true }), categoryRoutes);
app.use("/api/coupons", couponRoutes);
app.use("/api/welcome-coupon", welcomeCouponRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/newsletter", newsletterRoutes);
app.use("/api/currency", currencyRoutes);
app.use("/api/payments", paymentRoutes);

// Store appearance (colors, fonts, logo, banner, custom code) and plugin switches
app.get("/api/settings", cache.cacheResponse({ publicRoute: true }), getPublicSettings);

// Search engines: every public page, category and product (controllers/sitemapController.js)
// (/sitemap2.xml: the address an older, hand-made sitemap had in Search Console; it now
// gets the same, always current sitemap)
app.get(["/sitemap.xml", "/sitemap2.xml", "/api/sitemap.xml"], require("./controllers/sitemapController").getSitemap);

// Backend plugins (plugins/<name>/): public routes at /api/plugins/<name>/...
plugins.load(app);
// Public values a plugin stored under "public.*" keys (also for React-only plugins)
app.get("/api/plugins/:plugin/_store/:key", require("./controllers/pluginStoreController").getPublicKey);
app.use("/api/plugins/:plugin", plugins.publicHandler);

// Images and videos uploaded from the admin dashboard (POST /api/admin/uploads), and the
// WebP copies of the photos in uploads/w320 … uploads/w960 (see utils/mediaStorage.js)
const UPLOAD_HEADERS = { maxAge: "30d", immutable: true }; // file names are random and never reused
app.use("/uploads", express.static(UPLOAD_DIR, {
  index: false,
  ...UPLOAD_HEADERS,
  setHeaders: (res) => res.set("X-Content-Type-Options", "nosniff"),
}));
// A copy that doesn't exist yet (a photo uploaded before copies were made): made now, once
app.get("/uploads/:folder/:file", async (req, res, next) => {
  if (!COPY_FOLDERS.includes(req.params.folder)) return next();
  try {
    const file = await ensureCopy(req.params.folder, req.params.file);
    if (!file) return next();
    res.set("X-Content-Type-Options", "nosniff");
    res.sendFile(file, UPLOAD_HEADERS, (err) => { if (err && !res.headersSent) next(); });
  } catch (err) {
    console.warn(`Copy ${req.params.folder}/${req.params.file} could not be made: ${err.message}`);
    next();
  }
});

// The storefront's pages, each with its own head for search engines and link previews
// (controllers/seoPageController.js). nginx sends page addresses here (location @page);
// /api and /uploads never come here.
app.get(/^\/(?!api(?:\/|$)|uploads\/)/, require("./controllers/seoPageController").servePage);

// 404 for unknown routes
app.use((req, res) => {
  res.status(404).json({ message: `Route ${req.method} ${req.originalUrl} not found` });
});

// Central error handler (Express 5 forwards async errors here)
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  let status = err.status || err.statusCode || 500;
  let message = err.message || "Server error";

  if (err.name === "ValidationError") status = 400;
  if (err.name === "CastError") {
    status = 400;
    message = `Invalid ${err.path}`;
  }
  if (err.code === 11000) {
    status = 409;
    message = `Duplicate value for: ${Object.keys(err.keyValue || {}).join(", ")}`;
  }
  if (err.type === "entity.too.large") {
    // Name the limit that refused the body (each route sets its own; photos and videos
    // keep theirs in uploadController), and leave a line in the log: a 413 otherwise
    // shows nowhere, and the route in the log is what tells which limit was too small.
    const limit = Number(err.limit) || 0;
    const size = limit >= 1024 * 1024 ? `${Math.round(limit / 1048576)} MB` : `${Math.round(limit / 1024)} KB`;
    message = `The request is too large (max ${size})`;
    console.warn(`${req.method} ${req.originalUrl.split("?")[0]} -> 413 body too large (max ${size})`);
  }
  if (err.type === "entity.parse.failed") message = "The request body is not valid JSON";

  if (status >= 500 && !err.expose) {
    console.error(err);
    message = "Server error"; // never send internal details to the client
  } else if (status >= 500) {
    // Another service failed (utils/httpError.js): one line for the log, with what only the
    // server may see (err.detail: e.g. the network error and the website's name)
    console.warn(`${req.method} ${req.originalUrl.split("?")[0]} -> ${status} ${message}${err.detail ? ` (${err.detail})` : ""}`);
  }
  res.status(status).json({ message });
});

async function start() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log("MongoDB connected");
    await migrateSettings().catch((err) => console.warn("Settings could not be updated to the new format:", err.message));
    await initPluginState();
    // Plugin on/off state is also re-read every minute (edits made straight in the
    // database, or by another server instance, are picked up)
    setInterval(() => initPluginState().catch(() => {}), 60 * 1000).unref();
    // Online payments: confirms payments whose webhook never came, and cancels orders not
    // paid within the hold time (Admin > Payments), so their stock is free again
    const checkPayments = () => payments.reconcile().catch((err) => console.warn("Payment check failed:", err.message));
    setTimeout(checkPayments, 60 * 1000).unref();
    setInterval(checkPayments, 5 * 60 * 1000).unref();
    await cache.connect();
    // Order emails: receipt, contract confirmation, shop copies (utils/mail)
    mail.init();
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  } catch (err) {
    console.error("Failed to connect to MongoDB:", err.message);
    process.exit(1);
  }
}

start();
