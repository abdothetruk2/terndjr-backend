// Offline tests for bulk product add from links (utils/pageProduct.js listing and
// Facebook reading, controllers/bulkUrlImportController.js preview). No network, no
// database: pasted page code stands in for pages the reader cannot fetch.
//   npm run test:bulk-url   (node --test scripts/bulk-url-test.js)
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const { productFromPage, extractProductLinks, normalizeUrl, priceFromText, socialTitle } = require("../utils/pageProduct");

// An in-memory stand-in for the Product/Category models, so commit can be tested without
// a database (injected into the module cache before the controllers are loaded)
const store = { products: [] };
function makeQuery(produce) {
  const q = {
    sort() { return q; },
    select() { return q; },
    lean: () => Promise.resolve(produce()),
    then: (resolve, reject) => Promise.resolve(produce()).then(resolve, reject),
  };
  return q;
}
function matches(doc, filter = {}) {
  return Object.entries(filter).every(([key, value]) => {
    if (key === "tags" && value && Array.isArray(value.$in)) return (doc.tags || []).some((t) => value.$in.includes(t));
    if (value && typeof value === "object" && Array.isArray(value.$in)) return value.$in.includes(doc[key]);
    return doc[key] === value;
  });
}
function makeDoc(data) {
  const doc = { ...data };
  doc.toObject = () => ({ ...doc });
  doc.markModified = () => {};
  doc.save = async () => doc;
  doc.toJSON = () => {
    const { toObject, markModified, save, toJSON, ...rest } = doc;
    return rest;
  };
  return doc;
}
const FakeProduct = {
  findOne: (filter = {}) => makeQuery(() => store.products.find((p) => matches(p, filter)) || null),
  find: (filter = {}) => makeQuery(() => store.products.filter((p) => matches(p, filter))),
  exists: (filter = {}) => makeQuery(() => store.products.some((p) => matches(p, filter))),
  create: async (data) => {
    const doc = makeDoc({ _id: `fake-${store.products.length + 1}`, ...data });
    store.products.push(doc);
    return doc;
  },
};
const FakeCategory = {
  find: () => makeQuery(() => []),
  exists: async () => false,
  create: async (data) => data,
};
require.cache[require.resolve("../modules/product")] = { exports: FakeProduct };
require.cache[require.resolve("../modules/category")] = { exports: FakeCategory };
require.cache[require.resolve("../utils/mediaStorage")] = {
  exports: { saveMedia: async (_buf, { ext }) => ({ path: `uploads/fake.${ext}` }) },
};

const { preview, commit } = require("../controllers/bulkUrlImportController");

test("pasted page code: the limit covers large Facebook pages, not just shop pages", () => {
  const { PAGE_MESSAGES, MAX_PASTED_CHARS } = require("../controllers/productFromUrlController");
  assert.equal(MAX_PASTED_CHARS, 32 * 1000 * 1000); // Facebook post/Marketplace source is often 10–30 MB
  assert.match(PAGE_MESSAGES.htmlTooBig, /32 MB/);
});

test("normalizeUrl: tracking parameters, fragment and trailing slash are dropped", () => {
  assert.equal(normalizeUrl("HTTPS://SHOP.example/products/gold-necklace/?utm_source=fb&fbclid=abc&v=2#top"), "https://shop.example/products/gold-necklace?v=2");
  assert.equal(normalizeUrl("/products/silver-ring/", "https://shop.example/collections/jewelry"), "https://shop.example/products/silver-ring");
  assert.equal(normalizeUrl("javascript:alert(1)"), null);
  assert.equal(normalizeUrl("https://user:pass@shop.example/p/1"), null);
});

test("extractProductLinks: ItemList first, then product cards; shop noise is left out", () => {
  const html = `
    <a href="/">Home</a><a href="/collections/jewelry">Jewelry</a><a href="/cart">Cart</a>
    <a href="/collections/jewelry?page=2">2</a><a href="/pages/about">About us</a>
    <div class="product-card"><a href="/products/gold-necklace?utm_source=fb">Gold Necklace €12.99</a></div>
    <a href="/products/silver-ring">Silver Ring</a>
    <a href="/products/gold-necklace?fbclid=abc">Gold Necklace again</a>
    <a href="https://other.example/products/nope">Another shop's product</a>
    <script type="application/ld+json">{"@type":"ItemList","itemListElement":[
      {"@type":"ListItem","url":"https://shop.example/products/pearl-earrings"},
      {"@type":"ListItem","item":{"@type":"Product","url":"https://shop.example/products/opal-brooch"}}]}</script>`;
  assert.deepEqual(extractProductLinks(html, "https://shop.example/collections/jewelry"), [
    "https://shop.example/products/pearl-earrings",
    "https://shop.example/products/opal-brooch",
    "https://shop.example/products/gold-necklace",
    "https://shop.example/products/silver-ring",
  ]);
});

