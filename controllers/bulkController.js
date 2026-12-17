// Bulk tools for the dashboard.
//
// POST /api/admin/products/bulk     { action, value?, ids?: [1,2], query?: { search, category, status, stock, flag, translation } }
//   actions: delete | activate | deactivate | feature | unfeature | bestSellerOn | bestSellerOff | flashOn | flashOff |
//            setStock (value: whole number) | setCategory (value: slug or "") |
//            priceChange (value: percent, e.g. -10 or 15) | saleStart (value: percent off, 1–90) | saleEnd |
//            translateMissing | seoFill (both fill empty texts only, at most 500 products per run;
//            seoFill first writes missing SEO texts from the product data, utils/productSeo.js)
//   Either `ids` (max 5000) or `query` (every product matching the admin list filters) picks the products.
//   -> { action, matched, modified }
// GET  /api/admin/products/export?format=xlsx|csv&<same filters as the list>
//   A spreadsheet with the import column names, so it can be edited and imported again.
// POST /api/admin/media/attach      { files: [{ path, name }], matchBy: "sku"|"slug"|"id", replaceMain }
//   Puts uploaded photos on products by file name: "NECK-001.jpg" -> main photo of SKU NECK-001,
//   "NECK-001-2.jpg", "NECK-001_3.jpg" -> its gallery (in that order).
const Product = require("../modules/product");
const Category = require("../modules/category");
const baseHttpError = require("../utils/httpError");
const v = require("../utils/validate");
const events = require("../utils/events");
const { adminFilter, toAdminJSON, isCategoryTag } = require("./productController");
const { translateFields } = require("./translateController");
const { planLocalize, clip, SEO_DESCRIPTION_HARD_MAX } = require("../utils/productSeo");
const { readSettings } = require("./settingsController");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });
const MAX_IDS = 5000;
const PIPELINE = { updatePipeline: true }; // Mongoose 9: allow aggregation-pipeline updates
const LANGS = v.STORE_LANGUAGES;
const num = (field) => ({ $convert: { input: field, to: "double", onError: 0, onNull: 0 } });

async function selection(body) {
  if (Array.isArray(body.ids)) {
    if (!body.ids.length) throw httpError(400, "Choose at least one product");
    if (body.ids.length > MAX_IDS) throw httpError(400, `At most ${MAX_IDS} products at a time`);
    const ids = body.ids.map((id) => Number(id));
    if (ids.some((id) => !Number.isInteger(id) || id < 0)) throw httpError(400, "ids must be product numbers");
    return { id: { $in: ids } };
  }
  if (v.isPlainObject(body.query)) return adminFilter(body.query);
  throw httpError(400, "Send ids or query");
}

// Recalculate `discount` from price / old_price (stage for an update pipeline)
const discountStage = {
  $set: {
    discount: {
      $cond: [
        { $gt: [num("$old_price"), num("$price")] },
        { $round: [{ $multiply: [{ $subtract: [1, { $divide: [num("$price"), num("$old_price")] }] }, 100] }, 0] },
        0,
      ],
    },
  },
};

