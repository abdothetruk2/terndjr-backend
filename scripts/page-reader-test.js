// Offline tests for "Fill from a product page" (utils/remoteMedia.js, utils/pageProduct.js,
// controllers/productFromUrlController.js) and for the error messages the API may show.
// No network, no database:   npm run test:reader   (node --test scripts/page-reader-test.js)
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const httpError = require("../utils/httpError");
const { unwrapLink, cookieJar } = require("../utils/remoteMedia");
const { productFromPage, isCaptchaPage, pageAddress } = require("../utils/pageProduct");
const { productFromHtml, refusal } = require("../controllers/productFromUrlController");

test("httpError: messages are shown, except for a 500 (a fault of this server)", () => {
  assert.equal(httpError(400, "x").expose, true);
  assert.equal(httpError(502, "x").expose, true);
  assert.equal(httpError(504, "x").expose, true);
  assert.equal(httpError(500, "x").expose, undefined);
});

test("refusal: a missing page is named, any other answer is a refusal", () => {
  assert.equal(refusal(404).message, "This page does not exist on the website (error 404)");
  assert.equal(refusal(404).status, 422);
  assert.equal(refusal(400).message, "The website did not let the store read this page (error 400)");
  assert.equal(refusal(403).status, 502);
});

test("unwrapLink: Google, Google Images, Facebook and Instagram links lead to their target", () => {
  const shop = "https://www.aliexpress.com/item/1005010439419248.html";
  const photo = "https://ae-pic-a1.aliexpress-media.com/kf/S28f.jpg";
  assert.equal(unwrapLink(`https://www.google.com/url?sa=t&url=${encodeURIComponent(shop)}`), shop);
  assert.equal(unwrapLink(`https://www.google.de/url?q=${encodeURIComponent(shop)}&sa=U`), shop);
  const imgres = `https://www.google.com/imgres?imgurl=${encodeURIComponent(photo)}&imgrefurl=${encodeURIComponent(shop)}`;
  assert.equal(unwrapLink(imgres, "page"), shop);
  assert.equal(unwrapLink(imgres, "photo"), photo);
  assert.equal(unwrapLink(`https://l.facebook.com/l.php?u=${encodeURIComponent(shop)}&h=AT0`), shop);
  assert.equal(unwrapLink(`https://l.instagram.com/?u=${encodeURIComponent(shop)}`), shop);
  // Anything else, and targets that are not web addresses, stay as given
  assert.equal(unwrapLink(shop), shop);
  const js = `https://www.google.com/url?q=${encodeURIComponent("javascript:alert(1)")}`;
  assert.equal(unwrapLink(js), js);
  assert.equal(unwrapLink("https://www.google.com/search?q=lamp"), "https://www.google.com/search?q=lamp");
});

test("cookieJar: sends back what a browser would, during one download", () => {
  const jar = cookieJar();
  const login = new URL("https://login.aliexpress.us/sync_cookie_write.htm");
  jar.store(login, { "set-cookie": [
    "xman_us_t=abc; Domain=.aliexpress.us; Path=/",
    "own=1; Path=/", // host-only: login.aliexpress.us only
    "tld=1; Domain=us", // a bare ending: refused
    "other=1; Domain=example.com", // another website: refused
    "safe=1; Domain=aliexpress.us; Secure",
  ] });
  const item = new URL("https://www.aliexpress.us/item/1.html");
  assert.equal(jar.header(item), "xman_us_t=abc; safe=1");
  assert.equal(jar.header(new URL("http://www.aliexpress.us/item/1.html")), "xman_us_t=abc"); // Secure: https only
  assert.equal(jar.header(login), "xman_us_t=abc; own=1; safe=1");
  assert.equal(jar.header(new URL("https://www.example.com/")), "");
  jar.store(login, { "set-cookie": ["xman_us_t=; Domain=.aliexpress.us; Path=/; Max-Age=0"] });
  assert.equal(jar.header(item), "safe=1");
});

test("isCaptchaPage: bot checks of Amazon, Temu, Cloudflare, Alibaba are recognised", () => {
  assert.ok(isCaptchaPage('<html><head><title></title><script>window.awsWafCookieDomainList = []; window.gokuProps = {"key":"x"};</script>'));
  assert.ok(isCaptchaPage('<html><body><script>var a=["https://static.kwcdn.com/upload-static/assets/chl/js/fea8.js","challenge"]</script>'));
  assert.ok(isCaptchaPage("<html><head><title>Just a moment...</title></head><body>challenges.cloudflare.com</body></html>"));
  assert.ok(isCaptchaPage('<form action="/errors/validateCaptcha"><img src="https://images-na.ssl-images-amazon.com/captcha/x.jpg"></form>'));
  assert.ok(isCaptchaPage('<title dir="ltr">Amazon.de</title></head><body><!-- To discuss automated access to Amazon data please contact api-services-support@amazon.com. -->'));
  assert.ok(isCaptchaPage('<script src="https://g.alicdn.com/x5secdata/punish.js"></script>'));
  // A real product page stays readable even when it mentions a captcha somewhere
  const product = '<script type="application/ld+json">{"@type":"Product","name":"Lamp","offers":{"price":"9.99","priceCurrency":"EUR"}}</script><div class="g-recaptcha">verify</div>';
  assert.equal(isCaptchaPage(product), false);
  assert.equal(isCaptchaPage("<html><head><title>Lamp</title></head></html>"), false);
});

