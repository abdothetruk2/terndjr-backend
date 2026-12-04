// Reads the product a web page shows, for "Fill from a product page" in the product form
// (POST /api/admin/products/from-url): name, description, price, old price, brand, SKU and
// photos. Pure functions on the page's HTML (utils/remoteMedia.js#fetchPage downloads it).
//
// Sources, best first, field by field:
//   1. structured data: JSON-LD schema.org Product / ProductGroup (Shopify, WooCommerce,
//      Magento, Shopware and most shops publish it for Google)
//   2. microdata (itemtype schema.org/Product, itemprop="name", "price"…)
//   3. AliExpress: the product's photo list in the page's own data (DCData.imagePathList);
//      its price and description load later in the browser, so they are not in the page
//   4. Open Graph and product meta tags (og:title, product:price:amount…), then <title>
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

// The price of an offer (Offer, AggregateOffer, a list of offers) and its crossed-out price
function offerPrices(offers) {
  let price = null;
  let oldPrice = null;
  for (const offer of list(offers).flatMap((o) => (isObject(o) && o.offers ? list(o.offers) : [o]))) {
    if (!isObject(offer)) continue;
    const specs = list(offer.priceSpecification).filter(isObject);
    const currency = currencyOf(offer.priceCurrency) || currencyOf(specs[0]?.priceCurrency);
    const amount = parsePrice(offer.price ?? offer.lowPrice ?? specs.find((s) => !/Strikethrough|ListPrice|MSRP|SRP/i.test(String(s.priceType || "")))?.price);
    if (!price && amount !== null && amount > 0) price = { amount, currency };
    const strike = specs.find((s) => /Strikethrough|ListPrice|MSRP|SRP/i.test(String(s.priceType || "")));
    const strikeAmount = parsePrice(strike?.price);
    if (!oldPrice && strikeAmount) oldPrice = { amount: strikeAmount, currency: currencyOf(strike.priceCurrency) || currency };
    if (price && oldPrice) break;
  }
  return { price, oldPrice };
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
  const { price, oldPrice } = offerPrices(priced.offers);
  const sku = [main.sku, priced.sku, main.mpn, priced.mpn].find((v) => typeof v === "string" || typeof v === "number");
  return {
    name: typeof main.name === "string" ? oneLine(main.name) : null,
    description: typeof main.description === "string" ? htmlToText(main.description) : null,
    brand: brandOf(main.brand) || brandOf(priced.brand) || brandOf(main.manufacturer),
    sku: sku !== undefined ? String(sku).trim() : null,
    price,
    oldPrice,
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
  let name = oneLine(title).replace(/\s*[-|–—]\s*AliExpress(\s+\d+)?\s*$/i, "");
  const site = oneLine(siteName || "").replace(/\.$/, "");
  const hostName = host.replace(/^www\./, "").split(".")[0];
  for (const candidate of [site, hostName].filter((s) => s && s.length > 1)) {
    const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    name = name.replace(new RegExp(`\\s*[-|–—:·]\\s*${escaped}[^-|–—]*$`, "i"), "").replace(new RegExp(`^${escaped}\\s*[-|–—:·]\\s*`, "i"), "");
  }
  return name.trim();
}

// ---------------------------------------------------------------- the product

const languageOf = (code) => {
  const lang = String(code || "").trim().toLowerCase().slice(0, 2);
  return /^[a-z]{2}$/.test(lang) ? lang : null;
};

// A page that is a bot check instead of the product (Alibaba, Cloudflare and others)
function isCaptchaPage(html) {
  const head = html.slice(0, 200000);
  return /x5secdata|\/_____tmd_____\/punish|captcha-delivery|cf-chl-|challenge-platform|Attention Required!|px-captcha|g-recaptcha[\s\S]{0,2000}(robot|verify)/i.test(head)
    && !jsonLdProducts(html).length;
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
  const ld = fromJsonLd(html);
  const md = fromMicrodata(html);
  const meta = metaTags(html);
  const first = (...keys) => keys.map((k) => meta[k]?.find((v) => v && v.trim())).find(Boolean) || null;

  const siteName = first("og:site_name");
  const titleTag = (html.match(/<title\b[^>]*>([\s\S]{0,500}?)<\/title>/i) || [])[1];
  const metaTitle = first("og:title", "twitter:title");
  const name = ld.name || md.name || (metaTitle ? cleanTitle(metaTitle, siteName, host) : null) || (titleTag ? cleanTitle(titleTag, siteName, host) : null);

  // AliExpress's page description is the site's slogan, not the product's
  const metaDescription = isAliExpress ? null : first("og:description", "twitter:description", "description");
  const description = ld.description || md.description || (metaDescription ? htmlToText(metaDescription) : null);

  const metaAmount = parsePrice(first("product:price:amount", "og:price:amount", "product:sale_price:amount"));
  const metaPrice = metaAmount ? { amount: metaAmount, currency: currencyOf(first("product:price:currency", "og:price:currency", "product:sale_price:currency")) } : null;
  const price = ld.price || md.price || metaPrice;
  const metaOld = parsePrice(first("product:original_price:amount"));
  const oldPrice = ld.oldPrice || (metaOld && price && metaOld > price.amount
    ? { amount: metaOld, currency: currencyOf(first("product:original_price:currency")) || price.currency }
    : null);

  // Photos: the product's own list where there is one; the page's share picture otherwise
  const shopImages = isAliExpress ? aliExpressImages(html) : [];
  let images = ld.images?.length ? ld.images : md.images?.length ? md.images : [];
  images = [...shopImages, ...images];
  if (!images.length) images = [...(meta["og:image:secure_url"] || []), ...(meta["og:image"] || []), ...(meta["twitter:image"] || [])];
  const seen = new Set();
  const photos = [];
  for (const raw of images) {
    let u;
    try { u = new URL(decodeEntities(String(raw).trim()), url); } catch { continue; }
    if (!["http:", "https:"].includes(u.protocol) || /\.svgz?$/i.test(u.pathname)) continue;
    const key = `${u.host}${u.pathname}${u.search}`;
    if (seen.has(key)) continue;
    seen.add(key);
    photos.push(u.href);
    if (photos.length >= MAX_IMAGES) break;
  }

  const htmlLang = (html.match(/<html\b[^>]*\blang\s*=\s*["']?([\w-]+)/i) || [])[1];
  const pageLanguage = languageOf(ld.language) || languageOf(htmlLang) || languageOf(first("og:locale"));
  const brand = ld.brand || md.brand || (first("product:brand", "og:brand") ? oneLine(first("product:brand", "og:brand")) : null);
  const sku = ld.sku || md.sku || (first("product:retailer_item_id") ? oneLine(first("product:retailer_item_id")) : null);

  return {
    site: host.replace(/^www\./, ""),
    language: STORE_LANGUAGES.includes(pageLanguage) ? pageLanguage : null,
    pageLanguage,
    productData: Boolean(ld.name || ld.price || ld.images?.length || md.name || md.price || shopImages.length || metaPrice),
    name: name ? name.slice(0, MAX_NAME).trim() || null : null,
    description: description ? description.slice(0, MAX_DESCRIPTION).trim() || null : null,
    brand: brand ? brand.slice(0, 100) : null,
    sku: sku ? sku.slice(0, 64) : null,
    price: price || null,
    oldPrice: oldPrice && price && oldPrice.amount > price.amount ? oldPrice : null,
    images: photos,
  };
}

module.exports = { productFromPage, isCaptchaPage, parsePrice, htmlToText, cleanTitle };
