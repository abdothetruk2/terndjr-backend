// Welcome gift popup: backend half. The popup itself is the React half
// (src/plugins/welcome-gift); both have the same name, so they are one plugin with one
// switch and one settings form in Admin > Plugins.
//
// The settings are declared in the React half only: the storefront needs their defaults
// (countdown, frequency, texts…) and the dashboard merges the settings of both halves.
// This half reads the two it needs, `coupons` and `products`, and treats a missing value
// as empty.
//
//   GET  /api/plugins/welcome-gift/offer   public, cached for 60 s
//     -> { coupons: [{ code, type, value, minOrderAmount, maxDiscount, expiresAt }],
//          products: [{ id, slug, name, price, old_price, discount, image, images, stock, … }] }
//     Empty before the campaign's start date and after its end date (Admin > Gift card).
//   POST /api/plugins/welcome-gift/event   public { type: "view"|"collect"|"click", count? }
//     counts for the dashboard, per day (limited per visitor)
//   GET  /api/admin/plugins/welcome-gift/api/stats?days=30   admin: the counts + orders that
//     used the gift's codes
//   POST /api/admin/plugins/welcome-gift/api/preview { coupons, products }   admin: the offer
//     unsaved settings would give (the dashboard's preview)
//
// Only the codes listed in the settings are ever sent, and only while they can be used
// (Coupon#statusAt is "active"). A coupon's description is left out on purpose: the
// dashboard says it is "for your team only".
const crypto = require("crypto");
const rateLimit = require("../../utils/rateLimit");

