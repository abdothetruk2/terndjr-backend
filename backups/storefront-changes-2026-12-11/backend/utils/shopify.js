// Reading a Shopify product for "Fill from a product page"
// (controllers/productFromUrlController.js), best first:
//   1. Admin API REST: GET /admin/api/<version>/products.json?handle=<handle> with the
//      shop's access token (Admin > Sign-in & services: shop domain + API token, or
//      SHOPIFY_STORE / SHOPIFY_API_KEY in .env; the product form's advanced fields can
//      override both for this one import). The token alone cannot name the shop, so the
//      domain is needed too; on a *.myshopify.com address the page's host is the domain.
//   2. Admin API GraphQL: productByHandle — what newer Shopify apps are limited to when
//      their token is refused by the REST endpoints.
//   3. The shop's public product JSON: GET /products/<handle>.js (prices in cents, no key
//      needed — every Shopify shop answers it, on custom domains too).
//   4. null: the caller falls back to reading the page HTML (utils/pageProduct.js, which
//      also reads the product JSON a theme writes into the page).
// Downloads go through utils/remoteMedia.js fetchJson (public addresses only, size and
// time limits, the token header only to the first address). Nothing is saved here;
// failures fall through silently to the next source (the test route reports them).
const { fetchJson } = require("./remoteMedia");
const { shopifyToProduct, isShopifyPage } = require("./pageProduct");
const { readSettings } = require("../controllers/settingsController");

const API_VERSION = "2024-10";
const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

// A shop domain as typed ("https://Your-Shop.myshopify.com/path" -> "your-shop.myshopify.com")
const shopHost = (value) => {
  const s = String(value || "").trim().toLowerCase().replace(/^https?:\/\//i, "").split(/[/?#]/)[0];
  return HOSTNAME.test(s) ? s : "";
};

// The configured shop domain and access token (saved settings, else .env)
async function shopifyConfig() {
  let integrations = {};
  try { integrations = (await readSettings()).integrations || {}; } catch { /* .env below */ }
  return {
    store: shopHost(integrations.shopifyStore || process.env.SHOPIFY_STORE),
    token: String(integrations.shopifyApiKey || process.env.SHOPIFY_API_KEY || process.env.SHOPIFY_ACCESS_TOKEN || "").trim(),
  };
}

const parseJson = (text) => { try { return JSON.parse(text); } catch { return null; } };

const GRAPHQL_QUERY = "query($handle:String!){productByHandle(handle:$handle){title descriptionHtml vendor variants(first:50){edges{node{price compareAtPrice{amount} sku availableForSale}}} images(first:50){edges{node{src}}}}}";

// A GraphQL Admin API product (productByHandle) -> the REST/.js shape shopifyToProduct reads
function shopifyGraphqlToProduct(json) {
  const p = json?.data?.productByHandle;
  if (!p || typeof p.title !== "string" || !p.title.trim()) return null;
  const nodes = (conn) => (Array.isArray(conn?.edges) ? conn.edges : []).map((e) => e?.node).filter(Boolean);
  return shopifyToProduct({
    title: p.title,
    description: typeof p.descriptionHtml === "string" ? p.descriptionHtml : null,
    vendor: typeof p.vendor === "string" ? p.vendor : null,
    images: nodes(p.images).map((n) => n.src).filter((s) => typeof s === "string"),
    variants: nodes(p.variants).map((v) => ({
      price: v.price,
      compare_at_price: v.compareAtPrice?.amount ?? null,
      sku: v.sku,
      available: v.availableForSale,
    })),
  });
}

// The shop's own answer for the test button (Admin > Sign-in & services):
// GET /admin/api/<version>/shop.json -> { name, domain, currency }
async function shopInfo(store, token) {
  const { text } = await fetchJson(`https://${store}/admin/api/${API_VERSION}/shop.json`, {
    headers: { "X-Shopify-Access-Token": token },
  });
  const shop = parseJson(text)?.shop;
  if (!shop || typeof shop.name !== "string") throw new Error("The shop answered, but not as expected");
  return { name: shop.name, domain: String(shop.domain || store), currency: String(shop.currency || "") };
}

// -> { product, via } or null. pageUrl: the fetched page's address; html: its code
// (used only to tell a Shopify shop from any other site before asking for its JSON).
// overrides: { store, token } from the product form's advanced fields, for this one
// import only (either may be "" to fall back to the saved settings / .env).
async function fetchShopifyProduct(pageUrl, html, overrides = {}) {
  let url;
  try { url = new URL(pageUrl); } catch { return null; }
  const handle = /\/products\/([^/?#]+)/.exec(url.pathname);
  if (!handle || !isShopifyPage(html, url.hostname)) return null;
  const productHandle = decodeURIComponent(handle[1]);
  const saved = await shopifyConfig();
  const store = shopHost(overrides.store) || saved.store;
  const token = String(overrides.token || "").trim() || saved.token;

  // 1+2. Admin API, REST first, then GraphQL (exact, including data only the token can see)
  const adminHost = store || (/\.myshopify\.com$/i.test(url.hostname) ? url.hostname.toLowerCase() : "");
  if (token && adminHost) {
    try {
      const { text } = await fetchJson(`https://${adminHost}/admin/api/${API_VERSION}/products.json?handle=${encodeURIComponent(productHandle)}`, {
        headers: { "X-Shopify-Access-Token": token },
      });
      const product = shopifyToProduct((parseJson(text)?.products || [])[0] || null);
      if (product) return { product, via: "shopify-api" };
    } catch (err) {
      console.warn(`Shopify Admin API (REST) could not read ${productHandle}: ${err.message}`);
    }
    try {
      const { text } = await fetchJson(`https://${adminHost}/admin/api/${API_VERSION}/graphql.json`, {
        headers: { "X-Shopify-Access-Token": token },
        method: "POST",
        body: JSON.stringify({ query: GRAPHQL_QUERY, variables: { handle: productHandle } }),
      });
      const product = shopifyGraphqlToProduct(parseJson(text));
      if (product) return { product, via: "shopify-api" };
    } catch (err) {
      console.warn(`Shopify Admin API (GraphQL) could not read ${productHandle}: ${err.message}`);
    }
  }

  // 3. The public product JSON on the shop's own address (custom domains included)
  try {
    const { text } = await fetchJson(`${url.origin}/products/${encodeURIComponent(productHandle)}.js`);
    const product = shopifyToProduct(parseJson(text));
    if (product) return { product, via: "shopify-json" };
  } catch { /* not a Shopify address after all: the page HTML is read instead */ }
  return null;
}

module.exports = { fetchShopifyProduct, shopifyConfig, shopInfo, shopHost, shopifyGraphqlToProduct, API_VERSION };