// translateMissing / seoFill: fill empty name, description and SEO texts in the store's
// languages (utils/productSeo.js plans each product; identical source texts are translated
// once, in batches of at most 10 fields). Existing texts are never overwritten. At most
// 500 products per run, so a whole-catalogue fill runs in batches the admin can watch.
const LOCALIZE_MAX = 500;
async function localizeProducts(filter, seoOnly) {
  const settings = await readSettings().catch(() => ({}));
  const offered = (settings.localization?.languages || []).filter((l) => LANGS.includes(l));
  const langs = offered.length ? offered : LANGS;
  const docs = await Product.find(filter, { id: 1, name: 1, description: 1, seo: 1, brand: 1, price: 1 }).sort({ id: 1 }).lean();
  const plans = docs.map((doc) => ({ doc, ...planLocalize(doc, langs, { seo: seoOnly }) }));

  const groups = new Map(); // `${from}\0${text}` -> { from, text, targets }
  for (const plan of plans) for (const job of plan.jobs) {
    const key = `${job.from}\0${job.text}`;
    if (!groups.has(key)) groups.set(key, { from: job.from, text: job.text, targets: new Set() });
    groups.get(key).targets.add(job.lang);
  }
  const results = new Map(); // key -> { lang: text }
  let firstError = null;
  const byFrom = new Map();
  for (const group of groups.values()) {
    if (!byFrom.has(group.from)) byFrom.set(group.from, []);
    byFrom.get(group.from).push(group);
  }
  for (const [from, list] of byFrom) {
    for (let at = 0; at < list.length; at += 10) {
      const chunk = list.slice(at, at + 10);
      const to = [...new Set(chunk.flatMap((g) => [...g.targets]))];
      try {
        const { translations } = await translateFields(Object.fromEntries(chunk.map((g, i) => [`f${i}`, g.text])), from, to);
        chunk.forEach((g, i) => {
          const per = {};
          for (const lang of to) { const v = translations?.[lang]?.[`f${i}`]; if (v) per[lang] = v; }
          results.set(`${from}\0${g.text}`, per);
        });
      } catch (err) {
        if (!firstError) firstError = err;
        console.warn(`Bulk translation failed (from ${from}): ${err.message}`);
      }
    }
  }

  let modified = 0;
  let filled = 0;
  for (const plan of plans) {
    const set = { ...plan.generated };
    for (const job of plan.jobs) {
      const val = results.get(`${job.from}\0${job.text}`)?.[job.lang];
      if (!val) continue;
      if (job.path.startsWith("seo.description.")) {
        set[job.path] = clip(val, SEO_DESCRIPTION_HARD_MAX);
      } else if (job.path.startsWith("seo.title.")) {
        set[job.path] = clip(val, 120);
      } else {
        set[job.path] = val;
      }
    }
    if (!Object.keys(set).length) continue;
    await Product.updateOne({ id: plan.doc.id }, { $set: set });
    modified += 1;
    filled += Object.keys(set).length;
  }
  const jobCount = plans.reduce((n, p) => n + p.jobs.length, 0);
  if (!filled && jobCount && firstError) throw firstError;
  return { modified, filled };
}

