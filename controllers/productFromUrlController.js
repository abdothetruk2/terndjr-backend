// "Fill from a product page" in the product form.
// POST /api/admin/products/from-url  { url }       -> the product details that page shows.
// POST /api/admin/products/from-html { html, url? } -> the same, from the page's code that the
//   admin copied in their own browser (view source): for shops that refuse the store's reader
//   (bot checks, error 400/403, closed connections). Their browser has opened the page as a
//   visitor, so its code holds the product's details.
//
// Nothing is saved here: the admin picks what to keep in the form, and the photos are
// copied afterwards one by one through POST /api/admin/uploads/from-url. The page is
// downloaded with the same safeguards as photos (utils/remoteMedia.js: public addresses
// only, size and time limits) and read by utils/pageProduct.js (ratings and reviews are
// never read). Prices are also given in the store's base currency at today's rate.
const httpError = require("../utils/httpError");
const { fetchPage, unwrapLink, MESSAGES } = require("../utils/remoteMedia");
const { productFromPage, isCaptchaPage, pageAddress } = require("../utils/pageProduct");
const { fetchShopifyProduct, shopifyConfig, shopInfo, shopHost } = require("../utils/shopify");
const { rateFor } = require("../utils/exchangeRates");
const { BASE_CURRENCY, currencyDecimals } = require("../config/currency");

// Pasted page code: at most this many characters (a large shop's page is 1–3 MB, Facebook's
// post and Marketplace pages are often 10–30 MB of source code). The routes that take pasted
// code accept 64 MB of JSON (router/admin.js), and nginx must accept at least as much
// (client_max_body_size): all three limits rise together or the smallest one wins.
const MAX_PASTED_CHARS = 32 * 1000 * 1000;

const PAGE_MESSAGES = {
  badUrl: "Enter the web address of a product page (http or https)",
  captcha: "The website showed a security check instead of the product, so it can't be read automatically",
  nothing: "No product details were found on this page",
  noHtml: "Paste the code of the product page first",
  notHtml: "This is not the code of a web page. Open the page's source (Ctrl+U), copy all of it and paste it here",
  htmlTooBig: "The pasted code is larger than 32 MB. Paste the code of one product page",
  needUrl: "Enter the product page's web address too",
  captchaPasted: "This is the code of a security check, not of the product. Open the product page in your browser first, then copy its code",
  shopifyNoStore: "Enter your Shopify shop domain first (like your-shop.myshopify.com)",
  shopifyNoKey: "Enter the Shopify Admin API access token first",
};

// The website's own answer -> the message the dashboard shows (translated there:
// src/i18n/serverMessages.js). A missing page is the admin's to fix; any other refusal
// (400, 403, 429, 503…) is the website keeping automatic readers out: paste the code instead.
function refusal(status) {
  if (status === 404 || status === 410) return httpError(422, `This page does not exist on the website (error ${status})`);
  return httpError(502, `The website did not let the store read this page (error ${status})`);
}

// { amount, currency } in the page's currency -> also `base`: the amount in BASE_CURRENCY
// (null when the page names no currency or there is no exchange rate for it)
async function withBase(price) {
  if (!price) return null;
  if (!price.currency) return { ...price, base: null };
  const rate = await rateFor(price.currency).catch(() => null);
  if (!rate) return { ...price, base: null };
  const factor = 10 ** currencyDecimals(BASE_CURRENCY);
  return { ...price, base: Math.round((price.amount / rate) * factor) / factor };
}

// The answer of both routes: what the page shows, prices also in the base currency
async function answerProduct(res, product, pageUrl, extra = {}) {
  if (!product.name && !product.price && !product.images.length) throw httpError(422, PAGE_MESSAGES.nothing);
  const [price, oldPrice] = await Promise.all([withBase(product.price), withBase(product.oldPrice)]);
  res.json({ source: pageUrl, baseCurrency: BASE_CURRENCY, ...product, price, oldPrice, ...extra });
}

async function answer(res, html, pageUrl, extra = {}) {
  await answerProduct(res, productFromPage(html, pageUrl), pageUrl, extra);
}

// The product form's advanced Shopify fields (this import only, never saved): a shop
// domain and/or an Admin API token typed for one advanced scrape. Invalid values are
// ignored (the saved settings / .env then apply, utils/shopify.js)
function shopifyOverrides(body) {
  const rawKey = typeof body?.shopifyKey === "string" ? body.shopifyKey.trim() : "";
  return {
    store: shopHost(body?.shopifyStore),
    token: /^[\w-]{10,200}$/.test(rawKey) ? rawKey : "",
  };
}

