// Database part of the storefront changes of 2026-12-11 (brand name, home sections, categories).
//
//   node scripts/storefront-changes-2026-12-11.js                 shows what would change, writes nothing
//   node scripts/storefront-changes-2026-12-11.js --apply         makes the changes below
//   ... --apply --move-womens-to=pet-care                         also moves the products of
//                                                                 "ملابس حريمي" (women-s-clothing) to
//                                                                 that category and then removes it
//
// Before writing it saves the settings, the touched categories and products to
// backups/storefront-changes-2026-12-11/db-before-<time>.json. No product is ever deleted.
// Afterwards it clears the API cache (restart the API too: pm2 restart 0).
const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");

const APPLY = process.argv.includes("--apply");
const MOVE_TO = (process.argv.find((a) => a.startsWith("--move-womens-to=")) || "").split("=")[1] || "";
const BRAND = "trend-gr";
// (the order of 2026-12-12: under the banner best sellers, newly arrived, latest products, then 1+1)
const HOME_SECTIONS = ["categories", "banner", "bestSellers", "newArrivals", "products", "bogo", "flashDeals", "promoGift", "trust", "teaser"];

// Only the names change; slugs stay, because products and links use them
const RENAMES = {
  "kids-shoes": {
    name: { ar: "ألعاب أطفال", en: "Kids' Toys", de: "Kinderspielzeug", fr: "Jouets pour enfants", es: "Juguetes infantiles", tr: "Çocuk Oyuncakları", he: "צעצועי ילדים" },
    // its Arabic subtitle spoke of shoes; the same neutral line as the other languages
    subtitleAr: "منتجات مختارة وعروض يومية",
  },
  "electronics-technology": {
    name: { ar: "إلكترونيات", en: "Electronics", de: "Elektronik", fr: "Électronique", es: "Electrónica", tr: "Elektronik", he: "אלקטרוניקה" },
  },
  "beauty-fragrance": {
    name: { ar: "مستلزمات العناية بالبشرة", en: "Skincare", de: "Hautpflege", fr: "Soins de la peau", es: "Cuidado de la piel", tr: "Cilt Bakımı", he: "טיפוח העור" },
  },
};
const NEW_CATEGORY = {
  slug: "watches-glasses",
  name: { ar: "ساعات ونظارات", en: "Watches & Glasses", de: "Uhren & Brillen", fr: "Montres et lunettes", es: "Relojes y gafas", tr: "Saatler ve Gözlükler", he: "שעונים ומשקפיים" },
};
const WOMENS = "women-s-clothing";

const say = (...a) => console.log(APPLY ? "" : "[dry run]", ...a);
const inCategory = (slug) => ({ $or: [{ category: slug }, { tags: `category-request:${slug}` }] });