test("priceFromText / socialTitle: a Facebook title carries the name and the price", () => {
  assert.deepEqual(priceFromText("€25 · Like new"), { amount: 25, currency: "EUR" });
  assert.deepEqual(priceFromText("Handmade bag, 25 EUR, barely used"), { amount: 25, currency: "EUR" });
  assert.deepEqual(priceFromText("Sizes 36 to 42"), null); // a bare number is not a price
  assert.deepEqual(socialTitle("Handmade bag - €25 | Facebook Marketplace"), { name: "Handmade bag", price: { amount: 25, currency: "EUR" } });
  assert.deepEqual(socialTitle("Nike Shoes $45.00"), { name: "Nike Shoes", price: { amount: 45, currency: "USD" } });
  assert.deepEqual(socialTitle("Log in to Facebook"), { name: null, price: null });
});

test("productFromPage: a public Facebook listing is a product; a login wall is not", () => {
  const listing = `<html><head>
    <meta property="og:title" content="Handmade bag - €25 | Facebook Marketplace">
    <meta property="og:description" content="€25 · Like new · Handmade crochet bag, unused.">
    <meta property="og:image" content="https://scontent.fbcdn.net/bag.jpg"></head></html>`;
  const found = productFromPage(listing, "https://www.facebook.com/marketplace/item/123");
  assert.equal(found.name, "Handmade bag");
  assert.deepEqual(found.price, { amount: 25, currency: "EUR" });
  assert.equal(found.description, "Like new · Handmade crochet bag, unused.");
  assert.deepEqual(found.images, ["https://scontent.fbcdn.net/bag.jpg"]);
  assert.equal(found.productData, true);

  const login = `<html><head><meta property="og:title" content="Log in to Facebook">
    <meta property="og:image" content="https://scontent.fbcdn.net/logo.jpg"></head></html>`;
  const walled = productFromPage(login, "https://www.facebook.com/permalink.php?id=1");
  assert.equal(walled.name, null);
  assert.equal(walled.price, null);
});

test("productFromPage: JSON-LD category and stock come along for the preview", () => {
  const html = `<script type="application/ld+json">
    {"@type":"Product","name":"Gold ring","category":"Jewelry > Rings",
     "offers":{"@type":"Offer","price":"12.99","priceCurrency":"EUR","availability":"https://schema.org/OutOfStock"}}</script>
    <script type="application/ld+json">
    {"@type":"BreadcrumbList","itemListElement":[{"name":"Home"},{"name":"Jewelry"},{"name":"Gold ring"}]}</script>`;
  const found = productFromPage(html, "https://shop.example/products/gold-ring");
  assert.equal(found.category, "Rings"); // the product's own category path wins
  assert.equal(found.inStock, false);
});

// POST /products/bulk-from-url/preview through Express, with the API's own error rule
async function postPreview(body) {
  return postTo(preview, body);
}

async function postCommit(body) {
  return postTo(commit, body);
}

async function postTo(handler, body) {
  const app = express();
  app.post("/preview", express.json({ limit: "25mb" }), handler);
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    res.status(status).json({ message: status >= 500 && !err.expose ? "Server error" : err.message });
  });
  const server = http.createServer(app).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    // http.request, not fetch: fetch may go through a proxy in some environments
    const payload = JSON.stringify(body);
    const { status, data } = await new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: server.address().port,
        path: "/preview",
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
      }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
      });
      req.on("error", reject);
      req.end(payload);
    });
    return { status, data };
  } finally {
    server.close();
  }
}

const PRODUCT_HTML = `<html><head><title>Gold ring | Shop</title>
  <script type="application/ld+json">{"@type":"Product","name":"Gold ring","description":"Shiny.","sku":"GR-1",
  "image":"https://shop.example/img/ring.jpg",
  "offers":{"@type":"Offer","price":"12.99","priceCurrency":"EUR","availability":"https://schema.org/InStock"}}</script></head></html>`;

const LISTING_HTML = `<html><head><title>Jewelry | Shop</title></head><body>
  <div class="product-card"><a href="/products/gold-ring">Gold Ring €12.99</a></div>
  <div class="product-card"><a href="/products/silver-ring">Silver Ring €9.99</a></div></body></html>`;

test("preview: pasted product code becomes an editable row, EUR needs no rate", async () => {
  const { status, data } = await postPreview({ items: [{ url: "https://shop.example/products/gold-ring", html: PRODUCT_HTML }] });
  assert.equal(status, 200);
  assert.equal(data.results.length, 1);
  const row = data.results[0];
  assert.equal(row.status, "ok");
  assert.equal(row.name, "Gold ring");
  assert.equal(row.sku, "GR-1");
  assert.deepEqual(row.price, { amount: 12.99, currency: "EUR", base: 12.99 });
  assert.equal(row.inStock, true);
  assert.deepEqual(row.images, ["https://shop.example/img/ring.jpg"]);
});