// A Shopify product read through its JSON (Admin API or public endpoint), merged over
// what the page itself shows (site, language, a currency the JSON did not name)
async function answerShopify(res, shop, html, pageUrl, extra = {}) {
  const fromPage = productFromPage(html, pageUrl);
  const priceCurrency = (p) => (p?.currency ? p : p && fromPage.price?.currency ? { ...p, currency: fromPage.price.currency } : p);
  await answerProduct(res, {
    ...fromPage,
    name: shop.product.name || fromPage.name,
    description: shop.product.description || fromPage.description,
    brand: shop.product.brand || fromPage.brand,
    sku: shop.product.sku || fromPage.sku,
    price: priceCurrency(shop.product.price || fromPage.price),
    oldPrice: priceCurrency(shop.product.oldPrice || fromPage.oldPrice),
    inStock: shop.product.inStock ?? fromPage.inStock,
    images: shop.product.images?.length ? shop.product.images : fromPage.images,
    productData: true,
    via: shop.via,
  }, pageUrl, extra);
}

const webAddress = (value) => {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!/^https?:\/\/\S+$/i.test(raw) || raw.length > 2048) return null;
  try { return new URL(raw).href; } catch { return null; }
};

async function productFromUrl(req, res) {
  const raw = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  if (!/^https?:\/\/\S+$/i.test(raw) || raw.length > 2048) throw httpError(400, PAGE_MESSAGES.badUrl);

  let page;
  try {
    page = await fetchPage(raw);
  } catch (err) {
    if (err.message === MESSAGES.badUrl) throw httpError(400, PAGE_MESSAGES.badUrl);
    if (err.remoteStatus) throw Object.assign(refusal(err.remoteStatus), { detail: err.detail });
    throw err;
  }
  if (isCaptchaPage(page.html)) throw Object.assign(httpError(422, PAGE_MESSAGES.captcha), { detail: new URL(page.url).hostname });
  // A Shopify product reads most exactly from its own JSON (Admin API with the configured
  // or per-import token, else the public /products/<handle>.js); the page fills the rest
  const shop = await fetchShopifyProduct(page.url, page.html, shopifyOverrides(req.body)).catch(() => null);
  if (shop) {
    await answerShopify(res, shop, page.html, page.url);
    return;
  }
  await answer(res, page.html, page.url);
}

async function productFromHtml(req, res) {
  const html = typeof req.body?.html === "string" ? req.body.html : "";
  if (!html.trim()) throw httpError(400, PAGE_MESSAGES.noHtml);
  if (html.length > MAX_PASTED_CHARS) throw httpError(413, PAGE_MESSAGES.htmlTooBig);
  if (!/<(html|head|meta|title|script|body)\b/i.test(html.slice(0, 200000))) throw httpError(400, PAGE_MESSAGES.notHtml);

  // The address typed above the pasted code, else the one the page gives for itself
  // (needed for its photos' addresses and the shop's name)
  const typed = typeof req.body?.url === "string" && req.body.url.trim() ? unwrapLink(req.body.url.trim(), "page") : "";
  const pageUrl = webAddress(typed) || pageAddress(html);
  if (!pageUrl) throw httpError(400, typed ? PAGE_MESSAGES.badUrl : PAGE_MESSAGES.needUrl);
  if (isCaptchaPage(html)) throw httpError(422, PAGE_MESSAGES.captchaPasted);
  // Pasted code from a Shopify shop that blocked the page read: with a token (saved or
  // typed in the advanced fields) the shop's own JSON answers instead of the pasted code
  const shop = await fetchShopifyProduct(pageUrl, html, shopifyOverrides(req.body)).catch(() => null);
  if (shop) {
    await answerShopify(res, shop, html, pageUrl, { pasted: true });
    return;
  }
  await answer(res, html, pageUrl, { pasted: true });
}

// POST /api/admin/shopify/test  { store?, key? }  (Admin > Sign-in & services, Shopify panel)
// Asks the shop who it is with Admin API: a typed (unsaved) domain/key wins, a masked key
// ("••••••") means the saved one. Replies { ok, name, domain, currency }.
async function testShopify(req, res) {
  const typedKey = typeof req.body?.key === "string" ? req.body.key.trim() : "";
  const saved = await shopifyConfig();
  const store = shopHost(req.body?.store) || saved.store;
  const token = typedKey && !/^•+$/.test(typedKey) ? typedKey : saved.token;
  if (!store) throw httpError(400, PAGE_MESSAGES.shopifyNoStore);
  if (!token) throw httpError(400, PAGE_MESSAGES.shopifyNoKey);
  let info;
  try {
    info = await shopInfo(store, token);
  } catch (err) {
    if (err.remoteStatus === 401 || err.remoteStatus === 403) {
      throw httpError(400, "Shopify did not accept the access token for this shop. Check the token and that it may read products");
    }
    if (err.remoteStatus) throw Object.assign(refusal(err.remoteStatus), { detail: err.detail });
    throw err;
  }
  res.json({ ok: true, ...info });
}

module.exports = { productFromUrl, productFromHtml, testShopify, refusal, PAGE_MESSAGES, MAX_PASTED_CHARS, withBase };
