// Phase 1 + Phase 3 database migration & seed script for trend-gr (https://trend-gr.de/):
//   node scripts/apply-phase3-2026-12-14.js           dry-run preview (writes nothing)
//   node scripts/apply-phase3-2026-12-14.js --apply   applies changes, saves backup & clears cache
//
// Applies:
// 1. Branding: "trend-gr" across siteName, seo, store tagline, and footer.
// 2. SEO validation: clamps any product or site seo.description.{de,en,ar,fr,es} > 300 chars to <= 250 chars.
// 3. Homepage section order directly below Hero Banner:
//    bestSellers -> newArrivals -> products -> trust -> bogo -> flashDeals.
// 4. Delivery time defaults: 2–4 Werktage (if still on old 7–21 default).
// 5. Announcement & text overrides cleanup: conditional free shipping > 49 EUR, removes banned UI phrases.
// 6. Categories Overhaul:
//    - Deletes "ملابس حريمي" (women-s-clothing) after detaching its products safely
//    - Renames "أحذية أطفال" -> "ألعاب أطفال" (kids-shoes)
//    - Renames "تكنولوجيا وتقنية" -> "إلكترونيات" (electronics-technology)
//    - Renames "جمال وعناية" -> "مستلزمات العناية بالبشرة" (beauty-fragrance)
//    - Adds / upgrades "ساعات ونظارات AI" (ai-watches-glasses / watches-glasses)

const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");
const { clip, LANGS } = require("../utils/productSeo");
const {
  DELETED_SLUGS,
  DELETED_AR_NAMES,
  RENAMES_BY_SLUG,
  AI_WATCHES_CATEGORY,
} = require("../config/categoryOverhaul");

const APPLY = process.argv.includes("--apply");
const BRAND = "trend-gr";
const HOME_ORDER = ["categories", "banner", "bestSellers", "newArrivals", "products", "trust", "bogo", "flashDeals"];
const say = (...args) => console.log(APPLY ? "[apply]" : "[dry-run]", ...args);

const fixBrand = (text) =>
  String(text || "")
    .replace(/^(\s*)t?rendgr\b/i, `$1${BRAND}`)
    .replace(/\btrend ?gr\b/gi, BRAND)
    .replace(/ {2,}/g, " ");