const CODE_PATTERN = /^[A-Z0-9_-]{3,32}$/; // the rule of controllers/couponController.js
const MAX_COUPONS = 10;
const MAX_PRODUCTS = 6;
const MAX_PICKED_IDS = 24; // a few spares, so sold-out picks can be skipped and the row still fills
const CACHE_SECONDS = 60;
const VIDEO = /\.(mp4|webm|mov|m4v)([?#]|$)/i;
const EVENT_TYPES = ["view", "collect", "click"];
const DAY_MS = 24 * 60 * 60 * 1000;

// The campaign's dates (Admin > Gift card > Rules): "before", "after" or "running"
function scheduleState(settings, now = Date.now()) {
  const start = Date.parse(settings.startsAt || "");
  const end = Date.parse(settings.endsAt || "");
  if (Number.isFinite(start) && start > now) return "before";
  if (Number.isFinite(end) && end <= now) return "after";
  return "running";
}

const dayOf = (time) => new Date(time).toISOString().slice(0, 10); // "2026-12-04" (UTC)

// What the deal row needs, nothing internal (no SKU, tags or sales numbers)
const PRODUCT_FIELDS = "id slug name price old_price discount image images stock track_inventory rating reviews_count";

// For sale right now = not "stock tracked and nothing left" (the rule of utils/inventory.js)
const AVAILABLE = { $or: [{ track_inventory: { $ne: true } }, { stock: { $gt: 0 } }] };

// A "list" setting is saved as an array of texts; a hand-made value may be one text
function listOf(value) {
  const items = Array.isArray(value) ? value : String(value ?? "").split(/[\n,]/);
  return items.map((item) => String(item ?? "").trim()).filter(Boolean);
}

function configuredCodes(value) {
  const codes = listOf(value).map((code) => code.toUpperCase()).filter((code) => CODE_PATTERN.test(code));
  return [...new Set(codes)].slice(0, MAX_COUPONS);
}

function configuredIds(value) {
  const ids = listOf(value).filter((id) => /^\d{1,12}$/.test(id)).map(Number);
  return [...new Set(ids)].slice(0, MAX_PICKED_IDS);
}

function publicCoupon(doc) {
  return {
    code: doc.code,
    type: doc.type,
    value: doc.value,
    minOrderAmount: doc.minOrderAmount || 0,
    // A limit only applies to percent coupons (see Coupon#evaluate)
    maxDiscount: doc.type === "percent" && doc.maxDiscount != null ? doc.maxDiscount : null,
    expiresAt: doc.expiresAt ? new Date(doc.expiresAt).toISOString() : null,
  };
}

const isPhoto = (path) => typeof path === "string" && path !== "" && !VIDEO.test(path);

function publicProduct(doc) {
  // The card's photo goes in `image` itself: the storefront's getProductView uses `image`
  // whenever it is a text (even an empty one) and would show a video file as a broken
  // picture. So: the main image if it is a photo, else the first photo of the gallery.
  const photo = (Array.isArray(doc.images) ? doc.images : []).find(isPhoto);
  const image = isPhoto(doc.image) ? doc.image : photo || "";
  return {
    id: doc.id,
    slug: doc.slug,
    name: doc.name,
    price: doc.price,
    old_price: doc.old_price ?? null,
    discount: doc.discount ?? 0,
    image,
    images: photo ? [photo] : [],
    stock: doc.stock ?? 0,
    track_inventory: typeof doc.track_inventory === "boolean" ? doc.track_inventory : null,
    rating: doc.rating ?? null,
    reviews_count: doc.reviews_count ?? 0,
  };
}

function register(api) {
  const { Coupon, Product, Order } = api.models;
  // One row per day: how often the popup was shown, codes were collected, links were clicked
  const Day = api.model("Day", {
    day: { type: String, required: true, unique: true },
    view: { type: Number, default: 0 },
    collect: { type: Number, default: 0 },
    click: { type: Number, default: 0 },
  });

  // The listed codes that can be used right now, in the order the admin listed them
  async function activeCoupons(codes, now) {
    if (!codes.length) return [];
    const docs = await Coupon.find({ code: { $in: codes } });
    const byCode = new Map(docs.map((doc) => [doc.code, doc]));
    return codes
      .map((code) => byCode.get(code))
      .filter((doc) => doc && doc.statusAt(now) === "active")
      .map(publicCoupon);
  }

  // The products picked in the settings (in that order), or else, automatically: the biggest
  // discounts first, then featured products, then the newest. Visible and in stock only.
  async function dealProducts(ids) {
    const base = { is_active: { $ne: false }, ...AVAILABLE };
    if (ids.length) {
      const docs = await Product.find({ ...base, id: { $in: ids } }).select(PRODUCT_FIELDS).lean();
      const byId = new Map(docs.map((doc) => [doc.id, doc]));
      return ids.map((id) => byId.get(id)).filter(Boolean).slice(0, MAX_PRODUCTS).map(publicProduct);
    }
    // Automatic picks need a photo: a deal card without a picture looks broken
    base.$and = [{ $or: [{ image: { $nin: ["", null] } }, { "images.0": { $exists: true } }] }];
    const steps = [
      [{ discount: { $gt: 0 } }, { discount: -1, id: 1 }],
      [{ featured: true }, { created_at: -1, id: -1 }],
      [{}, { created_at: -1, id: -1 }],
    ];
    const picked = [];
    for (const [filter, sort] of steps) {
      if (picked.length >= MAX_PRODUCTS) break;
      const docs = await Product.find({ ...base, ...filter, id: { $nin: picked.map((p) => p.id) } })
        .select(PRODUCT_FIELDS)
        .sort(sort)
        .limit(MAX_PRODUCTS - picked.length)
        .lean();
      picked.push(...docs);
    }
    return picked.map(publicProduct);
  }

  api.router.get("/offer", async (req, res) => {
    // Outside the campaign's dates there is nothing to show (whatever a visitor's page thinks)
    if (scheduleState(api.settings) !== "running") return res.json({ coupons: [], products: [] });
    const codes = configuredCodes(api.settings.coupons);
    const ids = configuredIds(api.settings.products);
    // Keyed by the settings and the cache generation, so a saved change (a product hidden, a
    // coupon edited) shows at once instead of after the minute
    const hash = crypto.createHash("sha1").update(JSON.stringify([codes, ids])).digest("hex").slice(0, 16);
    const gen = typeof api.cache.generation === "function" ? await api.cache.generation() : 0;
    const key = `welcome-gift:offer:g${gen}:${hash}`;
    let offer = await api.cache.get(key);
    if (!offer) {
      const [coupons, products] = await Promise.all([activeCoupons(codes, new Date()), dealProducts(ids)]);
      offer = { coupons, products };
      await api.cache.set(key, offer, CACHE_SECONDS);
    }
    // A cached answer can outlive a coupon's end date by up to a minute: drop it then
    const now = Date.now();
    const coupons = offer.coupons.filter((c) => !c.expiresAt || Date.parse(c.expiresAt) > now);
    res.json({ coupons, products: offer.products });
  });

  // Counted from the visitors' browsers: at most 60 events per visitor in 10 minutes, so a
  // script can't blow the numbers up
  const eventLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 60 });
  api.router.post("/event", eventLimit, async (req, res) => {
    const { type, count } = req.body ?? {};
    if (!EVENT_TYPES.includes(type)) throw api.error(400, "Unknown event");
    const n = Math.min(10, Math.max(1, Number.parseInt(count, 10) || 1));
    await Day.updateOne({ day: dayOf(Date.now()) }, { $inc: { [type]: n } }, { upsert: true });
    res.status(204).end();
  });

  // The dashboard's numbers for the last `days` days (today included)
  api.adminRouter.get("/stats", async (req, res) => {
    const days = Math.min(365, Math.max(1, Number.parseInt(req.query.days, 10) || 30));
    const since = new Date(Date.now() - (days - 1) * DAY_MS);
    since.setUTCHours(0, 0, 0, 0);
    const rows = await Day.find({ day: { $gte: dayOf(since) } }).sort({ day: 1 }).lean();
    const totals = { view: 0, collect: 0, click: 0 };
    for (const row of rows) for (const key of EVENT_TYPES) totals[key] += row[key] || 0;

    // Orders that used one of the codes the gift shows now (typed in or from the gift)
    const codes = configuredCodes(api.settings.coupons);
    let orders = { count: 0, discount: 0, revenue: 0 };
    if (codes.length) {
      const [sum] = await Order.aggregate([
        { $match: { "coupon.code": { $in: codes }, status: { $ne: "cancelled" }, createdAt: { $gte: since } } },
        { $group: { _id: null, count: { $sum: 1 }, discount: { $sum: { $ifNull: ["$discount", 0] } }, revenue: { $sum: { $ifNull: ["$totalPrice", 0] } } } },
      ]);
      if (sum) orders = { count: sum.count, discount: Math.round(sum.discount * 100) / 100, revenue: Math.round(sum.revenue * 100) / 100 };
    }
    res.json({
      days,
      since: since.toISOString(),
      totals,
      daily: rows.map((row) => ({ day: row.day, view: row.view || 0, collect: row.collect || 0, click: row.click || 0 })),
      orders,
      codes,
    });
  });

  // What the popup would show with these (unsaved) coupons and deal products
  api.adminRouter.post("/preview", async (req, res) => {
    const body = req.body ?? {};
    const [coupons, products] = await Promise.all([
      activeCoupons(configuredCodes(body.coupons), new Date()),
      dealProducts(configuredIds(body.products)),
    ]);
    res.json({ coupons, products });
  });
}

module.exports = { register, configuredCodes, configuredIds, publicCoupon, publicProduct, scheduleState };
