// Reads the product a web page shows, for "Fill from a product page" in the product form
// (POST /api/admin/products/from-url): name, description, price, old price, brand, SKU and
// photos. Pure functions on the page's HTML (utils/remoteMedia.js#fetchPage downloads it).
//
// Sources, best first, field by field:
//   1. structured data: JSON-LD schema.org Product / ProductGroup (Shopify, WooCommerce,
//      Magento, Shopware and most shops publish it for Google)
//   2. Shopify's product JSON in the page (data-product-json; the live .js endpoint and
//      Admin API are tried first for a pasted link, utils/shopify.js)
//   3. microdata (itemtype schema.org/Product, itemprop="name", "price"…)
//   4. AliExpress / Alibaba: prices and galleries in the page's own data blobs and CDN
//      photo links (DCData.imagePathList, priceText, *.alicdn.com gallery paths)
//   5. Open Graph and product meta tags (og:title, product:price:amount…), then <title>
// Facebook / Instagram posts: title, description and photos as above (socialTitle)
//
// Ratings and reviews are never read: another shop's reviews must not appear as the store's own.
const { attributesOf, decodeEntities } = require("./remoteMedia");

const MAX_IMAGES = 12; // a product's main image + gallery
const MAX_NAME = 200; // the product form's limits
const MAX_DESCRIPTION = 5000;
const STORE_LANGUAGES = ["en", "de", "ar", "fr", "es"];
const PRODUCT_TYPES = /^(Product|ProductGroup|IndividualProduct|ProductModel|SomeProducts|Vehicle)$/i;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const list = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const typesOf = (node) => list(node?.["@type"]).map((t) => String(t).replace(/^https?:\/\/schema\.org\//i, ""));

// Tags that sit inside a line of text (removing them must not add a space: "<b>Leinen</b>.")
const INLINE_TAGS = /<\/?(a|abbr|b|bdi|bdo|cite|code|data|dfn|em|font|i|kbd|mark|q|s|samp|small|span|strike|strong|sub|sup|time|u|var|wbr)\b[^>]*>/gi;

// HTML (or plain text with entities) -> plain text: a blank line between paragraphs,
// one line per list item ("• …") and per <br>
function htmlToText(value) {
  const html = String(value ?? "");
  return decodeEntities(html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n• ")
    .replace(/<\/(p|h[1-6]|ul|ol|table|blockquote)>/gi, "\n\n")
    .replace(/<\/(div|tr|dt|dd|section|article|header|footer)>/gi, "\n")
    .replace(INLINE_TAGS, "")
    .replace(/<[^>]+>/g, " "))
    .replace(/\r/g, "")
    .replace(/[ \t\f\v\u00a0\u2002\u2003\u2009]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const oneLine = (value) => htmlToText(value).replace(/\s+/g, " ").trim();

// "12.99", "12,99", "1.299,00", "1,299.00", "€ 12,99", 12.99 -> 12.99 (null if not a price)
function parsePrice(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null;
  let s = String(value ?? "").replace(/[^\d.,]/g, "");
  if (!/\d/.test(s)) return null;
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  if (comma > dot) {
    // The comma is the decimal mark when 1–2 digits follow it ("12,99"); else a thousands mark
    s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, "").replace(/,(?=\d{1,2}$)/, ".").replace(/,/g, "") : s.replace(/[.,]/g, "");
  } else {
    s = s.replace(/,/g, "");
  }
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n < 1e9 ? Math.round(n * 100) / 100 : null;
}

const currencyOf = (value) => {
  const code = String(value ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
};

// ---------------------------------------------------------------- structured data (JSON-LD)

function jsonLdProducts(html) {
  const found = [];
  const walk = (node, depth) => {
    if (!node || depth > 10) return;
    if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
    if (!isObject(node)) return;
    if (typesOf(node).some((t) => PRODUCT_TYPES.test(t))) found.push(node);
    for (const key of ["@graph", "mainEntity", "mainEntityOfPage", "itemOffered", "about"]) {
      if (node[key] && typeof node[key] === "object") walk(node[key], depth + 1);
    }
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    const raw = m[1].trim().replace(/^<!--|-->$/g, "");
    try {
      walk(JSON.parse(raw), 0);
    } catch {
      // Some shops leave raw line breaks inside strings: tried once more without them
      try { walk(JSON.parse(raw.replace(/[\r\n\t]+/g, " ")), 0); } catch { /* not readable */ }
    }
  }
  return found;
}

// The price of an offer (Offer, AggregateOffer, a list of offers) and its crossed-out price,
// plus whether the shop says it is in stock (offers.availability)
function offerPrices(offers) {
  let price = null;
  let oldPrice = null;
  let inStock = null;
  for (const offer of list(offers).flatMap((o) => (isObject(o) && o.offers ? list(o.offers) : [o]))) {
    if (!isObject(offer)) continue;
    const specs = list(offer.priceSpecification).filter(isObject);
    const currency = currencyOf(offer.priceCurrency) || currencyOf(specs[0]?.priceCurrency);
    const amount = parsePrice(offer.price ?? offer.lowPrice ?? specs.find((s) => !/Strikethrough|ListPrice|MSRP|SRP/i.test(String(s.priceType || "")))?.price);
    if (!price && amount !== null && amount > 0) price = { amount, currency };
    const strike = specs.find((s) => /Strikethrough|ListPrice|MSRP|SRP/i.test(String(s.priceType || "")));
    const strikeAmount = parsePrice(strike?.price);
    if (!oldPrice && strikeAmount) oldPrice = { amount: strikeAmount, currency: currencyOf(strike.priceCurrency) || currency };
    if (inStock === null && typeof offer.availability === "string") {
      if (/OutOfStock|BackOrder|PreOrder|SoldOut/i.test(offer.availability)) inStock = false;
      else if (/InStock/i.test(offer.availability)) inStock = true;
    }
    if (price && oldPrice && inStock !== null) break;
  }
  return { price, oldPrice, inStock };
}

const imageList = (value) => list(value).flatMap((v) => {
  if (typeof v === "string") return [v];
  if (isObject(v)) return [v.contentUrl || v.url || v["@id"]].filter((x) => typeof x === "string");
  return [];
});

const brandOf = (value) => {
  for (const b of list(value)) {
    const name = typeof b === "string" ? b : isObject(b) ? b.name : null;
    if (typeof name === "string" && oneLine(name)) return oneLine(name);
  }
  return null;
};

function fromJsonLd(html) {
  const products = jsonLdProducts(html);
  if (!products.length) return {};
  // A product group (variants): its name, text and photos, the first variant's price
  const group = products.find((p) => typesOf(p).some((t) => /ProductGroup/i.test(t)));
  const variants = group ? list(group.hasVariant).filter(isObject) : [];
  const main = group || products.find((p) => p.name && p.offers) || products.find((p) => p.name) || products[0];
  const priced = [main, ...variants, ...products].find((p) => offerPrices(p.offers).price) || main;
  const { price, oldPrice, inStock } = offerPrices(priced.offers);
  const sku = [main.sku, priced.sku, main.mpn, priced.mpn].find((v) => typeof v === "string" || typeof v === "number");
  // schema.org Product.category (a name, or a path like "Clothing > Shoes")
  const categoryText = list(main.category).find((c) => typeof c === "string" && c.trim()) || null;
  const category = categoryText ? categoryText.split(/[>»/]/).map((p) => p.trim()).filter(Boolean).pop() || null : null;
  return {
    name: typeof main.name === "string" ? oneLine(main.name) : null,
    description: typeof main.description === "string" ? htmlToText(main.description) : null,
    brand: brandOf(main.brand) || brandOf(priced.brand) || brandOf(main.manufacturer),
    sku: sku !== undefined ? String(sku).trim() : null,
    price,
    oldPrice,
    inStock,
    category,
    images: [...imageList(main.image), ...variants.flatMap((v) => imageList(v.image))],
    language: typeof main.inLanguage === "string" ? main.inLanguage : null,
  };
}

// ---------------------------------------------------------------- microdata

function fromMicrodata(html) {
  if (!/itemtype\s*=\s*["']?https?:\/\/schema\.org\/Product\b/i.test(html)) return {};
  const values = {};
  const re = /<(\w+)\b([^>]*\bitemprop\s*=\s*["']?(name|description|price|priceCurrency|brand|sku|image)\b["']?[^>]*)>/gi;
  for (const m of html.matchAll(re)) {
    const [, tag, attrs, prop] = m;
    if (values[prop] !== undefined && prop !== "image") continue;
    const a = attributesOf(`<${tag} ${attrs}>`);
    let value = a.content ?? (prop === "image" ? a.src || a.href : undefined);
    if (value === undefined && !/^(meta|link|img)$/i.test(tag)) {
      const close = html.slice(m.index + m[0].length, m.index + m[0].length + 20000).search(new RegExp(`</${tag}>`, "i"));
      if (close > 0) value = html.slice(m.index + m[0].length, m.index + m[0].length + close);
    }
    if (value === undefined) continue;
    if (prop === "image") (values.image ||= []).push(value);
    else values[prop] = value;
  }
  const amount = parsePrice(values.price);
  return {
    name: values.name ? oneLine(values.name) : null,
    description: values.description ? htmlToText(values.description) : null,
    brand: values.brand ? oneLine(values.brand) : null,
    sku: values.sku ? oneLine(values.sku) : null,
    price: amount ? { amount, currency: currencyOf(oneLine(values.priceCurrency || "")) } : null,
    images: values.image || [],
  };
}

// ---------------------------------------------------------------- meta tags, page data

function metaTags(html) {
  const out = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributesOf(m[0]);
    const key = String(a.property || a.name || a.itemprop || "").trim().toLowerCase();
    if (key && typeof a.content === "string") (out[key] ||= []).push(a.content);
  }
  return out;
}

// AliExpress: window._d_c_.DCData = { …, "imagePathList": [full-size photos] }
function aliExpressImages(html) {
  const start = html.indexOf("window._d_c_.DCData");
  if (start < 0) return [];
  const m = html.slice(start, start + 200000).match(/"imagePathList"\s*:\s*(\[[^\]]*\])/);
  if (!m) return [];
  try {
    return JSON.parse(m[1]).filter((u) => typeof u === "string");
  } catch {
    return [];
  }
}

// "Wireless Earbuds - AliExpress 202192403", "Linen Shirt | Shop Name" -> the product's name
function cleanTitle(title, siteName, host) {
  let name = oneLine(title).replace(/\s*[-|–—]\s*AliExpress(\s+\d+)?\s*$/i, "")
    // "Wholesale LED Strip Lights - Buy Product on Alibaba.com", "Lamp | Alibaba.com"
    .replace(/\s*[-|–—·]\s*[^|]*\bon\s+(aliexpress|alibaba)(?:\.(?:com|us|ru|[a-z.]+))?\s*(?:\d+)?\s*$/i, "")
    .replace(/\s*\|\s*(aliexpress|alibaba)(?:\.(?:com|[a-z.]+))?\s*$/i, "");
  const site = oneLine(siteName || "").replace(/\.$/, "");
  const hostName = host.replace(/^www\./, "").split(".")[0];
  for (const candidate of [site, hostName].filter((s) => s && s.length > 1)) {
    const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    name = name.replace(new RegExp(`\\s*[-|–—:·]\\s*${escaped}[^-|–—]*$`, "i"), "").replace(new RegExp(`^${escaped}\\s*[-|–—:·]\\s*`, "i"), "");
  }
  return name.trim();
}

// ---------------------------------------------------------------- listing pages (bulk add from a category page)

// Tracking parameters that never change which product a link shows: dropped so the same
// product shared twice (once from Facebook, once from a newsletter) is counted once
const TRACKING_PARAMS = new Set(["fbclid", "gclid", "dclid", "msclkid", "yclid", "_ga", "_gl", "mc_cid", "mc_eid", "igshid", "ref_src"]);

// A product link cleaned for comparing and storing: absolute http(s), no fragment, no
// tracking parameters, lower-case host, no default port, no trailing slash (except the root)
function normalizeUrl(raw, base) {
  let url;
  try { url = base ? new URL(decodeEntities(String(raw ?? "").trim()), base) : new URL(String(raw ?? "").trim()); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith("utm_") || TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
  }
  url.hostname = url.hostname.toLowerCase();
  if ((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443")) url.port = "";
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.href;
}

// The registrable part of a host ("www.shop.example" -> "shop.example"), for "same shop" checks
const registrable = (host) => host.toLowerCase().replace(/^www\./, "").split(".").slice(-2).join(".");

// Links that are never products on a listing page, whatever the shop calls its pages
const NOT_PRODUCT_PATH = /\/(login|log-in|logout|sign-?in|register|sign-?up|cart|checkout|account|my-account|search|contact|kontakt|about|ueber-uns|faq|help|hilfe|wishlist|compare|privacy|terms|agb|impressum|datenschutz|widerruf|imprint)(\/|$|\?)/i;
const NOT_PRODUCT_FILE = /\.(pdf|zip|jpg|jpeg|png|gif|webp|svg|mp4|webm|css|js|ico)(\?|$)/i;
const GENERIC_LINK_TEXT = new Set(["view", "view all", "shop now", "add to cart", "buy now", "more", "details", "read more", "see more", "discover", "show", "→", ">>"]);

// The product links a listing/category/search page shows, best first (at most `limit`):
//   1. structured data: JSON-LD ItemList (its "url" / itemOffered links), score 100
//   2. same-shop <a> links scored by their address ("/products/…", "/item/…", ".html"),
//      their text (a name and a price score best) and their surroundings (a product card)
// Navigation, category, cart and pagination links (same path as this page) are left out.
function extractProductLinks(html, pageUrl, { limit = 100 } = {}) {
  const page = normalizeUrl(pageUrl) || String(pageUrl || "");
  let pageHost = "";
  let pagePath = "/";
  try { const u = new URL(page); pageHost = u.hostname; pagePath = u.pathname; } catch { /* no links */ }
  const site = registrable(pageHost);
  const scored = new Map(); // normalized url -> { score, order }
  const offer = (raw, score, order) => {
    const url = normalizeUrl(raw, page);
    if (!url || url === page) return;
    let u;
    try { u = new URL(url); } catch { return; }
    if (registrable(u.hostname) !== site) return; // another shop: not this listing's products
    if (u.pathname === pagePath) return; // pagination / filters of this very page
    if (NOT_PRODUCT_PATH.test(u.pathname) || NOT_PRODUCT_FILE.test(u.pathname)) return;
    const prev = scored.get(url);
    if (!prev || score > prev.score) scored.set(url, { score, order });
  };

  // 1. JSON-LD ItemList
  let order = 0;
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].trim().replace(/^<!--|-->$/g, "")); } catch { continue; }
    const walk = (node, depth) => {
      if (!node || depth > 8) return;
      if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
      if (!isObject(node)) return;
      if (typesOf(node).some((t) => /ItemList/i.test(t))) {
        for (const el of list(node.itemListElement)) {
          const target = isObject(el) ? (el.item || el) : el;
          const link = typeof target === "string" ? target : target?.url || target?.["@id"];
          if (typeof link === "string") offer(link, 100, order++);
        }
      }
      for (const key of ["@graph", "mainEntity", "itemListElement"]) if (node[key]) walk(node[key], depth + 1);
    };
    walk(data, 0);
  }

  // 2. Anchors of the page
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = attributesOf(`<a ${m[1]}>`);
    const href = (attrs.href || "").trim();
    if (!href || /^(#|javascript:|mailto:|tel:)/i.test(href)) continue;
    let url;
    try { url = new URL(href, page); } catch { continue; }
    if (!["http:", "https:"].includes(url.protocol)) continue;
    const path = url.pathname.toLowerCase();
    const segments = path.split("/").filter(Boolean);
    const text = oneLine(m[2]).toLowerCase();
    if (text && /^[\d\s»›>→←«<]+$/.test(text)) continue; // pagination ("2", "»") is never a product
    let score = 0;
    if (/(^|\/)products?(\/|$)/.test(path)) score += 30;
    if (/(^|\/)items?(\/|$)/.test(path) || /\/item\//.test(path)) score += 25;
    if (/\.html?$/.test(path)) score += 10;
    if (/\/p\/[^/]/.test(path)) score += 15;
    if (segments.length > 1) score += 5;
    const last = segments[segments.length - 1] || "";
    if (last.length >= 8 && last.includes("-")) score += 5;
    if (/\d/.test(last)) score += 5;
    if (text.length >= 8) score += 10;
    if (/\d+[.,]\d{2}/.test(text) && /[$€£¥]|EUR|USD|GBP|sek|kr\b/i.test(text)) score += 15;
    if (GENERIC_LINK_TEXT.has(text)) score -= 20;
    if (/data-product|product[-_]?id/i.test(m[1])) score += 20;
    // A product card around the link ("<div class=product-card><a …>")
    const around = html.slice(Math.max(0, m.index - 400), m.index);
    if (/product[-_ ]?(card|item|tile|grid)|product[-_]?box|item[-_]?box/i.test(around.slice(around.lastIndexOf("<")))) score += 15;
    else if (/product/i.test(around)) score += 8;
    if (score <= 0) continue;
    offer(url.href, score, order++);
  }

  return [...scored.entries()]
    .sort((a, b) => b[1].score - a[1].score || a[1].order - b[1].order)
    .slice(0, Math.max(1, limit))
    .map(([url]) => url);
}

// ---------------------------------------------------------------- Facebook / Instagram

const SOCIAL_HOSTS = /(^|\.)facebook\.com$|(^|\.)fb\.com$|(^|\.)fb\.watch$|(^|\.)instagram\.com$/i;
// A login wall instead of the post: these titles never name a product
const LOGIN_TITLES = new Set(["facebook", "log in to facebook", "login to facebook", "instagram", "log in to instagram", "sign up for facebook", "sign up for instagram"]);

// "$24.99", "24,99 €", "EUR 24.99", "25 EUR", "from $10" -> { amount, currency } (currency null
// when the text gives a word that several currencies share, like "kr"). Bare numbers and
// years are not prices: a symbol or a currency word must be there.
const CURRENCY_SYMBOLS = { "$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY" };
function priceFromText(text) {
  const s = String(text ?? "");
  const withSymbol = s.match(/([$€£¥])\s*(\d[\d\s.,]*\d|\d)/) || s.match(/(\d[\d\s.,]*\d|\d)\s*([$€£¥])/);
  if (withSymbol) {
    const symbol = withSymbol[1].match(/[$€£¥]/) ? withSymbol[1] : withSymbol[2];
    const amount = parsePrice((symbol === withSymbol[1] ? withSymbol[2] : withSymbol[1]).replace(/\s/g, ""));
    if (amount) return { amount, currency: CURRENCY_SYMBOLS[symbol] || null };
  }
  const word = s.match(/\b(USD|EUR|GBP|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|AUD|CAD)\s*(\d[\d\s.,]*\d|\d)/i)
    || s.match(/(\d[\d\s.,]*\d|\d)\s*(USD|EUR|GBP|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|AUD|CAD)\b/i);
  if (word) {
    const code = (word[1].match(/[A-Z]{3}/i) ? word[1] : word[2]).toUpperCase();
    const amount = parsePrice((code === word[1].toUpperCase() ? word[2] : word[1]).replace(/\s/g, ""));
    if (amount) return { amount, currency: code };
  }
  const kr = s.match(/(\d+(?:[.,]\d{2})?)\s*kr\b/i);
  if (kr) { const amount = parsePrice(kr[1]); if (amount) return { amount, currency: null }; }
  return null;
}

// A Marketplace / post title -> the product's name and its price, when the title carries one:
// "Handmade bag - €25 | Facebook Marketplace", "Nike Shoes $45.00", "Lamp | Facebook"
function socialTitle(title) {
  let price = priceFromText(oneLine(title)); // before the suffixes are cut: "- €25 | Facebook" holds it
  let name = oneLine(title)
    .replace(/\s*[-|–—·]\s*[^\n|]*\|\s*(facebook|instagram|fb)[^\n]*$/i, "")
    .replace(/\s*\|\s*(facebook|instagram|fb)[^\n]*$/i, "")
    .replace(/\s*[-|–—]\s*(facebook marketplace|marketplace|facebook)\s*$/i, "")
    .trim();
  // Instagram shows "<user> on Instagram: \"caption…\""
  name = name.replace(/^[\w.]+\s+on\s+instagram:?\s*/i, "").replace(/^["“]|["”]$/g, "").trim();
  if (!price) price = priceFromText(name);
  if (price) {
    // Drop the price (and a dash before it) when it sits at the end or the start of the title
    name = name
      .replace(/\s*[-|–—·]?\s*[$€£¥]?\s*\d[\d\s.,]*\s*(USD|EUR|GBP|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|AUD|CAD|kr)?\s*$/i, "")
      .replace(/^[$€£¥]\s*\d[\d\s.,]*\s*(USD|EUR|GBP|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|AUD|CAD|kr)?\s*[-|–—·]?\s*/i, "")
      .trim();
  }
  if (!name || LOGIN_TITLES.has(name.toLowerCase())) return { name: null, price };
  return { name, price };
}

// The breadcrumb category ("Home > Jewelry > Rings" -> "Jewelry": the shop's section, not the
// product itself): JSON-LD BreadcrumbList names, second to last. Null when there is none.
function breadcrumbCategory(html, productName) {
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].trim().replace(/^<!--|-->$/g, "")); } catch { continue; }
    let names = null;
    const walk = (node, depth) => {
      if (!node || depth > 8 || names) return;
      if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
      if (!isObject(node)) return;
      if (typesOf(node).some((t) => /BreadcrumbList/i.test(t))) {
        names = list(node.itemListElement)
          .map((el) => (isObject(el) ? oneLine(el.name || el.item?.name || "") : ""))
          .filter(Boolean);
        return;
      }
      for (const key of ["@graph", "mainEntity"]) if (node[key]) walk(node[key], depth + 1);
    };
    walk(data, 0);
    if (names && names.length >= 2) {
      const category = names[names.length - 2];
      return category && category.toLowerCase() !== String(productName || "").trim().toLowerCase() ? category.slice(0, 100) : null;
    }
  }
  return null;
}

// ---------------------------------------------------------------- Shopify

// A Shopify product as JSON: the public endpoint (GET /products/<handle>.js, prices in
// cents) and Admin API products (prices as decimal strings) share this shape: title,
// description / body_html, vendor, images[{src}], variants[{price, compare_at_price, sku}].
// -> the same partial shape as fromJsonLd (currency stays null unless the page gives one)
function shopifyToProduct(json, currency = null) {
  if (!isObject(json) || typeof json.title !== "string" || !json.title.trim()) return null;
  const cur = currencyOf(currency) || currencyOf(json.currency);
  const money = (v) => {
    if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v) / 100 : null; // .js: cents
    return parsePrice(v); // Admin API: "12.99"
  };
  const variants = list(json.variants).filter(isObject);
  const available = (v) => v.available !== false && !(typeof v.inventory_quantity === "number" && v.inventory_quantity <= 0 && v.available === undefined);
  const picked = variants.find(available) || variants[0] || null;
  const amount = picked ? money(picked.price) : null;
  const compare = picked ? money(picked.compare_at_price) : null;
  const images = list(json.images).flatMap((im) => (typeof im === "string" ? [im] : isObject(im) && typeof im.src === "string" ? [im.src] : []));
  return {
    name: oneLine(json.title),
    description: typeof json.description === "string" && json.description.trim() ? htmlToText(json.description)
      : typeof json.body_html === "string" && json.body_html.trim() ? htmlToText(json.body_html) : null,
    brand: typeof json.vendor === "string" && json.vendor.trim() ? oneLine(json.vendor) : null,
    sku: picked && (typeof picked.sku === "string" || typeof picked.sku === "number") && String(picked.sku).trim() ? String(picked.sku).trim() : null,
    price: amount ? { amount, currency: cur } : null,
    oldPrice: amount && compare && compare > amount ? { amount: compare, currency: cur } : null,
    inStock: variants.length ? variants.some(available) : null,
    category: null,
    images,
    language: null,
  };
}

// The product JSON a Shopify theme writes into the page (<script data-product-json> and
// friends), for pages pasted by the admin and bulk reads (the single read prefers the
// live .js endpoint / Admin API, controllers/productFromUrlController.js)
function shopifyEmbedded(html) {
  const patterns = [
    /<script\b[^>]*\bdata-product-json\b[^>]*>([\s\S]*?)<\/script>/i,
    /<script\b[^>]*\bid\s*=\s*["']?ProductJson[^"'>]*["']?[^>]*>([\s\S]*?)<\/script>/i,
    /<script\b[^>]*\btype\s*=\s*["']application\/json["'][^>]*\bid\s*=\s*["']?product[-_]?json[^"'>]*["']?[^>]*>([\s\S]*?)<\/script>/i,
  ];
  for (const re of patterns) {
    const m = String(html || "").match(re);
    if (!m) continue;
    try {
      const product = shopifyToProduct(JSON.parse(decodeEntities(m[1].trim())));
      if (product) return product;
    } catch { /* not readable JSON: next pattern */ }
  }
  return null;
}

// Does this page come from a Shopify shop? (its CDN, its theme marker, or the shop domain)
function isShopifyPage(html, host) {
  return /\.myshopify\.com$/i.test(host || "") || /cdn\.shopify\.com|Shopify\.theme|shopify-section/i.test(String(html || "").slice(0, 800000));
}

// ---------------------------------------------------------------- marketplace page data

// A price written inside the page's own data blobs (AliExpress "priceText": "US $3.46",
// Alibaba "minOfferPrice": 1.2): the displayed price, where the meta tags hold none
function blobPrice(html) {
  const head = String(html || "").slice(0, 800000).replace(/\\\//g, "/");
  for (const re of [/"(?:priceText|formattedPrice)"\s*:\s*"([^"]{1,60})"/, /"(?:salePrice|offerPrice)"\s*:\s*"(US\s*\$[^"]{1,40})"/]) {
    const m = head.match(re);
    if (m) { const p = priceFromText(m[1]); if (p) return p; }
  }
  const numeric = head.match(/"(?:minPrice|offerPriceMin|minOfferPrice|lowPrice)"\s*:\s*"?([\d]+(?:[.,]\d{1,2})?)"?/);
  if (numeric) { const amount = parsePrice(numeric[1]); if (amount) return { amount, currency: null }; }
  return null;
}

// Gallery photos written in the page (AliExpress / Alibaba CDN links, a Facebook or
// Instagram post's photos): every photo link in the page data that matches `test`,
// de-duplicated by path (the same photo appears in several sizes)
function galleryImages(html, test) {
  const head = String(html || "").slice(0, 800000).replace(/\\\//g, "/");
  const out = [];
  const seen = new Set();
  for (const m of head.matchAll(/https?:\/\/[^\s"'\\<>]+/gi)) {
    let u;
    try { u = new URL(m[0].replace(/[),;]+$/, "")); } catch { continue; }
    if (!/\.(jpe?g|png|webp)$/i.test(u.pathname) || !test(u)) continue;
    const key = `${u.host}${u.pathname}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u.href);
    if (out.length >= MAX_IMAGES) break;
  }
  return out;
}

// ---------------------------------------------------------------- the product

const languageOf = (code) => {
  const lang = String(code || "").trim().toLowerCase().slice(0, 2);
  return /^[a-z]{2}$/.test(lang) ? lang : null;
};

// A page that is a bot check instead of the product: Alibaba (x5sec, punish), DataDome
// (captcha-delivery), Cloudflare, PerimeterX, Amazon (its robot check names
// api-services-support@amazon.com; its captcha form; the AWS WAF challenge it answers with
// 202), Temu (a script from /assets/chl/), reCAPTCHA forms
const BOT_CHECK = new RegExp([
  "x5secdata", "\\/_____tmd_____\\/punish", "captcha-delivery", "cf-chl-", "_cf_chl_opt", "challenge-platform",
  "challenges\\.cloudflare\\.com", "<title>\\s*Just a moment\\.\\.\\.\\s*<\\/title>", "Attention Required!", "px-captcha",
  "awsWafCookieDomainList", "gokuProps", "\\/errors\\/validateCaptcha", "opfcaptcha\\.", "api-services-support@amazon\\.com",
  "\\/assets\\/chl\\/js\\/",
  "g-recaptcha[\\s\\S]{0,2000}(robot|verify)",
].join("|"), "i");

function isCaptchaPage(html) {
  return BOT_CHECK.test(html.slice(0, 200000)) && !jsonLdProducts(html).length;
}

// The address a page gives for itself (<link rel="canonical">, else og:url) as an absolute
// http(s) address, or null: for page code an admin pasted without the page's address
function pageAddress(html) {
  const head = String(html || "").slice(0, 500000);
  const candidates = [];
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attributesOf(m[0]);
    if (/(^|\s)canonical(\s|$)/i.test(a.rel || "") && a.href) candidates.push(a.href);
  }
  candidates.push(...(metaTags(head)["og:url"] || []));
  const NOWHERE = "https://nowhere.invalid/"; // a relative address has no host of its own
  for (const raw of candidates) {
    try {
      const url = new URL(decodeEntities(String(raw).trim()), NOWHERE);
      if (url.hostname !== "nowhere.invalid" && ["http:", "https:"].includes(url.protocol)) return url.href;
    } catch { /* next */ }
  }
  return null;
}

// html: the page; pageUrl: its address (after redirects)
// -> { site, language, pageLanguage, productData, name, description, brand, sku, price, oldPrice, images }
//    price / oldPrice: { amount, currency } (currency null when the page doesn't say)
//    productData: false when the page has no product data, only a title and a share picture
//    (any web page has those: the admin is told it may not be a product page)
function productFromPage(html, pageUrl) {
  const url = new URL(pageUrl);
  const host = url.hostname.toLowerCase();
  const isAliExpress = /(^|\.)aliexpress\.(com|us|ru)$|(^|\.)aliexpress\.[a-z.]+$/.test(host);
  const isAlibaba = /(^|\.)alibaba\.(com|[a-z.]+)$/.test(host);
  const ld = fromJsonLd(html);
  const md = fromMicrodata(html);
  // Shopify themes write the product JSON into the page (exact prices, SKUs, photos)
  const shop = /shopify/i.test(html) ? shopifyEmbedded(html) : null;
  const meta = metaTags(html);
  const first = (...keys) => keys.map((k) => meta[k]?.find((v) => v && v.trim())).find(Boolean) || null;

  const siteName = first("og:site_name");
  const titleTag = (html.match(/<title\b[^>]*>([\s\S]{0,500}?)<\/title>/i) || [])[1];
  const metaTitle = first("og:title", "twitter:title");
  let name = ld.name || shop?.name || md.name || (metaTitle ? cleanTitle(metaTitle, siteName, host) : null) || (titleTag ? cleanTitle(titleTag, siteName, host) : null);

  // Facebook (post, photo, Marketplace) and Instagram: no shop data, only the share tags.
  // The crawler still gets them for public posts: the title often carries the product and
  // its price ("Handmade bag - €25 | Facebook"), the description the seller's text, and
  // og:image the photo. A login wall gives only a "Facebook" title, which becomes no name.
  const isSocial = SOCIAL_HOSTS.test(host);
  let socialPrice = null;
  if (isSocial && !ld.name && !md.name) {
    const social = socialTitle(metaTitle || titleTag || "");
    name = social.name || (ld.name || md.name || null);
    socialPrice = social.price || priceFromText(first("og:description", "twitter:description", "description") || "");
  }

  // AliExpress's page description is the site's slogan, not the product's
  const metaDescription = isAliExpress ? null : first("og:description", "twitter:description", "description");
  let description = ld.description || shop?.description || md.description || (metaDescription ? htmlToText(metaDescription) : null);
  if (isSocial && description) {
    // Drop a leading "€25 · Like new ·" / "€25. " the seller's text starts with
    description = description.replace(/^\s*(from\s+)?[$€£¥]?\s*\d[\d\s.,]*\s*(USD|EUR|GBP|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|AUD|CAD|kr)?\s*([·.\-–—]\s*){1,2}/i, "").trim() || description;
    description = description.replace(/\s*\|\s*(facebook|instagram)[^\n]*$/i, "").trim();
  }

  const metaAmount = parsePrice(first("product:price:amount", "og:price:amount", "product:sale_price:amount"));
  const metaPrice = metaAmount ? { amount: metaAmount, currency: currencyOf(first("product:price:currency", "og:price:currency", "product:sale_price:currency")) } : null;
  // AliExpress / Alibaba write the displayed price in their page data, not in meta tags
  const marketPrice = (!ld.price && !shop?.price && !md.price && !metaPrice && (isAliExpress || isAlibaba)) ? blobPrice(html) : null;
  const price = ld.price || shop?.price || md.price || metaPrice || marketPrice || socialPrice;
  const metaOld = parsePrice(first("product:original_price:amount"));
  const oldPrice = ld.oldPrice || shop?.oldPrice || (metaOld && price && metaOld > price.amount
    ? { amount: metaOld, currency: currencyOf(first("product:original_price:currency")) || price.currency }
    : null);

  // Photos: the product's own list where there is one; the page's share picture otherwise.
  // Marketplace and social pages also write their gallery into the page data: AliExpress
  // photos under /kf/ and Alibaba's under /imgextra/ on the Alicdn CDN, a post's photos on
  // Facebook's / Instagram's CDNs (profile pictures and thumbnails left out)
  const shopImages = isAliExpress ? aliExpressImages(html) : [];
  const extras = isAliExpress && !shopImages.length
    ? galleryImages(html, (u) => /(^|\.)alicdn\.com$/i.test(u.host) && u.pathname.includes("/kf/"))
    : isAlibaba
      ? galleryImages(html, (u) => /(^|\.)alicdn\.com$/i.test(u.host) && (u.pathname.includes("/imgextra/") || u.pathname.includes("/kf/")) && !/(avatar|logo|icon|sprite)/i.test(u.pathname))
      : isSocial
        ? galleryImages(html, (u) => /(fbcdn\.net|cdninstagram\.com)$/i.test(u.host) && !/\/t51\.2885-19\//.test(u.pathname) && !/\/(s150x150|s320x320|p60x60)(\/|_)/.test(u.pathname))
        : [];
  let images = ld.images?.length ? ld.images : md.images?.length ? md.images : shop?.images?.length ? shop.images : [];
  images = [...shopImages, ...images];
  if (!images.length) images = [...(meta["og:image:secure_url"] || []), ...(meta["og:image"] || []), ...(meta["twitter:image"] || [])];
  // A social post's share picture stays first; its other photos follow
  if (extras.length) images = isSocial && images.length ? [images[0], ...extras, ...images.slice(1)] : [...images, ...extras];
  const seen = new Set();
  const photos = [];
  for (const raw of images) {
    // (an empty value, e.g. og:image="" on a removed AliExpress item, would be the page itself)
    const address = decodeEntities(String(raw ?? "").trim());
    if (!address) continue;
    let u;
    try { u = new URL(address, url); } catch { continue; }
    if (!["http:", "https:"].includes(u.protocol) || /\.svgz?$/i.test(u.pathname)) continue;
    const key = `${u.host}${u.pathname}${u.search}`;
    if (seen.has(key)) continue;
    seen.add(key);
    photos.push(u.href);
    if (photos.length >= MAX_IMAGES) break;
  }

  const htmlLang = (html.match(/<html\b[^>]*\blang\s*=\s*["']?([\w-]+)/i) || [])[1];
  const pageLanguage = languageOf(ld.language) || languageOf(htmlLang) || languageOf(first("og:locale"));
  const brand = ld.brand || shop?.brand || md.brand || (first("product:brand", "og:brand") ? oneLine(first("product:brand", "og:brand")) : null);
  const sku = ld.sku || shop?.sku || md.sku || (first("product:retailer_item_id") ? oneLine(first("product:retailer_item_id")) : null);

  return {
    site: host.replace(/^www\./, ""),
    language: STORE_LANGUAGES.includes(pageLanguage) ? pageLanguage : null,
    pageLanguage,
    productData: Boolean(ld.name || ld.price || ld.images?.length || md.name || md.price || shop?.name || shop?.price || shopImages.length || extras.length || marketPrice || metaPrice || (isSocial && (price || (name && photos.length && description)))),
    name: name ? name.slice(0, MAX_NAME).trim() || null : null,
    description: description ? description.slice(0, MAX_DESCRIPTION).trim() || null : null,
    brand: brand ? brand.slice(0, 100) : null,
    sku: sku ? sku.slice(0, 64) : null,
    category: ld.category || breadcrumbCategory(html, name),
    inStock: ld.inStock ?? shop?.inStock ?? null,
    // How a Shopify product was read (embedded JSON here; the live endpoints in
    // productFromUrlController.js answer "shopify-json" / "shopify-api")
    via: shop ? "shopify-page" : null,
    price: price || null,
    oldPrice: oldPrice && price && oldPrice.amount > price.amount ? oldPrice : null,
    images: photos,
  };
}

module.exports = { productFromPage, isCaptchaPage, pageAddress, parsePrice, htmlToText, cleanTitle, extractProductLinks, normalizeUrl, priceFromText, socialTitle, shopifyToProduct, shopifyEmbedded, isShopifyPage, blobPrice, galleryImages };
