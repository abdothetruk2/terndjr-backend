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
async function answer(res, html, pageUrl, extra = {}) {
  const product = productFromPage(html, pageUrl);
  if (!product.name && !product.price && !product.images.length) throw httpError(422, PAGE_MESSAGES.nothing);
  const [price, oldPrice] = await Promise.all([withBase(product.price), withBase(product.oldPrice)]);
  res.json({ source: pageUrl, baseCurrency: BASE_CURRENCY, ...product, price, oldPrice, ...extra });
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
  await answer(res, html, pageUrl, { pasted: true });
}

module.exports = { productFromUrl, productFromHtml, refusal, PAGE_MESSAGES, MAX_PASTED_CHARS, withBase };
