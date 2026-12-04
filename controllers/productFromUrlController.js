// "Fill from a product page" in the product form.
// POST /api/admin/products/from-url  { url } -> the product details that page shows.
//
// Nothing is saved here: the admin picks what to keep in the form, and the photos are
// copied afterwards one by one through POST /api/admin/uploads/from-url. The page is
// downloaded with the same safeguards as photos (utils/remoteMedia.js: public addresses
// only, size and time limits) and read by utils/pageProduct.js (ratings and reviews are
// never read). Prices are also given in the store's base currency at today's rate.
const httpError = require("../utils/httpError");
const { fetchPage, MESSAGES } = require("../utils/remoteMedia");
const { productFromPage, isCaptchaPage } = require("../utils/pageProduct");
const { rateFor } = require("../utils/exchangeRates");
const { BASE_CURRENCY, currencyDecimals } = require("../config/currency");

const PAGE_MESSAGES = {
  badUrl: "Enter the web address of a product page (http or https)",
  captcha: "The website showed a security check instead of the product, so it can't be read automatically",
  nothing: "No product details were found on this page",
};

// Answers shops give a server they don't want to serve (bot protection, rate limits)
const REFUSED = /^The website answered with error (401|403|429|503)$/;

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

async function productFromUrl(req, res) {
  const raw = typeof req.body?.url === "string" ? req.body.url.trim() : "";
  if (!/^https?:\/\/\S+$/i.test(raw) || raw.length > 2048) throw httpError(400, PAGE_MESSAGES.badUrl);

  let page;
  try {
    page = await fetchPage(raw);
  } catch (err) {
    if (err.message === MESSAGES.badUrl) throw httpError(400, PAGE_MESSAGES.badUrl);
    const refused = REFUSED.exec(err.message || "");
    if (refused) throw httpError(502, `The website did not let the store read this page (error ${refused[1]})`);
    throw err;
  }
  if (isCaptchaPage(page.html)) throw httpError(422, PAGE_MESSAGES.captcha);

  const product = productFromPage(page.html, page.url);
  if (!product.name && !product.price && !product.images.length) throw httpError(422, PAGE_MESSAGES.nothing);

  const [price, oldPrice] = await Promise.all([withBase(product.price), withBase(product.oldPrice)]);
  res.json({ source: page.url, baseCurrency: BASE_CURRENCY, ...product, price, oldPrice });
}

module.exports = { productFromUrl, PAGE_MESSAGES };