(async () => {
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  const settings = db.collection("settings");
  const categories = db.collection("categories");
  const products = db.collection("products");

  const site = await settings.findOne({ key: "site" });
  if (!site) throw new Error("No settings document with key 'site'");
  const womens = await categories.findOne({ slug: WOMENS });
  const womensProducts = womens ? await products.find(inCategory(WOMENS), { projection: { id: 1, name: 1, category: 1, tags: 1 } }).toArray() : [];
  const target = MOVE_TO ? await categories.findOne({ slug: MOVE_TO }) : null;
  if (MOVE_TO && !target) throw new Error(`No category with slug ${MOVE_TO}`);

  // ---- settings
  const set = {};
  if (site.branding?.siteName !== BRAND) set["branding.siteName"] = BRAND;
  for (const lang of Object.keys(site.store?.tagline || {})) if (/^trend\s?-?gr$/i.test(site.store.tagline[lang] || "")) set[`store.tagline.${lang}`] = BRAND;
  for (const lang of Object.keys(site.seo?.title || {})) if (/^trend\s?-?gr$/i.test(site.seo.title[lang] || "")) set[`seo.title.${lang}`] = BRAND;
  const fix = (text) => String(text).replace(/^\s*(t?rendgr|Trendgr)\b/, BRAND).replace(/\b[Tt]rendgr\b/g, BRAND).replace(/ {2,}/g, " ");
  for (const lang of Object.keys(site.seo?.description || {})) if (fix(site.seo.description[lang]) !== site.seo.description[lang]) set[`seo.description.${lang}`] = fix(site.seo.description[lang]);
  for (const lang of Object.keys(site.footer?.about || {})) if (fix(site.footer.about[lang]) !== site.footer.about[lang]) set[`footer.about.${lang}`] = fix(site.footer.about[lang]);
  const oldSections = Array.isArray(site.home?.sections) ? site.home.sections : [];
  const enabledOf = (id) => { const s = oldSections.find((x) => (x?.id ?? x) === id); return s && typeof s === "object" && s.enabled === false ? false : true; };
  const plugin = oldSections.filter((s) => String(s?.id ?? s).startsWith("plugin:"));
  set["home.sections"] = [...HOME_SECTIONS.map((id) => ({ id, enabled: enabledOf(id) })), ...plugin];
  const unset = {};
  if (site.home && "productsEyebrow" in site.home) unset["home.productsEyebrow"] = "";
  // The removed "This is a gift" switch
  if (site.product && "giftOption" in site.product) unset["product.giftOption"] = "";
  if (site.product && "giftShowHint" in site.product) unset["product.giftShowHint"] = "";
  // Its store texts are saved under keys with a dot ("gift.toggle"), which a $unset path can't
  // name: the language's whole text object is written again without them
  for (const [lang, texts] of Object.entries(site.texts || {})) {
    if (!texts || typeof texts !== "object") continue;
    const kept = Object.fromEntries(Object.entries(texts).filter(([key]) => key !== "gift" && !key.startsWith("gift.")));
    if (Object.keys(kept).length !== Object.keys(texts).length) set[`texts.${lang}`] = kept;
  }
  say("settings $set:", JSON.stringify(set, null, 1));
  say("settings $unset:", Object.keys(unset).join(", ") || "nothing");
  say("(store.promoCode stays", JSON.stringify(site.store?.promoCode), "- it is a coupon code)");

  // ---- categories
  const renames = [];
  for (const [slug, change] of Object.entries(RENAMES)) {
    const cat = await categories.findOne({ slug });
    if (!cat) { say(`category ${slug}: not found, skipped`); continue; }
    const update = { name: { ...(typeof cat.name === "object" ? cat.name : {}), ...change.name } };
    if (change.subtitleAr && cat.subtitle && typeof cat.subtitle === "object") update.subtitle = { ...cat.subtitle, ar: change.subtitleAr };
    renames.push({ cat, update });
    say(`category ${slug}: ${JSON.stringify(cat.name?.ar)} -> ${JSON.stringify(change.name.ar)} (${change.name.en})`);
  }
  const exists = await categories.findOne({ slug: NEW_CATEGORY.slug });
  const maxId = (await categories.find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray())[0]?.id || 0;
  say(exists ? `category ${NEW_CATEGORY.slug}: already there` : `new category ${NEW_CATEGORY.slug} (id ${maxId + 1}): ${NEW_CATEGORY.name.ar} / ${NEW_CATEGORY.name.en} — hidden by the store until it has products`);
  say(`category ${WOMENS}: ${womens ? `${womensProducts.length} product(s): ${womensProducts.map((p) => `#${p.id} ${p.name?.en || p.name?.ar || ""}`).join(", ")}` : "not found"}`);
  say(MOVE_TO ? `  -> products move to ${MOVE_TO}, then ${WOMENS} is removed` : "  -> stays as it is (give --move-womens-to=<slug> to move its products and remove it)");

  if (!APPLY) {
    console.log("\nNothing was written. Run again with --apply to make these changes.");
    await mongoose.disconnect();
    return;
  }

  // ---- backup
  const dir = path.join(__dirname, "..", "backups", "storefront-changes-2026-12-11");
  fs.mkdirSync(dir, { recursive: true });
  const backupFile = path.join(dir, `db-before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  const touchedSlugs = [...Object.keys(RENAMES), WOMENS, NEW_CATEGORY.slug, ...(MOVE_TO ? [MOVE_TO] : [])];
  fs.writeFileSync(backupFile, JSON.stringify({
    settings: site,
    categories: await categories.find({ slug: { $in: touchedSlugs } }).toArray(),
    products: womensProducts,
  }, null, 1));
  console.log("backup:", backupFile);

  // ---- write
  await settings.updateOne({ _id: site._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
  for (const { cat, update } of renames) await categories.updateOne({ _id: cat._id }, { $set: { ...update, updatedAt: new Date() } });
  if (!exists) {
    await categories.insertOne({
      id: maxId + 1, parent_id: null, slug: NEW_CATEGORY.slug, name: NEW_CATEGORY.name, image: "",
      sort_order: 100, isActive: true, is_active: true, createdAt: new Date(), updatedAt: new Date(), __v: 0,
    });
  }
  if (MOVE_TO && womens) {
    for (const p of womensProducts) {
      const tags = Array.isArray(p.tags) ? p.tags.map((t) => (t === `category-request:${WOMENS}` ? `category-request:${MOVE_TO}` : t)) : p.tags;
      await products.updateOne({ _id: p._id }, { $set: { category: MOVE_TO, ...(Array.isArray(p.tags) ? { tags } : {}) } });
    }
    const left = await products.countDocuments(inCategory(WOMENS));
    const children = await categories.countDocuments({ parent_id: womens.id });
    if (left === 0 && children === 0) {
      await categories.deleteOne({ _id: womens._id });
      console.log(`moved ${womensProducts.length} product(s) to ${MOVE_TO}; ${WOMENS} removed`);
    } else console.log(`${WOMENS} NOT removed: ${left} product(s) and ${children} sub-category(ies) still in it`);
  }

  // ---- cache
  const cache = require("../utils/cache");
  await cache.connect();
  await cache.clear();
  console.log("API cache cleared. Restart the API too: pm2 restart 0");
  await mongoose.disconnect();
  process.exit(0);
})().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