test("productFromPage: an empty og:image is no photo (a removed AliExpress item)", () => {
  const html = '<html><head><meta property="og:title" content="" /><meta property="og:image" content=""/></head><body></body></html>';
  const found = productFromPage(html, "https://www.aliexpress.com/item/1005005951164339.html");
  assert.deepEqual(found.images, []);
  assert.equal(found.name, null);
});

test("productFromPage: AliExpress name and photo list", () => {
  const html = `<meta property="og:title" content="Magnetic Clear Case For iPhone 17 - AliExpress 202192403" />
    <script>window._d_c_.DCData = {"imagePathList":["https://ae-pic-a1.aliexpress-media.com/kf/A.jpg","https://ae-pic-a1.aliexpress-media.com/kf/B.jpg"],"name":"ItemDetailResp"};</script>`;
  const found = productFromPage(html, "https://www.aliexpress.com/item/1005010439419248.html");
  assert.equal(found.name, "Magnetic Clear Case For iPhone 17");
  assert.deepEqual(found.images, ["https://ae-pic-a1.aliexpress-media.com/kf/A.jpg", "https://ae-pic-a1.aliexpress-media.com/kf/B.jpg"]);
  assert.equal(found.productData, true);
});

test("pageAddress: the page's own address for pasted code", () => {
  assert.equal(pageAddress('<link rel="canonical" href="https://shop.example/p/lamp">'), "https://shop.example/p/lamp");
  assert.equal(pageAddress('<meta property="og:url" content="//www.aliexpress.com/item/1.html?src=x" />'), "https://www.aliexpress.com/item/1.html?src=x");
  assert.equal(pageAddress('<meta property="og:url" content="?src=ibdm" />'), null); // relative: no address
  assert.equal(pageAddress("<p>nothing</p>"), null);
});

// POST /products/from-html through Express, with the API's own error rule (server.js)
async function postHtml(body) {
  const app = express();
  app.post("/from-html", express.json({ limit: "25mb" }), productFromHtml);
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    res.status(status).json({ message: status >= 500 && !err.expose ? "Server error" : err.message });
  });
  const server = http.createServer(app).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/from-html`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  } finally {
    server.close();
  }
}

test("from-html: pasted AliExpress code without its address is read", async () => {
  const html = `<!DOCTYPE html><html><head><meta property="og:url" content="//www.aliexpress.com/item/1005010439419248.html?src=ibdm" />
    <meta property="og:title" content="Magnetic Clear Case - AliExpress 202192403" /></head>
    <body><script>window._d_c_.DCData = {"imagePathList":["https://ae-pic-a1.aliexpress-media.com/kf/A.jpg"]};</script></body></html>`;
  const { status, data } = await postHtml({ html });
  assert.equal(status, 200);
  assert.equal(data.source, "https://www.aliexpress.com/item/1005010439419248.html?src=ibdm");
  assert.equal(data.site, "aliexpress.com");
  assert.equal(data.name, "Magnetic Clear Case");
  assert.equal(data.pasted, true);
  assert.deepEqual(data.images, ["https://ae-pic-a1.aliexpress-media.com/kf/A.jpg"]);
});

test("from-html: the typed address wins, relative photos are resolved against it", async () => {
  const html = '<html><head><title>Lamp | Shop</title><script type="application/ld+json">{"@type":"Product","name":"Moon lamp","image":"/img/moon.jpg"}</script></head></html>';
  const { status, data } = await postHtml({ html, url: "https://shop.example/products/moon-lamp" });
  assert.equal(status, 200);
  assert.equal(data.name, "Moon lamp");
  assert.deepEqual(data.images, ["https://shop.example/img/moon.jpg"]);
});

test("from-html: clear answers for empty, non-HTML, address-less and bot-check code", async () => {
  assert.deepEqual(await postHtml({ html: "  " }), { status: 400, data: { message: "Paste the code of the product page first" } });
  assert.equal((await postHtml({ html: "Moon lamp, 12,99 €" })).data.message.startsWith("This is not the code of a web page"), true);
  assert.deepEqual(await postHtml({ html: "<html><head><title>Lamp</title></head></html>" }), { status: 400, data: { message: "Enter the product page's web address too" } });
  const check = await postHtml({ html: "<html><head><title>Just a moment...</title></head></html>", url: "https://shop.example/p/1" });
  assert.equal(check.status, 422);
  assert.match(check.data.message, /^This is the code of a security check/);
  const nothing = await postHtml({ html: "<html><body><p>Hello</p></body></html>", url: "https://shop.example/p/1" });
  assert.deepEqual(nothing, { status: 422, data: { message: "No product details were found on this page" } });
});