async function bulkProducts(req, res) {
  const body = req.body || {};
  const action = v.oneOf(body.action, "action", [
    "delete", "activate", "deactivate", "feature", "unfeature", "bestSellerOn", "bestSellerOff", "flashOn", "flashOff",
    "bogoOn", "bogoOff", "setStock", "setCategory", "priceChange", "saleStart", "saleEnd", "translateMissing", "seoFill",
  ], { required: true });
  const filter = await selection(body);
  const matched = await Product.countDocuments(filter);
  if (!matched) return res.json({ action, matched: 0, modified: 0 });
  if ((action === "translateMissing" || action === "seoFill") && matched > LOCALIZE_MAX) {
    throw httpError(400, "At most 500 products can be translated at once. Narrow the selection and run it again");
  }
  const ids = (await Product.find(filter, { id: 1 }).lean()).map((p) => p.id);

  let modified = 0;
  const flags = {
    activate: { is_active: true }, deactivate: { is_active: false },
    feature: { featured: true }, unfeature: { featured: false },
    bestSellerOn: { best_seller: true }, bestSellerOff: { best_seller: false },
    flashOn: { flash_sale: true }, flashOff: { flash_sale: false },
    bogoOn: { isBogo: true }, bogoOff: { isBogo: false },
  };

  let filled = 0;
  if (action === "translateMissing" || action === "seoFill") {
    ({ modified, filled } = await localizeProducts(filter, action === "seoFill"));
  } else if (action === "delete") {
    modified = (await Product.deleteMany(filter)).deletedCount;
  } else if (flags[action]) {
    modified = (await Product.updateMany(filter, { $set: flags[action] })).modifiedCount;
  } else if (action === "setStock") {
    const stock = v.number(body.value, "value", { required: true, min: 0, max: 1000000, integer: true });
    modified = (await Product.updateMany(filter, { $set: { stock } })).modifiedCount;
  } else if (action === "setCategory") {
    const slug = body.value ? v.slug(body.value, "value") : "";
    if (slug && !(await Category.exists({ slug }))) throw httpError(400, `Unknown category: ${slug}`);
    // Drop the imported "category-request:" tags so products don't stay in their old category
    const tags = { $cond: [{ $isArray: "$tags" }, { $filter: { input: "$tags", cond: { $not: [{ $regexMatch: { input: { $toString: "$$this" }, regex: "^category-request:" } }] } } }, "$tags"] };
    const update = slug ? [{ $set: { category: slug, tags } }] : [{ $unset: "category" }, { $set: { tags } }];
    modified = (await Product.updateMany(filter, update, PIPELINE)).modifiedCount;
  } else if (action === "priceChange") {
    const percent = v.number(body.value, "value", { required: true, min: -90, max: 500 });
    const factor = 1 + percent / 100;
    modified = (await Product.updateMany(filter, [
      { $set: { price: { $toString: { $round: [{ $multiply: [num("$price"), factor] }, 2] } } } },
      discountStage,
    ], PIPELINE)).modifiedCount;
  } else if (action === "saleStart") {
    const percent = v.number(body.value, "value", { required: true, min: 1, max: 90 });
    // The regular price (compare-at price if already on sale) stays as old_price
    const base = { $cond: [{ $gt: [num("$old_price"), 0] }, num("$old_price"), num("$price")] };
    modified = (await Product.updateMany(filter, [
      { $set: { old_price: { $toString: base }, price: { $toString: { $round: [{ $multiply: [base, 1 - percent / 100] }, 2] } } } },
      discountStage,
    ], PIPELINE)).modifiedCount;
  } else if (action === "saleEnd") {
    modified = (await Product.updateMany({ $and: [filter, { old_price: { $nin: [null, "", "0"] } }] }, [
      { $set: { price: "$old_price", old_price: null, discount: 0 } },
    ], PIPELINE)).modifiedCount;
  }

  events.emit("products:bulk", { action, ids, value: body.value });
  res.json({ action, matched, modified, ...((action === "translateMissing" || action === "seoFill") ? { filled } : {}) });
}

// ---------- export ----------

const COLUMNS = [
  ["ID", (p) => p.id],
  ["Name", (p) => p.name?.en || ""],
  ...LANGS.filter((l) => l !== "en").map((l) => [`Name ${l.toUpperCase()}`, (p) => p.name?.[l] || ""]),
  ["Description", (p) => p.description?.en || ""],
  ...LANGS.filter((l) => l !== "en").map((l) => [`Description ${l.toUpperCase()}`, (p) => p.description?.[l] || ""]),
  ["Price", (p) => Number(p.price) || 0],
  ["Old price", (p) => (p.old_price ? Number(p.old_price) : "")],
  ["Discount", (p) => p.discount || 0],
  ["SKU", (p) => p.sku || ""],
  ["Brand", (p) => p.brand || ""],
  ["Slug", (p) => p.slug || ""],
  ["Stock", (p) => p.stock ?? 0],
  ["Category", (p) => p.category_slug || ""],
  ["Image", (p) => (typeof p.image === "string" ? p.image : "")],
  ["Images", (p) => (Array.isArray(p.images) ? p.images.join("\n") : "")],
  ["Featured", (p) => (p.featured ? "yes" : "no")],
  ["Best seller", (p) => (p.best_seller ? "yes" : "no")],
  ["Flash sale", (p) => (p.flash_sale ? "yes" : "no")],
  ["Active", (p) => (p.is_active === false ? "no" : "yes")],
  ["Rating", (p) => Number(p.rating) || 0],
  ["Reward points", (p) => p.reward_points || 0],
];

