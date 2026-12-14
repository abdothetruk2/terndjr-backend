// Offline tests for the pages' heads for search engines and link previews
// (controllers/seoPageController.js) and for the sitemap (controllers/sitemapController.js).
// No database, no network: the models and the settings are stand-ins, the storefront's texts
// are the real src/locales and src/legal files.
//   npm run test:seo   (node --test scripts/seo-page-test.js)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

// ---------------------------------------------------------------- stand-ins

const products = [
  {
    id: 91, slug: "led-mirror", is_active: true, price: "24.9", stock: 3, track_inventory: true,
    name: { de: "LED-Spiegel", en: "LED mirror", ar: "مرآة LED" },
    description: { de: "Ein Spiegel mit Licht.\n\nDrei Stufen.", en: "A mirror with light." },
    image: "uploads/mirror.webp", images: ["uploads/mirror.webp", "/uploads/side.jpg", "uploads/clip.mp4", "https://cdn.example.com/x.jpg"],
    sku: "M-91", brand: "Lumi", category: "bath", updated_at: new Date("2026-12-01T10:00:00Z"),
  },
  {
    id: 92, slug: "trap", is_active: true, price: "5", stock: 0, track_inventory: true,
    name: { en: "</script><script>alert(1)</script> & \"quotes\"" }, description: {}, image: "", category: "",
  },
  { id: 93, slug: "hidden", is_active: false, price: "5", name: { en: "Hidden" } },
];
const categories = [
  { id: 1, slug: "home", name: { de: "Zuhause", en: "Home" }, parent_id: null },
  { id: 2, slug: "bath", name: { de: "Bad", en: "Bath" }, parent_id: 1, description: { en: "Everything for the bathroom." }, updatedAt: new Date("2026-11-02T00:00:00Z") },
  { id: 3, slug: "old", name: { en: "Old" }, isActive: false },
];
let settings;
const baseSettings = () => ({
  branding: { siteName: "trendgr", logo: "uploads/logo.png" },
  store: { email: "shop@example.com", phone: "+49 1", address: "Münsterstraße 11, 49525 Lengerich" },
  social: { facebook: "https://www.facebook.com/profile.php?id=615", instagram: "https://www.instagram.com/shop/?__d=1%3Futm_source", x: "" },
  seo: { title: { en: "trendgr" }, description: { en: "Trending gadgets at clear prices." }, ogImage: "uploads/og.jpg", noindex: false },
  localization: { defaultLanguage: "de", languages: ["en", "de", "ar", "fr", "es"], detectLanguage: true },
  advanced: { maintenance: false },
  product: {},
  texts: {},
});

function query(result) {
  const q = {
    _limit: null,
    select: () => q,
    sort: () => q,
    limit: (n) => { q._limit = n; return q; },
    lean: () => Promise.resolve(q._limit == null || result == null ? result : result.slice(0, q._limit)),
  };
  return q;
}
const matches = (doc, filter) => Object.entries(filter).every(([key, want]) => {
  if (key === "$or") return want.some((sub) => matches(doc, sub));
  if (want && typeof want === "object") {
    if ("$ne" in want) return doc[key] !== want.$ne;
    if ("$in" in want) return want.$in.includes(doc[key]);
    if ("$nin" in want) return !want.$nin.includes(doc[key]);
  }
  return doc[key] === want;
});
const fakes = {
  "modules/product": {
    findOne: (filter) => query(products.find((p) => matches(p, filter)) || null),
    find: (filter) => query(products.filter((p) => matches(p, filter))),
  },
  "modules/category": { find: (filter) => query(categories.filter((c) => matches(c, filter))) },
  "controllers/settingsController": { readSettings: async () => settings },
};
for (const [name, exports] of Object.entries(fakes)) {
  const file = require.resolve(path.join(__dirname, "..", name));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

const dist = fs.mkdtempSync(path.join(os.tmpdir(), "seo-page-test-"));
fs.writeFileSync(path.join(dist, "index.html"), [
  "<!doctype html>",
  '<html lang="en">',
  "  <head>",
  '    <meta charset="UTF-8" />',
  '    <meta name="description" content="Built-in description" />',
  "    <title>Built-in title</title>",
  "  </head>",
  '  <body><div id="root"></div></body>',
  "</html>",
].join("\n"));
process.env.DIST_DIR = dist;
process.env.SITE_URL = "https://www.trend-gr.de";

const cache = require("../utils/cache");
const { servePage } = require("../controllers/seoPageController");
const { getSitemap } = require("../controllers/sitemapController");

const app = express();
app.get("/sitemap.xml", getSitemap);
app.get(/^\/(?!api(?:\/|$)|uploads\/)/, servePage); // as in server.js
app.use((req, res) => res.status(404).send("404 handler"));

let server;
let origin;
test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => {
  server.close();
  fs.rmSync(dist, { recursive: true, force: true });
});
test.beforeEach(async () => {
  settings = baseSettings();
  await cache.bump(); // a new cache generation: the controllers read the settings again
});