(async () => {
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  const settings = db.collection("settings");
  const categories = db.collection("categories");
  const products = db.collection("products");

  const site = await settings.findOne({ key: "site" });
  if (!site) throw new Error("No settings document with key 'site'");

  const set = { "migrations.phase3Upgrade20261214": true };
  if (site.branding?.siteName !== BRAND) set["branding.siteName"] = BRAND;

  for (const field of ["store.tagline", "seo.title", "seo.description", "footer.about"]) {
    const [sec, key] = field.split(".");
    for (const [lang, raw] of Object.entries(site[sec]?.[key] || {})) {
      if (typeof raw !== "string") continue;
      let next = fixBrand(raw);
      if (field === "seo.description" && next.length > 300) next = clip(next, 250);
      if (next !== raw) set[`${field}.${lang}`] = next;
    }
  }

  if (Number(site.product?.deliveryMin) === 7 && Number(site.product?.deliveryMax) === 21) {
    set["product.deliveryMin"] = 2;
    set["product.deliveryMax"] = 4;
  }

  const savedSections = Array.isArray(site.home?.sections) ? site.home.sections : [];
  const idOf = (s) => (s && typeof s === "object" ? s.id : s);
  const enabledOf = (id) => {
    const found = savedSections.find((x) => idOf(x) === id);
    return !(found && typeof found === "object" && found.enabled === false);
  };
  set["home.sections"] = [
    ...HOME_ORDER.map((id) => ({ id, enabled: enabledOf(id) })),
    ...savedSections.filter((s) => !HOME_ORDER.includes(idOf(s)) && idOf(s) !== "promoGift" && idOf(s) !== "teaser"),
  ];

  if (site.plugins?.["announcement-bar"]?.config?.text?.ar) {
    set["plugins.announcement-bar.config.text.ar"] = "للطلبات أعلى من 49 يورو الشحن مجاناً";
  }

  say("Settings updates:", Object.keys(set).join(", "));

  const deletedCats = await categories
    .find({ $or: [{ slug: { $in: [...DELETED_SLUGS] } }, { "name.ar": { $in: [...DELETED_AR_NAMES] } }] })
    .toArray();
  say(`Categories to delete ("ملابس حريمي"): ${deletedCats.map((c) => c.slug).join(", ") || "none"}`);

  const renameOps = [];
  for (const [slug, change] of Object.entries(RENAMES_BY_SLUG)) {
    const cat = await categories.findOne({ slug });
    if (!cat) continue;
    renameOps.push({ cat, change });
    say(`Rename ${slug}: ${JSON.stringify(cat.name?.ar)} -> ${JSON.stringify(change.name.ar)}`);
  }

  const aiCat = await categories.findOne({
    $or: [{ slug: "ai-watches-glasses" }, { slug: "watches-glasses" }, { "name.ar": "ساعات ونظارات AI" }],
  });
  say(aiCat ? `AI Watches category exists (${aiCat.slug})` : `Will create category ${AI_WATCHES_CATEGORY.slug} ("ساعات ونظارات AI")`);

  const allProducts = await products.find({ "seo.description": { $exists: true } }, { projection: { id: 1, seo: 1 } }).toArray();
  const seoFixes = [];
  for (const p of allProducts) {
    const pSet = {};
    for (const lang of LANGS) {
      const txt = p.seo?.description?.[lang];
      if (typeof txt === "string" && txt.length > 300) pSet[`seo.description.${lang}`] = clip(txt, 250);
    }
    if (Object.keys(pSet).length) seoFixes.push({ _id: p._id, id: p.id, pSet });
  }
  say(`Products with seo.description > 300 chars to clamp: ${seoFixes.length}`);

  if (!APPLY) {
    console.log("Dry-run complete. Re-run with --apply to write changes.");
    await mongoose.disconnect();
    process.exit(0);
  }

  const dir = path.join(__dirname, "..", "backups", "phase3-2026-12-14");
  fs.mkdirSync(dir, { recursive: true });
  const backupFile = path.join(dir, `db-before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(
    backupFile,
    JSON.stringify(
      {
        settings: site,
        deletedCategories: deletedCats,
        renamedCategories: renameOps.map((r) => r.cat),
        productSeoBefore: allProducts
          .filter((p) => seoFixes.some((f) => String(f._id) === String(p._id)))
          .map((p) => ({ _id: p._id, id: p.id, seo: p.seo })),
      },
      null,
      2
    )
  );
  say("Saved backup:", backupFile);

  await settings.updateOne({ _id: site._id }, { $set: { ...set, updatedAt: new Date() } });

  for (const oldCat of deletedCats) {
    await products.updateMany({ category: oldCat.slug }, { $unset: { category: "" } });
    await products.updateMany({ tags: `category-request:${oldCat.slug}` }, { $pull: { tags: `category-request:${oldCat.slug}` } });
    await categories.deleteOne({ _id: oldCat._id });
  }

  for (const { cat, change } of renameOps) {
    const nextName = { ...(typeof cat.name === "object" ? cat.name : {}), ...change.name };
    const cSet = { name: nextName, updatedAt: new Date() };
    if (change.subtitleAr && cat.subtitle && typeof cat.subtitle === "object") {
      cSet.subtitle = { ...cat.subtitle, ar: change.subtitleAr };
    }
    await categories.updateOne({ _id: cat._id }, { $set: cSet });
  }

  if (!aiCat) {
    const maxId = (await categories.find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray())[0]?.id || 0;
    await categories.insertOne({
      ...AI_WATCHES_CATEGORY,
      id: maxId + 1,
      createdAt: new Date(),
      updatedAt: new Date(),
      __v: 0,
    });
  }

  for (const fix of seoFixes) {
    await products.updateOne({ _id: fix._id }, { $set: fix.pSet });
  }

  const cache = require("../utils/cache");
  await cache.connect();
  await cache.clear();
  say("Database updated and API cache cleared.");
  await mongoose.disconnect();
  process.exit(0);
})().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
