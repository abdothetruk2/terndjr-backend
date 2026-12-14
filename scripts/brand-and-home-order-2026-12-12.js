// Store settings for the requests of 2026-12-12: the store name "trend-gr" everywhere it is
// saved as "trendgr", and the homepage order (under the banner: best sellers, newly arrived,
// latest products, then the 1+1 offer).
//
//   node scripts/brand-and-home-order-2026-12-12.js           shows what would change, writes nothing
//   node scripts/brand-and-home-order-2026-12-12.js --apply   makes the changes
//
// Not touched: the coupon code (store.promoCode), the legal data (Impressum) and the social links.
// Before writing it saves the settings to backups/brand-and-home-order-2026-12-12/settings-before-<time>.json
// and afterwards clears the API cache, so the store shows the change at once.
const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");

const APPLY = process.argv.includes("--apply");
const BRAND = "trend-gr";
const HOME_ORDER = ["categories", "banner", "bestSellers", "newArrivals", "products", "bogo", "flashDeals", "promoGift", "trust", "teaser"];

const isBrand = (text) => /^\s*t?rend\s?-?gr\s*$/i.test(String(text || ""));
// "rendgr  brings you…" / "Trendgr  brings you…" -> "trend-gr brings you…"
const fixText = (text) => String(text)
  .replace(/^(\s*)t?rendgr\b/i, `$1${BRAND}`)
  .replace(/\btrend ?gr\b/gi, BRAND)
  .replace(/ {2,}/g, " ");

(async () => {
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const settings = mongoose.connection.db.collection("settings");
  const site = await settings.findOne({ key: "site" });
  if (!site) throw new Error("No settings document with key 'site'");

  const set = {};
  if (site.branding?.siteName !== BRAND) set["branding.siteName"] = BRAND;
  for (const field of ["store.tagline", "seo.title"]) {
    const [a, b] = field.split(".");
    for (const [lang, text] of Object.entries(site[a]?.[b] || {})) if (isBrand(text) && text !== BRAND) set[`${field}.${lang}`] = BRAND;
  }
  for (const field of ["seo.description", "footer.about"]) {
    const [a, b] = field.split(".");
    for (const [lang, text] of Object.entries(site[a]?.[b] || {})) {
      if (typeof text === "string" && fixText(text) !== text) set[`${field}.${lang}`] = fixText(text);
    }
  }

  // Homepage sections: the new order, each keeping its on/off switch; plugin sections and any
  // other saved section stay, after them
  const saved = Array.isArray(site.home?.sections) ? site.home.sections : [];
  const idOf = (s) => (s && typeof s === "object" ? s.id : s);
  const enabledOf = (id) => {
    const s = saved.find((x) => idOf(x) === id);
    return !(s && typeof s === "object" && s.enabled === false);
  };
  const sections = [
    ...HOME_ORDER.map((id) => ({ id, enabled: enabledOf(id) })),
    ...saved.filter((s) => !HOME_ORDER.includes(idOf(s))),
  ];
  if (JSON.stringify(sections) !== JSON.stringify(saved)) set["home.sections"] = sections;

  const say = (...a) => console.log(APPLY ? "" : "[dry run]", ...a);
  if (!Object.keys(set).length) say("nothing to change");
  for (const [key, value] of Object.entries(set)) {
    const before = key.split(".").reduce((o, k) => (o == null ? o : o[k]), site);
    const show = (v) => (key === "home.sections" ? (v || []).map((s) => `${idOf(s)}${s?.enabled === false ? " (off)" : ""}`).join(", ") : JSON.stringify(v));
    say(`${key}:\n    before: ${show(before)}\n    after:  ${show(value)}`);
  }

  if (APPLY && Object.keys(set).length) {
    const dir = path.join(__dirname, "..", "backups", "brand-and-home-order-2026-12-12");
    fs.mkdirSync(dir, { recursive: true });
    const backupFile = path.join(dir, `settings-before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    fs.writeFileSync(backupFile, JSON.stringify(site, null, 2));
    console.log("backup:", backupFile);
    await settings.updateOne({ _id: site._id }, { $set: { ...set, updatedAt: new Date() } });
    console.log("settings saved");
    const cache = require("../utils/cache");
    await cache.connect();
    await cache.clear();
    console.log("API cache cleared");
  }
  await mongoose.disconnect();
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