const SITE = "https://www.trend-gr.de";
async function page(address, headers = {}) {
  const res = await fetch(`${origin}${address}`, { headers, redirect: "manual" });
  const html = await res.text();
  // Attribute values as a browser reads them (&amp; is &)
  const decode = (value) => value?.replace(/&(amp|lt|gt|quot|#39);/g, (m, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[name]);
  const all = (re) => [...html.matchAll(re)].map((m) => decode(m[1]));
  const jsonLd = /<script type="application\/ld\+json" id="seo-jsonld">([\s\S]*?)<\/script>/.exec(html);
  return {
    res, html,
    title: /<title>([\s\S]*?)<\/title>/.exec(html)?.[1],
    htmlTag: /<html[^>]*>/.exec(html)?.[0],
    canonical: all(/<link rel="canonical" href="([^"]*)"/g),
    alternates: all(/<link rel="alternate" hreflang="([^"]*)"/g),
    hrefOf: (lang) => decode(new RegExp(`hreflang="${lang}" href="([^"]*)"`).exec(html)?.[1]),
    meta: (key) => decode(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`).exec(html)?.[1]),
    descriptions: all(/<meta name="description" content="([^"]*)"/g),
    graph: jsonLd ? JSON.parse(jsonLd[1])["@graph"] : null,
  };
}

// ---------------------------------------------------------------- page heads

test("product page: its language, canonical address with the slug, alternates, preview and structured data", async () => {
  // Another name of the product (no slug, a wrong one) moves to its own address for good
  const moved = await page("/product/91/wrong-slug?lang=de&utm_source=fb");
  assert.equal(moved.res.status, 301);
  assert.equal(moved.res.headers.get("location"), "/product/91/led-mirror?lang=de&utm_source=fb");
  const p = await page("/product/91/led-mirror?lang=de&utm_source=fb");
  assert.equal(p.res.status, 200);
  assert.equal(p.htmlTag, '<html lang="de" dir="ltr">');
  assert.equal(p.title, "LED-Spiegel | trendgr");
  assert.deepEqual(p.descriptions, ["Ein Spiegel mit Licht. Drei Stufen."]);
  assert.deepEqual(p.canonical, [`${SITE}/product/91/led-mirror?lang=de`]);
  assert.deepEqual(p.alternates, ["en", "de", "ar", "fr", "es", "x-default"]);
  assert.equal(p.hrefOf("ar"), `${SITE}/product/91/led-mirror?lang=ar`);
  assert.equal(p.hrefOf("x-default"), `${SITE}/product/91/led-mirror`);
  assert.equal(p.meta("og:type"), "product");
  assert.equal(p.meta("og:url"), `${SITE}/product/91/led-mirror?lang=de`);
  assert.equal(p.meta("og:image"), `${SITE}/uploads/mirror.webp`);
  assert.equal(p.meta("og:locale"), "de_DE");
  assert.equal(p.meta("robots"), undefined);

  const [product, trail] = p.graph;
  assert.equal(product["@type"], "Product");
  assert.equal(product.name, "LED-Spiegel");
  // Photos as full addresses, once each, without videos
  assert.deepEqual(product.image, [`${SITE}/uploads/mirror.webp`, `${SITE}/uploads/side.jpg`, "https://cdn.example.com/x.jpg"]);
  const { shippingDetails, hasMerchantReturnPolicy, ...offer } = product.offers;
  assert.deepEqual(offer, {
    "@type": "Offer", url: `${SITE}/product/91/led-mirror`, price: "24.90", priceCurrency: "EUR",
    availability: "https://schema.org/InStock", itemCondition: "https://schema.org/NewCondition",
    seller: { "@type": "Organization", name: "trendgr" },
  });
  // Merchant listing details: delivery time in days and the 14-day withdrawal
  assert.equal(shippingDetails["@type"], "OfferShippingDetails");
  assert.equal(shippingDetails.deliveryTime.transitTime.unitCode, "DAY");
  assert.ok(shippingDetails.deliveryTime.transitTime.maxValue >= shippingDetails.deliveryTime.transitTime.minValue);
  assert.equal(hasMerchantReturnPolicy.merchantReturnDays, 14);
  assert.equal(hasMerchantReturnPolicy.merchantReturnLink, `${SITE}/withdrawal`);
  // The gallery video as structured data, with the photos as its still pictures
  assert.deepEqual(product.video, [{
    "@type": "VideoObject", name: "LED-Spiegel",
    description: "Ein Spiegel mit Licht. Drei Stufen.",
    thumbnailUrl: product.image,
    contentUrl: `${SITE}/uploads/clip.mp4`,
    uploadDate: "2026-12-01T10:00:00.000Z",
  }]);
  assert.equal(product.sku, "M-91");
  assert.deepEqual(product.brand, { "@type": "Brand", name: "Lumi" });
  assert.deepEqual(trail.itemListElement.map((item) => item.name), ["Startseite", "Zuhause", "Bad", "LED-Spiegel"]);
  assert.equal(trail.itemListElement[2].item, `${SITE}/category/bath`);
  assert.equal(trail.itemListElement[3].item, undefined);
});

test("product page without ?lang=: the browser's language, the x-default address as canonical", async () => {
  const p = await page("/product/91/led-mirror", { "Accept-Language": "ar-EG,ar;q=0.9,en;q=0.8" });
  assert.equal(p.htmlTag, '<html lang="ar" dir="rtl">');
  assert.equal(p.title, "مرآة LED | trendgr");
  assert.deepEqual(p.canonical, [`${SITE}/product/91/led-mirror`]);
  assert.equal(p.res.headers.get("vary"), "Accept-Language");
  // Search engines send no language: the store's main one
  const plain = await page("/product/91/led-mirror");
  assert.equal(plain.htmlTag, '<html lang="de" dir="ltr">');
});

test("names with HTML in them stay text: in the title, the tags and the structured data", async () => {
  const p = await page("/product/92/trap?lang=en");
  assert.ok(!p.html.includes("<script>alert(1)"), "no script from a product name");
  assert.equal(p.html.match(/<title>([\s\S]*?)<\/title>/)[1], "&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot; | trendgr");
  assert.equal(p.meta("og:title"), '</script><script>alert(1)</script> & "quotes" | trendgr');
  assert.equal(p.graph[0].name, '</script><script>alert(1)</script> & "quotes"');
  assert.equal(p.graph[0].offers.availability, "https://schema.org/OutOfStock");
  assert.equal(p.graph[0].image, undefined);
  assert.equal(p.graph[0].video, undefined, "no photo, no video data (a video needs a thumbnail)");
  // No photo of its own: the store's picture for previews
  assert.equal(p.meta("og:image"), `${SITE}/uploads/og.jpg`);
});

test("a product or category that does not exist: 404 with noindex, no canonical, no structured data", async () => {
  for (const address of ["/product/99999/gone", "/product/93/hidden", "/product/abc", "/category/nothing-here", "/category/old"]) {
    const p = await page(address);
    assert.equal(p.res.status, 404, address);
    assert.equal(p.meta("robots"), "noindex, nofollow", address);
    assert.deepEqual(p.canonical, [], address);
    assert.deepEqual(p.alternates, [], address);
    assert.equal(p.graph, null, address);
    assert.ok(p.html.includes('<div id="root">'), "the app still shows its own page");
  }
});

test("category page: one address per category, by its slug", async () => {
  const bySlug = await page("/category/bath?lang=en&sort=price-asc");
  assert.equal(bySlug.res.status, 200);
  assert.equal(bySlug.title, "Bath | trendgr");
  assert.deepEqual(bySlug.descriptions, ["Everything for the bathroom."]);
  assert.deepEqual(bySlug.canonical, [`${SITE}/category/bath?lang=en`]);
  assert.deepEqual(bySlug.graph[0].itemListElement.map((item) => item.name), ["Home", "Bath"]);
  // The numeric id moves to the slug address for good; the shop filter keeps its canonical
  const moved = await page("/category/2?lang=en");
  assert.equal(moved.res.status, 301);
  assert.equal(moved.res.headers.get("location"), "/category/bath?lang=en");
  assert.deepEqual((await page("/shop?category=bath&lang=en")).canonical, [`${SITE}/category/bath?lang=en`]);
  // Pages beyond the first keep their number; the first is the category itself
  assert.deepEqual((await page("/category/bath?page=3&lang=en")).canonical, [`${SITE}/category/bath?page=3&lang=en`]);
  assert.deepEqual((await page("/category/bath?page=1&lang=en")).canonical, [`${SITE}/category/bath?lang=en`]);
  assert.equal((await page("/category/bath?page=3")).hrefOf("fr"), `${SITE}/category/bath?page=3&lang=fr`);
});

test("homepage: the store's title, description and preview picture, Organization and WebSite data", async () => {
  const p = await page("/?lang=en&fbclid=x");
  assert.equal(p.title, "trendgr");
  assert.deepEqual(p.descriptions, ["Trending gadgets at clear prices."]);
  assert.deepEqual(p.canonical, [`${SITE}/?lang=en`]);
  assert.equal(p.meta("og:image"), `${SITE}/uploads/og.jpg`);
  const [organization, website] = p.graph;
  assert.equal(organization.logo, `${SITE}/uploads/logo.png`);
  assert.deepEqual(organization.sameAs, ["https://www.facebook.com/profile.php?id=615", "https://www.instagram.com/shop/"]);
  assert.deepEqual(organization.address, { "@type": "PostalAddress", streetAddress: "Münsterstraße 11", postalCode: "49525", addressLocality: "Lengerich" });
  assert.equal(website.inLanguage, "en");
});

test("fixed pages: their own titles; legal pages as the app shows them (German or English)", async () => {
  const shop = await page("/shop?lang=en");
  assert.ok(shop.title.endsWith(" | trendgr") && shop.title.length > " | trendgr".length);
  assert.deepEqual(shop.canonical, [`${SITE}/shop?lang=en`]);
  assert.equal((await page("/imprint?lang=de")).title, "Impressum | trendgr");
  assert.equal((await page("/imprint?lang=fr")).title, "Legal notice | trendgr");
  assert.equal((await page("/privacy?lang=de")).title, "Datenschutzerklärung | trendgr");
});

test("other names of pages redirect for good, with their query and section", async () => {
  let p = await page("/impressum?lang=de");
  assert.equal(p.res.status, 301);
  assert.equal(p.res.headers.get("location"), "/imprint?lang=de");
  p = await page("/vertrag-widerrufen");
  assert.equal(p.res.headers.get("location"), "/withdrawal#withdraw");
  p = await page("/AGB/");
  assert.equal(p.res.headers.get("location"), "/terms");
});

test("personal pages and files: the plain page, and files are not pages", async () => {
  const cart = await page("/cart?lang=de");
  assert.equal(cart.res.status, 200);
  assert.equal(cart.res.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(cart.title, "Built-in title");
  assert.deepEqual(cart.canonical, []);
  assert.equal((await page("/assets/missing.js")).html, "404 handler");
  const dotted = await page("/product/91/name.with.dots");
  assert.equal(dotted.res.status, 301, "a dotted wrong slug still moves to the product's own address");
  assert.equal(dotted.res.headers.get("location"), "/product/91/led-mirror");
});

test("store-wide noindex and maintenance mode", async () => {
  settings.seo.noindex = true;
  await cache.bump();
  let p = await page("/product/91/led-mirror");
  assert.equal(p.meta("robots"), "noindex, nofollow");
  assert.deepEqual(p.canonical, []);
  assert.equal(p.graph, null);

  settings = baseSettings();
  settings.advanced.maintenance = true;
  await cache.bump();
  p = await page("/product/91/led-mirror");
  assert.equal(p.res.status, 503);
  assert.equal(p.res.headers.get("retry-after"), "3600");
  assert.ok(p.html.includes('<div id="root">'), "admins still get the store");
});

test("an unknown address is a real 404 with noindex (the app still shows its own page)", async () => {
  const p = await page("/some-plugin-page");
  assert.equal(p.res.status, 404);
  assert.equal(p.meta("robots"), "noindex, nofollow");
  assert.deepEqual(p.canonical, []);
  assert.ok(p.title.endsWith(" | trendgr"), p.title);
  assert.ok(p.html.includes('<div id="root">'), "the app still shows its own page");
  // A trailing slash moves to the address without it
  const slash = await page("/shop/?lang=en");
  assert.equal(slash.res.status, 301);
  assert.equal(slash.res.headers.get("location"), "/shop?lang=en");
});

test("the served HTML carries the store's links, so crawlers find them without running the app", async () => {
  // Homepage: main navigation, every category, the newest products, legal pages, socials
  const home = await page("/?lang=en");
  assert.ok(home.html.includes('<div id="root"><div id="seo-fallback"'), "links stand in #root");
  for (const href of ["/", "/shop", "/offers", "/about", "/contact", "/faq", "/category/home", "/category/bath", "/product/91/led-mirror", "/privacy", "/terms", "/imprint", "/withdrawal"]) {
    assert.ok(home.html.includes(`href="${href}?lang=en"`) || home.html.includes(`href="${href}"`), href);
  }
  assert.ok(home.html.includes('href="https://www.facebook.com/profile.php?id=615"'), "social profile link");
  assert.ok(home.html.includes('href="https://www.instagram.com/shop/"'), "social link without its tracking parameters");
  assert.ok(home.html.includes('href="mailto:shop@example.com"'), "contact link");
  assert.ok(!home.html.includes("/product/93/"), "hidden products stay out");

  // Category page: its own products are linked, in the page's language
  const bath = await page("/category/bath?lang=de");
  assert.ok(bath.html.includes('href="/product/91/led-mirror?lang=de"'), "the category's product");
  assert.ok(bath.html.includes("<h1"), "its heading");
  assert.ok(!bath.html.includes("/product/92/"), "products of other categories stay out");

  // Product page: the breadcrumb trail as links, the product name as heading
  const product = await page("/product/91/led-mirror?lang=de");
  assert.ok(product.html.includes('href="/category/bath?lang=de"'), "breadcrumb category link");
  assert.ok(product.html.includes('href="/category/home?lang=de"'), "breadcrumb parent link");
  assert.ok(product.html.includes("LED-Spiegel"), "product heading");
  assert.ok(product.html.includes('href="/shop?lang=de"'), "main navigation");

  // Without an explicit language the links carry none (the app knows the language)
  const plain = await page("/shop", { "Accept-Language": "en" });
  assert.ok(plain.html.includes('href="/offers"'), "plain address");
  assert.ok(!plain.html.includes('href="/offers?lang='), "no language forced onto the link");

  // Pages search engines must drop or skip get no link block
  for (const address of ["/category/nothing-here", "/cart", "/some-plugin-page"]) {
    const p = await page(address);
    assert.ok(!p.html.includes('id="seo-fallback"'), address);
  }
});

// ---------------------------------------------------------------- sitemap

test("sitemap: every language address, x-default, last change and the product's photos", async () => {
  const res = await fetch(`${origin}/sitemap.xml`);
  assert.equal(res.status, 200);
  const xml = await res.text();
  assert.ok(xml.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'));
  assert.ok(xml.includes('xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"'));
  const entries = xml.split("<url>").slice(1);
  const forProduct = entries.filter((e) => e.includes("<loc>https://www.trend-gr.de/product/91/led-mirror"));
  assert.equal(forProduct.length, 6, "x-default + 5 languages");
  const first = forProduct[0];
  assert.ok(first.includes("<lastmod>2026-12-01</lastmod>"));
  assert.ok(first.includes('hreflang="x-default" href="https://www.trend-gr.de/product/91/led-mirror"'));
  assert.ok(first.includes('hreflang="ar" href="https://www.trend-gr.de/product/91/led-mirror?lang=ar"'));
  assert.deepEqual([...first.matchAll(/<image:loc>([^<]*)<\/image:loc>/g)].map((m) => m[1]),
    ["https://www.trend-gr.de/uploads/mirror.webp", "https://www.trend-gr.de/uploads/side.jpg"]);
  // The gallery video with this page as its watch page (English title on the plain address)
  assert.ok(first.includes("<video:thumbnail_loc>https://www.trend-gr.de/uploads/mirror.webp</video:thumbnail_loc>"));
  assert.ok(first.includes("<video:title>LED mirror</video:title>"));
  assert.ok(first.includes("<video:content_loc>https://www.trend-gr.de/uploads/clip.mp4</video:content_loc>"));
  assert.ok(first.includes("<video:publication_date>2026-12-01T10:00:00.000Z</video:publication_date>"));
  assert.ok(!xml.includes("/product/93/"), "hidden products stay out");
  assert.ok(!xml.includes("/category/old"), "hidden categories stay out");
  assert.ok(xml.includes("<loc>https://www.trend-gr.de/category/bath?lang=de</loc>"));
});
