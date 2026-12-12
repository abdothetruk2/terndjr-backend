// Bulk product add from web addresses (Admin > Add from URLs): many product pages at once,
// from any shop, a Facebook post/Marketplace listing, or one listing/category page whose
// products are then read one by one. Professional scraping, but safe scraping: the same
// reader as "Fill from a product page" (utils/remoteMedia.js fetchPage: public addresses
// only, size and time limits; utils/pageProduct.js reads JSON-LD, microdata, meta tags and
// Facebook/Instagram share tags; ratings and reviews are never read).
//
// POST /api/admin/products/bulk-from-url/preview
//   { urls: ["https://…", …] }                                   at most 100 addresses
//   { items: [{ url, html }] }                                   pages pasted by the admin
//     (what their browser could open: Facebook login walls, shops that refuse the reader)
//   { expandListings = true, maxPerListing = 50 }   a listing page's products are read too
//   -> { baseCurrency, expanded: [{ source, found, used }],
//        results: [{ url, sourceUrl, site, language, pageLanguage, productData, inStock,
//                    category, name, description, brand, sku,
//                    price: { amount, currency, base } | null, oldPrice, images: [remote…],
//                    viaListing, status: "ok" | "failed" | "listing",
//                    error?, links?: [product links…], existing?: { id, by } }] }
//   Nothing is saved here. Each address fails on its own row; the others still come back.
// POST /api/admin/products/bulk-from-url/commit
//   { rows: [{ url, sourceUrl, name, description, brand, sku, price, old_price, category,
//              language, images: [selected photo addresses] }],
//     options: { mode: "upsert" | "create" | "update",       // default upsert
//                matchBy: "source" | "sku" | "slug" | "name", // default source (the page's address)
//                hidden = true, copyImages = true, createCategories = false,
//                defaultCategory, priceAdjustPercent = 0, defaultStock = 0 } }
//   -> { created, updated, skipped, failed: [{ row, message, url }],
//        results: [{ row, status, id?, url, imagesCopied, imagesFailed, message? }] }
//   Prices are in the store's base currency (the preview converted them); the adjust
//   percent applies to price and old price alike. Photos are copied into uploads/ unless
//   copyImages is off. Every saved product remembers its source page in its tags
//   ("source:<address>"), so reading the same pages again updates instead of duplicating.
const mongoose = require("mongoose");
const Product = require("../modules/product");
const Category = require("../modules/category");
const baseHttpError = require("../utils/httpError");
const v = require("../utils/validate");
const events = require("../utils/events");
const { fetchPage, fetchRemoteMedia, unwrapLink, MESSAGES } = require("../utils/remoteMedia");
const { productFromPage, isCaptchaPage, pageAddress, extractProductLinks, normalizeUrl } = require("../utils/pageProduct");
const { saveMedia } = require("../utils/mediaStorage");
const { refusal, withBase, PAGE_MESSAGES, MAX_PASTED_CHARS } = require("./productFromUrlController");
const { cleanProductInput, uniqueSlug, isCategoryTag } = require("./productController");
const { categoryResolver } = require("./importController");
const { BASE_CURRENCY } = require("../config/currency");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });
const MAX_INPUTS = 100; // addresses + pasted pages per preview request (the page reads them in batches)
const MAX_PAGES = 150; // pages fetched per preview request, listing products included
const MAX_PER_LISTING = 100;
const CONCURRENCY = 3; // pages at once: polite to the other shops, fast enough for the admin
const MAX_COMMIT_ROWS = 500;
const MAX_IMAGES = 12;
const FACEBOOK_LOGIN = "Facebook showed a login page instead of this post. Open the post in your browser and paste its code above, or use the public link";
const SOCIAL_HOSTS = /(^|\.)facebook\.com$|(^|\.)fb\.com$|(^|\.)fb\.watch$|(^|\.)instagram\.com$/i;

const validAddress = (raw) => {
  const s = typeof raw === "string" ? unwrapLink(raw.trim(), "page") : "";
  if (!/^https?:\/\/\S+$/i.test(s) || s.length > 2048) return null;
  try { return new URL(s).href; } catch { return null; }
};

const sourceKey = (raw, base) => normalizeUrl(raw, base) || String(raw || "").trim();
const sourceTag = (raw, base) => `source:${sourceKey(raw, base)}`;