test("preview: a listing page returns its product links instead of one wrong product", async () => {
  const { status, data } = await postPreview({
    items: [{ url: "https://shop.example/collections/jewelry", html: LISTING_HTML }],
    expandListings: false,
  });
  assert.equal(status, 200);
  assert.equal(data.results.length, 1);
  assert.equal(data.results[0].status, "listing");
  assert.deepEqual(data.results[0].links, [
    "https://shop.example/products/gold-ring",
    "https://shop.example/products/silver-ring",
  ]);
});

test("preview: a Facebook login wall pasted by the admin fails with the paste hint, others still work", async () => {
  const login = `<html><head><meta property="og:title" content="Log in to Facebook"></head></html>`;
  const { status, data } = await postPreview({
    items: [
      { url: "https://www.facebook.com/permalink.php?id=9", html: login },
      { url: "https://shop.example/products/gold-ring", html: PRODUCT_HTML },
    ],
  });
  assert.equal(status, 200);
  assert.equal(data.results.length, 2);
  assert.equal(data.results[0].status, "failed");
  assert.match(data.results[0].error, /Facebook showed a login page/);
  assert.equal(data.results[1].status, "ok");
});

test("preview: bad input is one failed row, an empty reading is a clear 400", async () => {
  const bad = await postPreview({ urls: ["not a link"] });
  assert.equal(bad.status, 200);
  assert.equal(bad.data.results.length, 1);
  assert.equal(bad.data.results[0].status, "failed");
  assert.match(bad.data.results[0].error, /web address/);

  const empty = await postPreview({ urls: [] });
  assert.equal(empty.status, 400);
  assert.equal(empty.data.message, "Paste at least one product page link");
});

// ---------- commit, against the in-memory store above ----------

const RING_ROW = {
  url: "https://shop.example/products/gold-ring?utm_source=fb",
  sourceUrl: "https://shop.example/collections/jewelry",
  name: "Gold ring", description: "Shiny.", brand: "trend gr", sku: "GR-1",
  price: 12.99, old_price: 19.99, category: "", language: "en",
  images: ["https://shop.example/img/ring.jpg"],
};

test("commit: a read row becomes a hidden product, price adjusted, source remembered", async () => {
  store.products.length = 0;
  const { status, data } = await postCommit({
    rows: [RING_ROW],
    options: { mode: "upsert", matchBy: "source", hidden: true, copyImages: false, priceAdjustPercent: 20, defaultStock: 7 },
  });
  assert.equal(status, 200);
  assert.equal(data.created, 1);
  assert.equal(store.products.length, 1);
  const product = store.products[0];
  assert.equal(product.price, "15.59"); // 12.99 × 1.20
  assert.equal(product.old_price, "23.99");
  assert.equal(product.discount, 35);
  assert.equal(product.is_active, false); // hidden until checked
  assert.equal(product.stock, 7);
  assert.equal(product.slug, "gold-ring");
  assert.equal(product.image, "https://shop.example/img/ring.jpg"); // copyImages off: address kept
  assert.deepEqual(product.tags, ["source:https://shop.example/products/gold-ring"]); // tracking parameter gone
});

test("commit: the same links again update the same product instead of duplicating it", async () => {
  const again = await postCommit({
    rows: [{ ...RING_ROW, price: 10, old_price: null }],
    options: { mode: "upsert", matchBy: "source", hidden: true, copyImages: false },
  });
  assert.equal(again.data.updated, 1);
  assert.equal(again.data.created, 0);
  assert.equal(store.products.length, 1);
  assert.equal(store.products[0].price, "10");

  const skipped = await postCommit({
    rows: [RING_ROW],
    options: { mode: "create", matchBy: "source", copyImages: false },
  });
  assert.equal(skipped.data.skipped, 1);
  assert.equal(store.products.length, 1);
});

test("commit: a row without a price fails alone; foreign-language text is kept and copied to English", async () => {
  const { data } = await postCommit({
    rows: [
      { ...RING_ROW, url: "https://shop.example/products/no-price", sku: "NP-1", price: "" },
      {
        url: "https://shop.example/products/goldring", name: "Goldring", description: "Glänzend.",
        brand: "", sku: "GR-2", price: 9.5, old_price: null, category: "", language: "de", images: [],
      },
    ],
    options: { mode: "create", matchBy: "source", copyImages: false },
  });
  assert.equal(data.created, 1);
  assert.equal(data.failed.length, 1);
  assert.match(data.failed[0].message, /price/);
  const german = store.products.find((p) => p.sku === "GR-2");
  assert.deepEqual(german.name, { de: "Goldring", en: "Goldring" });
  assert.equal(german.slug, "goldring");
});