const csvCell = (value) => {
  const s = String(value ?? "");
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function exportProducts(req, res) {
  const format = v.oneOf(req.query.format ?? "xlsx", "format", ["xlsx", "csv"]);
  const filter = await adminFilter(req.query);
  const docs = await Product.find(filter).sort({ id: 1 }).lean();
  const rows = docs.map(toAdminJSON).map((p) => COLUMNS.map(([, get]) => get(p)));
  const stamp = new Date().toISOString().slice(0, 10);

  if (format === "csv") {
    const lines = [COLUMNS.map(([h]) => h), ...rows].map((r) => r.map(csvCell).join(","));
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="trendgr-products-${stamp}.csv"`);
    return res.send(`﻿${lines.join("\r\n")}`); // BOM: Excel opens UTF-8 (Arabic, €) correctly
  }
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Products", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = COLUMNS.map(([header]) => ({ header, key: header, width: /Description|Image/.test(header) ? 40 : Math.max(10, header.length + 4) }));
  for (const r of rows) ws.addRow(r);
  ws.getRow(1).font = { bold: true };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
  const buffer = await wb.xlsx.writeBuffer();
  res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.set("Content-Disposition", `attachment; filename="trendgr-products-${stamp}.xlsx"`);
  res.send(Buffer.from(buffer));
}

// ---------- photos by file name ----------

async function attachMedia(req, res) {
  const body = req.body || {};
  const matchBy = v.oneOf(body.matchBy ?? "sku", "matchBy", ["sku", "slug", "id"]);
  const replaceMain = body.replaceMain === true;
  if (!Array.isArray(body.files) || !body.files.length) throw httpError(400, "files must be a non-empty list");
  if (body.files.length > 1000) throw httpError(400, "At most 1000 files at a time");

  const cache = new Map();
  async function find(key) {
    const k = key.toLowerCase();
    if (!cache.has(k)) {
      let product = null;
      if (matchBy === "sku") product = await Product.findOne({ sku: new RegExp(`^${v.escapeRegex(key)}$`, "i") });
      else if (matchBy === "slug") product = await Product.findOne({ slug: k });
      else if (/^\d+$/.test(key)) product = await Product.findOne({ id: Number(key) });
      cache.set(k, product);
    }
    return cache.get(k);
  }

  // The whole file name first ("SET-12.jpg" -> SKU SET-12, main photo); else
  // "NECK-001-2.jpg" / "NECK-001_2.jpg" -> SKU NECK-001, photo 2
  const byProduct = new Map(); // product id -> { product, files }
  const unmatched = [];
  for (const file of body.files) {
    const path = v.text(file?.path, "path", { required: true, max: 1000 });
    if (!/^uploads\/[\w\-.]+$/.test(path)) throw httpError(400, "Only uploaded files can be attached");
    const name = String(file?.name || "");
    const stem = name.replace(/\.[a-z0-9]{2,5}$/i, "").trim();
    let product = stem ? await find(stem) : null;
    let position = 1;
    if (!product) {
      const m = /^(.+?)[-_ ](\d{1,2})$/.exec(stem);
      if (m) {
        product = await find(m[1]);
        position = Number(m[2]);
      }
    }
    if (!product) {
      unmatched.push(name);
      continue;
    }
    if (!byProduct.has(product.id)) byProduct.set(product.id, { product, files: [] });
    byProduct.get(product.id).files.push({ path, position });
  }

  const matched = [];
  for (const { product, files } of byProduct.values()) {
    files.sort((a, b) => a.position - b.position);
    const gallery = Array.isArray(product.images) ? [...product.images] : [];
    let rest = files.map((f) => f.path);
    if (files[0].position === 1 && (replaceMain || !product.image)) {
      if (product.image && replaceMain && !gallery.includes(product.image)) gallery.unshift(product.image);
      product.image = rest[0];
      rest = rest.slice(1);
    }
    for (const p of rest) if (!gallery.includes(p) && p !== product.image) gallery.push(p);
    product.images = gallery.length ? gallery.slice(0, 12) : undefined;
    product.markModified("images");
    await product.save();
    matched.push({ productId: product.id, name: product.name?.en || product.slug, sku: product.sku || "", files: files.length });
    events.emit("product:updated", { product: product.toJSON(), source: "media" });
  }
  res.json({ matched, unmatched });
}

module.exports = { bulkProducts, exportProducts, attachMedia, COLUMNS };