// Run fn over items with at most `size` at a time; the answers stay in input order
async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// One page, read like the single-page route reads it: the same clear errors per failure
async function fetchAsPage(raw) {
  const page = await fetchPage(raw).then((p) => p, (err) => {
    if (err.message === MESSAGES.badUrl) throw httpError(400, PAGE_MESSAGES.badUrl);
    if (err.remoteStatus) throw Object.assign(refusal(err.remoteStatus), { detail: err.detail });
    throw err;
  });
  if (isCaptchaPage(page.html)) throw httpError(422, PAGE_MESSAGES.captcha);
  return page;
}

async function rowFromPage(html, finalUrl, sourceUrl) {
  const product = productFromPage(html, finalUrl);
  const host = new URL(finalUrl).hostname;
  if (SOCIAL_HOSTS.test(host) && !product.name) throw httpError(422, FACEBOOK_LOGIN);
  if (!product.name && !product.price && !product.images.length) throw httpError(422, PAGE_MESSAGES.nothing);
  const [price, oldPrice] = await Promise.all([withBase(product.price), withBase(product.oldPrice)]);
  return {
    url: finalUrl,
    sourceUrl,
    site: product.site,
    language: product.language,
    pageLanguage: product.pageLanguage,
    productData: product.productData,
    inStock: product.inStock,
    category: product.category,
    name: product.name,
    description: product.description,
    brand: product.brand,
    sku: product.sku,
    price,
    oldPrice,
    images: product.images,
    status: "ok",
  };
}

const failedRow = (url, sourceUrl, err) => ({
  url: url || sourceUrl,
  sourceUrl: sourceUrl || url,
  site: (() => { try { return new URL(url || sourceUrl).hostname.replace(/^www\./, ""); } catch { return ""; } })(),
  language: null,
  pageLanguage: null,
  productData: false,
  inStock: null,
  category: null,
  name: null,
  description: null,
  brand: null,
  sku: null,
  price: null,
  oldPrice: null,
  images: [],
  status: "failed",
  error: err?.message || "This page could not be read",
});

// Which of the found products the store already has (the admin then sees "already in
// store" before importing): by remembered source page first, then SKU, then the slug of
// the name. Skipped silently without a database (offline tests).
async function markExisting(rows) {
  if (mongoose.connection.readyState !== 1) return;
  const urls = [...new Set(rows.flatMap((r) => [r.url, r.sourceUrl]).filter(Boolean))];
  const skus = [...new Set(rows.map((r) => r.sku).filter(Boolean))];
  const slugs = [...new Set(rows.map((r) => r.name && v.slugify(r.name)).filter(Boolean))];
  const [bySource, bySku, bySlug] = await Promise.all([
    urls.length ? Product.find({ tags: { $in: urls.map((u) => sourceTag(u)) } }, { id: 1, sku: 1, slug: 1 }).lean() : [],
    skus.length ? Product.find({ sku: { $in: skus } }, { id: 1, sku: 1 }).lean() : [],
    slugs.length ? Product.find({ slug: { $in: slugs } }, { id: 1, slug: 1 }).lean() : [],
  ]).catch(() => [[], [], []]);
  const sourceMap = new Map();
  for (const p of bySource) {
    if (!Array.isArray(p.tags)) continue;
    for (const tag of p.tags) if (String(tag).startsWith("source:")) sourceMap.set(String(tag).slice(7), p);
  }
  const skuMap = new Map(bySku.map((p) => [String(p.sku).toLowerCase(), p]));
  const slugMap = new Map(bySlug.map((p) => [p.slug, p]));
  for (const row of rows) {
    const hit = sourceMap.get(sourceKey(row.url)) || sourceMap.get(sourceKey(row.sourceUrl))
      || (row.sku && skuMap.get(String(row.sku).toLowerCase()))
      || (row.name && slugMap.get(v.slugify(row.name)));
    if (hit) row.existing = { id: hit.id, by: sourceMap.has(sourceKey(row.url)) || sourceMap.has(sourceKey(row.sourceUrl)) ? "source" : row.sku && skuMap.has(String(row.sku).toLowerCase()) ? "sku" : "slug" };
  }
}

async function preview(req, res) {
  const body = req.body || {};
  const urls = Array.isArray(body.urls) ? body.urls : [];
  const items = Array.isArray(body.items) ? body.items : [];
  if (!urls.length && !items.length) throw httpError(400, "Paste at least one product page link");
  if (urls.length + items.length > MAX_INPUTS) throw httpError(400, `At most ${MAX_INPUTS} links at a time`);
  const expandListings = body.expandListings !== false;
  const perListing = Math.min(MAX_PER_LISTING, Math.max(1, Math.floor(Number(body.maxPerListing)) || 50));

  const inputs = [
    ...urls.map((url) => ({ kind: "url", url })),
    ...items.map((item) => ({ kind: "html", url: item?.url, html: item?.html })),
  ];
  let budget = MAX_PAGES;
  const takePage = () => (budget > 0 ? (budget -= 1, true) : false);
  const expanded = [];
  const rows = [];

  for (const input of inputs) {
    const wanted = validAddress(input.url || "");
    if (input.kind === "url" && !wanted) {
      rows.push(failedRow(typeof input.url === "string" ? input.url.trim() : "", "", httpError(400, PAGE_MESSAGES.badUrl)));
      continue;
    }
    try {
      if (!takePage()) throw httpError(422, "Too many pages in one reading. Read the links in smaller groups");
      let html;
      let finalUrl;
      if (input.kind === "html") {
        const code = typeof input.html === "string" ? input.html : "";
        if (!code.trim()) throw httpError(400, PAGE_MESSAGES.noHtml);
        if (code.length > MAX_PASTED_CHARS) throw httpError(413, PAGE_MESSAGES.htmlTooBig);
        finalUrl = wanted || pageAddress(code);
        if (!finalUrl) throw httpError(400, wanted ? PAGE_MESSAGES.badUrl : PAGE_MESSAGES.needUrl);
        if (isCaptchaPage(code)) throw httpError(422, PAGE_MESSAGES.captchaPasted);
        html = code;
      } else {
        ({ html, url: finalUrl } = await fetchAsPage(wanted));
      }

      const found = productFromPage(html, finalUrl);
      const links = found.productData ? [] : extractProductLinks(html, finalUrl, { limit: perListing });
      if (links.length >= 2 && expandListings) {
        expanded.push({ source: finalUrl, found: links.length, used: 0 });
        const note = expanded[expanded.length - 1];
        const products = await pool(links, CONCURRENCY, async (link) => {
          if (!takePage()) return failedRow(link, finalUrl, httpError(422, "Not read: the reading reached its page limit. Read this link on its own"));
          try {
            const page = await fetchAsPage(link);
            note.used += 1;
            return await rowFromPage(page.html, page.url, finalUrl);
          } catch (err) {
            return failedRow(link, finalUrl, err);
          }
        });
        for (const row of products) {
          if (row.status === "ok") row.viaListing = true;
          rows.push(row);
        }
        continue;
      }
      if (links.length >= 2) {
        rows.push({ ...failedRow(finalUrl, finalUrl, httpError(422, "")), status: "listing", error: undefined, name: found.name, site: found.site, links });
        continue;
      }
      rows.push(await rowFromPage(html, finalUrl, wanted || finalUrl));
    } catch (err) {
      rows.push(failedRow(wanted || input.url || "", wanted || "", err));
    }
  }

  // The same product twice in one reading (a link and its listing, a shared Facebook link):
  // keep the first, which carries the richer context (its listing source)
  const seen = new Set();
  const deduped = rows.filter((row) => {
    const key = sourceKey(row.url, row.sourceUrl) || row.url;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  await markExisting(deduped);
  res.json({ baseCurrency: BASE_CURRENCY, expanded, results: deduped });
}

// ---------- commit: save the read (and edited) products ----------

const round2 = (n) => Math.round(n * 100) / 100;

// The edited preview row -> the localized name/description the product form would send:
// the scraped text under its own language, and under English too when English is missing
// (the product needs an English name; the admin edits the translation afterwards)
function localizedPair(text, language) {
  const value = typeof text === "string" ? text.trim() : "";
  if (!value) return undefined;
  const lang = v.STORE_LANGUAGES.includes(language) ? language : "en";
  return lang === "en" ? { en: value } : { [lang]: value, en: value };
}

async function findExisting(input, row, options) {
  const keys = [...new Set([sourceTag(row.url || "", row.sourceUrl), row.sourceUrl && sourceTag(row.sourceUrl)].filter((t) => t && t !== "source:"))];
  const bySource = keys.length ? await Product.findOne({ tags: { $in: keys } }) : null;
  if (options.matchBy === "source") {
    if (bySource) return bySource;
    if (input.sku) {
      const bySku = await Product.findOne({ sku: input.sku });
      if (bySku) return bySku;
    }
    return null;
  }
  if (options.matchBy === "sku") return input.sku ? Product.findOne({ sku: input.sku }) : null;
  if (options.matchBy === "slug") {
    const slug = input.slug || (input.name?.en && v.slugify(input.name.en));
    return slug ? Product.findOne({ slug }) : null;
  }
  // "name"
  return input.name?.en ? Product.findOne({ "name.en": new RegExp(`^${v.escapeRegex(input.name.en.trim())}$`, "i") }) : null;
}

function withSourceTag(product) {
  return (url) => {
    const tag = sourceTag(url);
    if (!tag || tag === "source:") return;
    if (Array.isArray(product.tags)) {
      if (!product.tags.includes(tag)) product.tags = [...product.tags, tag];
    } else if (product.tags === undefined || product.tags === null) {
      product.tags = [tag];
    }
    product.markModified("tags");
  };
}

// Copy the selected photos into the store (like the product form copies them one by one);
// fails per photo, never per product. Already-local paths stay as they are.
async function copyPhotos(selected, copyImages) {
  const paths = [];
  let failed = 0;
  for (const item of selected.slice(0, MAX_IMAGES)) {
    const address = String(item || "").trim();
    if (!address || paths.includes(address)) continue;
    if (!copyImages || /^\/?(media|uploads)\//i.test(address)) {
      paths.push(address.replace(/^\/(?=(media|uploads)\/)/i, ""));
      continue;
    }
    if (!/^https?:\/\/\S+$/i.test(address)) { failed += 1; continue; }
    try {
      const remote = await fetchRemoteMedia(address);
      if (remote.page) { failed += 1; continue; } // a page, not a photo: nothing to copy
      const saved = await saveMedia(remote.buffer, { ext: remote.ext, kind: remote.kind });
      paths.push(saved.path);
    } catch {
      failed += 1;
    }
  }
  return { paths, failed };
}

async function commit(req, res) {
  const body = req.body || {};
  if (!Array.isArray(body.rows) || !body.rows.length) throw httpError(400, "rows must be a non-empty list");
  if (body.rows.length > MAX_COMMIT_ROWS) throw httpError(400, `Send at most ${MAX_COMMIT_ROWS} rows at a time`);
  const o = v.isPlainObject(body.options) ? body.options : {};
  const options = {
    mode: v.oneOf(o.mode ?? "upsert", "mode", ["create", "upsert", "update"]),
    matchBy: v.oneOf(o.matchBy ?? "source", "matchBy", ["source", "sku", "slug", "name"]),
    hidden: o.hidden !== false,
    copyImages: o.copyImages !== false,
    createCategories: o.createCategories === true,
    defaultCategory: o.defaultCategory ? v.slug(o.defaultCategory, "defaultCategory") : "",
    priceAdjustPercent: v.number(o.priceAdjustPercent ?? 0, "priceAdjustPercent", { min: -90, max: 500 }),
    defaultStock: v.number(o.defaultStock ?? 0, "defaultStock", { min: 0, max: 1000000, integer: true }),
  };
  if (options.defaultCategory && !(await Category.exists({ slug: options.defaultCategory }))) {
    throw httpError(400, `Unknown category: ${options.defaultCategory}`);
  }
  const resolveCategory = await categoryResolver(options);
  const factor = 1 + options.priceAdjustPercent / 100;
  const last = await Product.findOne().sort({ id: -1 }).select("id").lean();
  let nextId = (last?.id ?? 0) + 1;
  const summary = { created: 0, updated: 0, skipped: 0, failed: [], results: [] };

  for (let i = 0; i < body.rows.length; i += 1) {
    const row = v.isPlainObject(body.rows[i]) ? body.rows[i] : {};
    const rowUrl = typeof row.url === "string" ? row.url : typeof row.sourceUrl === "string" ? row.sourceUrl : "";
    let imagesCopied = 0;
    let imagesFailed = 0;
    try {
      const input = {};
      const name = localizedPair(row.name?.en ?? row.name, row.language);
      if (name) input.name = name;
      const description = localizedPair(row.description?.en ?? row.description, row.language);
      if (description) input.description = description;
      if (typeof row.brand === "string" && row.brand.trim()) input.brand = row.brand.trim().slice(0, 100);
      if (typeof row.sku === "string" && row.sku.trim()) input.sku = row.sku.trim().slice(0, 64);
      if (typeof row.slug === "string" && row.slug.trim()) input.slug = v.slugify(row.slug);
      const price = v.number(row.price, "price", { required: true, min: 0, max: 1000000 });
      input.price = round2(price * factor);
      const oldPrice = row.old_price ?? row.oldPrice;
      if (oldPrice !== undefined && oldPrice !== null && oldPrice !== "") {
        input.old_price = round2(v.number(oldPrice, "old_price", { min: 0, max: 1000000 }) * factor);
      }
      const categoryName = typeof row.category === "string" ? row.category.trim() : "";
      input.category = categoryName ? await resolveCategory(categoryName) : options.defaultCategory || undefined;

      const existing = await findExisting(input, row, options);
      if (existing && options.mode === "create") {
        summary.skipped += 1;
        summary.results.push({ row: i + 1, status: "skipped", id: existing.id, url: rowUrl, imagesCopied, imagesFailed, message: "already exists" });
        continue;
      }
      if (!existing && options.mode === "update") {
        summary.skipped += 1;
        summary.results.push({ row: i + 1, status: "skipped", url: rowUrl, imagesCopied, imagesFailed, message: "no matching product" });
        continue;
      }
      if (input.sku && (!existing || !existing.sku || existing.sku !== input.sku)) {
        const clash = await Product.findOne({ sku: input.sku }).select("id");
        if (clash && (!existing || clash.id !== existing.id)) throw httpError(409, `SKU ${input.sku} is already used by product ${clash.id}`);
      }

      const photos = await copyPhotos(Array.isArray(row.images) ? row.images : [], options.copyImages);
      imagesCopied = photos.paths.length;
      imagesFailed = photos.failed;
      if (photos.paths.length) {
        input.image = photos.paths[0];
        input.images = photos.paths.slice(1);
      }

      if (existing) {
        const data = await cleanProductInput(input, { partial: true });
        await events.runHooks("product:beforeSave", { data, existing: existing.toObject(), source: "bulk-url" });
        for (const [key, value] of Object.entries(data)) {
          if (key === "name" || key === "description") existing[key] = { ...(existing.toObject()[key] || {}), ...value };
          else if (key === "seo") continue;
          else existing[key] = value;
        }
        if (data.category && Array.isArray(existing.tags) && existing.tags.some(isCategoryTag)) {
          existing.tags = existing.tags.filter((tag) => !isCategoryTag(tag));
          existing.markModified("tags");
        }
        existing.markModified("name");
        existing.markModified("description");
        withSourceTag(existing)(row.url || row.sourceUrl);
        await existing.save();
        summary.updated += 1;
        summary.results.push({ row: i + 1, status: "updated", id: existing.id, url: rowUrl, imagesCopied, imagesFailed });
        events.emit("product:updated", { product: existing.toJSON(), source: "bulk-url" });
        continue;
      }

      const data = await cleanProductInput(input, { partial: false });
      await events.runHooks("product:beforeSave", { data, existing: null, source: "bulk-url" });
      data.id = nextId;
      data.slug = await uniqueSlug(data.slug || v.slugify(data.name.en), data.id);
      if (!data.sku) delete data.sku;
      if (data.category === null || data.category === undefined) delete data.category;
      if (options.hidden) data.is_active = false;
      data.stock = options.defaultStock;
      if (data.old_price && Number(data.old_price) > Number(data.price)) {
        data.discount = Math.round((1 - Number(data.price) / Number(data.old_price)) * 100);
      }
      const tag = sourceTag(row.url || row.sourceUrl);
      if (tag && tag !== "source:") data.tags = [tag];
      const product = await Product.create(data);
      nextId += 1;
      summary.created += 1;
      summary.results.push({ row: i + 1, status: "created", id: product.id, url: rowUrl, imagesCopied, imagesFailed });
      events.emit("product:created", { product: product.toJSON(), source: "bulk-url" });
    } catch (err) {
      const message = err.status && err.status < 500 ? err.message : err.code === 11000 ? "duplicate SKU or slug" : "could not be saved";
      if (!(err.status && err.status < 500) && err.code !== 11000) console.error("Bulk URL row failed:", err);
      summary.failed.push({ row: i + 1, message, url: rowUrl });
      summary.results.push({ row: i + 1, status: "failed", url: rowUrl, imagesCopied, imagesFailed, message });
    }
  }
  events.emit("bulk-url:finished", { created: summary.created, updated: summary.updated, failed: summary.failed.length });
  res.json(summary);
}

module.exports = { preview, commit };
