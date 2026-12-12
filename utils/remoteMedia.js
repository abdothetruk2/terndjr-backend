// Downloads a photo (or video) from a web address, for the dashboard's "copy a photo from a
// web address" (POST /api/admin/uploads/from-url). The file is then stored like an upload
// (utils/mediaStorage.js), so the store never depends on the other website.
//
// Safe by design, since the server fetches an address someone typed:
//   - http(s) only, on the normal ports (80/443), no user:password@ in the address;
//   - every address the name resolves to must be on the public internet: never this server,
//     the local network or a cloud's metadata service. The check is made at connection time
//     (custom DNS lookup), so a name can't switch to a private address after being checked,
//     and again for every redirect (at most 5);
//   - limited time (25 s in all) and size (photos 10 MB, videos 50 MB; of a web page only the
//     first 4 MB are read);
//   - cookies a website sets while redirecting are sent back on the next hops of the same
//     download, like a browser does (some shops redirect through a cookie check first), and
//     are forgotten afterwards;
//   - the file's own bytes decide what it is (never the name or the Content-Type), and only
//     JPEG, PNG, WebP, GIF (+ AVIF/TIFF, converted) photos and MP4, WebM, MOV videos are kept.
//     SVG is refused (it can carry scripts).
//
// A web page instead of a photo (e.g. a product page) -> the product photos it names: its
// structured data (JSON-LD Product "image"), else its share picture (og:image, twitter:image…).
const http = require("http");
const https = require("https");
const dns = require("dns");
const net = require("net");
const zlib = require("zlib");
const httpError = require("./httpError");

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 25000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // as uploads (controllers/uploadController.js)
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_PAGE_BYTES = 4 * 1024 * 1024; // the part of a web page that is read
const MAX_PAGE_IMAGES = 12; // a product's gallery holds 12
const MAX_URL_LENGTH = 2048;
const ALLOWED_PORTS = new Set(["", "80", "443"]);

// A common browser's User-Agent: many shops and image CDNs refuse unknown clients
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const MESSAGES = {
  badUrl: "Enter the web address of a photo (http or https)",
  blocked: "This web address can't be used (local or private network)",
  unreachable: "The website could not be reached",
  timeout: "The website took too long to answer",
  redirects: "The web address redirects too many times",
  imageTooBig: "The photo is larger than 10 MB",
  videoTooBig: "The video is larger than 50 MB",
  notImage: "This address is not a JPEG, PNG, WebP, GIF or AVIF photo",
  notMedia: "This address is not a photo (JPEG, PNG, WebP, GIF, AVIF) or a video (MP4, WebM, MOV)",
  noPhotos: "No photo was found at this address",
  isPhoto: "This address is a photo, not a product page: add it under Images",
  notPage: "This address is not a web page",
  certificate: "The website's security certificate could not be checked",
};

// Node's codes for a certificate it can't accept (expired, self-signed, wrong name, an
// incomplete chain the website should send whole)
const CERTIFICATE_ERROR = /CERT|SELF_SIGNED|UNABLE_TO_(VERIFY|GET_ISSUER)|ALTNAME|HOSTNAME_MISMATCH/;

// Addresses no public website has: this computer, private networks, link-local (cloud
// metadata services), carrier NAT, documentation and benchmark ranges, multicast, reserved;
// IPv6 forms that can carry an IPv4 address (mapped, NAT64, 6to4, Teredo) are refused too.
const BLOCKED = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) BLOCKED.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64],
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
]) BLOCKED.addSubnet(address, prefix, "ipv6");

// IPv4-mapped IPv6 (::ffff:a.b.c.d): kept apart, because a BlockList also matches every plain
// IPv4 address against this range. No public website's name resolves to one.
const MAPPED = new net.BlockList();
MAPPED.addSubnet("::ffff:0:0", 96, "ipv6");

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !BLOCKED.check(address, "ipv4");
  if (family === 6) return !MAPPED.check(address, "ipv6") && !BLOCKED.check(address, "ipv6");
  return false;
}

// dns.lookup that refuses names with any non-public address (used for every connection)
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
      return callback(Object.assign(new Error(`${hostname} is not on the public internet`), { code: "EBLOCKED" }));
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

// The address checked for what can be seen without connecting
function checkUrl(raw, base) {
  let url;
  try {
    url = base ? new URL(raw, base) : new URL(String(raw).trim());
  } catch {
    throw httpError(400, MESSAGES.badUrl);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > MAX_URL_LENGTH) {
    throw httpError(400, MESSAGES.badUrl);
  }
  if (!ALLOWED_PORTS.has(url.port)) throw httpError(400, MESSAGES.blocked);
  // A literal IP address skips the DNS lookup: checked here
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !isPublicAddress(host)) throw httpError(400, MESSAGES.blocked);
  url.hash = "";
  return url;
}

// An error for the dashboard, with the website's name and the network's own code for the
// server log (err.detail)
function withDetail(err, url, cause) {
  if (!err.detail) err.detail = [cause, url?.hostname].filter(Boolean).join(" ");
  return err;
}

function networkError(err, url) {
  if (err?.status) return withDetail(err, url);
  const code = err?.code || err?.message || "";
  if (code === "EBLOCKED") return httpError(400, MESSAGES.blocked);
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") return withDetail(httpError(504, MESSAGES.timeout), url, code);
  if (CERTIFICATE_ERROR.test(code)) return withDetail(httpError(502, MESSAGES.certificate), url, code);
  return withDetail(httpError(502, MESSAGES.unreachable), url, code);
}

// The cookies of one download (see the top of this file). Only what a browser would send
// back: the website's own name or a parent of it, the path, Secure only over https.
function cookieJar() {
  const cookies = new Map(); // "domain path name" -> cookie
  return {
    store(url, headers) {
      const host = url.hostname.toLowerCase();
      for (const line of [].concat(headers["set-cookie"] || [])) {
        const [pair, ...attributes] = String(line).split(";");
        const eq = pair.indexOf("=");
        if (eq < 1) continue;
        const cookie = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: host, hostOnly: true, path: "/", secure: false };
        let expired = false;
        for (const attribute of attributes) {
          const at = attribute.indexOf("=");
          const key = (at < 0 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
          const value = at < 0 ? "" : attribute.slice(at + 1).trim();
          if (key === "domain" && value) {
            const domain = value.replace(/^\./, "").toLowerCase();
            // Its own name or a parent (never a bare ending such as "com")
            if (!domain.includes(".") || (host !== domain && !host.endsWith(`.${domain}`))) cookie.domain = null;
            else Object.assign(cookie, { domain, hostOnly: false });
          } else if (key === "path" && value.startsWith("/")) cookie.path = value;
          else if (key === "secure") cookie.secure = true;
          else if (key === "max-age" && Number(value) <= 0) expired = true;
          else if (key === "expires" && Date.parse(value) < Date.now()) expired = true;
        }
        if (!cookie.domain) continue;
        const id = `${cookie.domain} ${cookie.path} ${cookie.name}`;
        if (expired) cookies.delete(id);
        else cookies.set(id, cookie);
      }
    },
    header(url) {
      const host = url.hostname.toLowerCase();
      return [...cookies.values()]
        .filter((c) => (c.hostOnly ? host === c.domain : host === c.domain || host.endsWith(`.${c.domain}`)))
        .filter((c) => url.pathname.startsWith(c.path) && (!c.secure || url.protocol === "https:"))
        .map((c) => `${c.name}=${c.value}`)
        .join("; ");
    },
  };
}

// One GET, without following redirects -> the response (body not read yet)
function get(url, accept, deadline, cookie = "", extraHeaders = {}, { method = "GET", body = null } = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.request(url, {
      method,
      lookup: safeLookup,
      agent: false, // a fresh connection: never reuse one to an address checked for another name
      timeout: Math.max(1000, deadline - Date.now()),
      headers: {
        "User-Agent": USER_AGENT,
        Accept: accept,
        "Accept-Encoding": "gzip, deflate, br",
        "Accept-Language": "en,de;q=0.8",
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
        // Caller headers (a shop API token, utils/shopify.js): names and values checked
        ...Object.fromEntries(Object.entries(extraHeaders || {}).filter(([k, v]) => /^[A-Za-z-]+$/.test(k) && typeof v === "string" && !/[\r\n]/.test(v))),
      },
    }, resolve);
    req.on("timeout", () => req.destroy(httpError(504, MESSAGES.timeout)));
    req.on("error", (err) => reject(networkError(err, url)));
    if (body) req.write(body);
    req.end();
  });
}

// Addresses that only lead to another one: a Google result or Google Images link, and the
// outgoing links of Facebook and Instagram. want: "page" or "photo" (a Google Images link
// names both). -> the address it leads to, else the address as given.
function unwrapLink(raw, want = "page") {
  let url;
  try { url = new URL(String(raw).trim()); } catch { return raw; }
  const host = url.hostname.toLowerCase();
  const param = (...names) => names.map((name) => url.searchParams.get(name)).find(Boolean);
  let target = null;
  if (/(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host)) {
    if (url.pathname === "/url") target = param("url", "q");
    else if (url.pathname === "/imgres") target = want === "photo" ? param("imgurl", "imgrefurl") : param("imgrefurl", "imgurl");
  } else if (/^(l|lm|m|www)\.facebook\.com$/.test(host) && url.pathname === "/l.php") {
    target = param("u");
  } else if (host === "l.instagram.com") {
    target = param("u");
  }
  return target && /^https?:\/\/\S+$/i.test(target) ? target : raw;
}

// The response body, unpacked, stopped at `limit` bytes: an error (tooBig), or with
// `partial` the first `limit` bytes (web pages: their photos are named near the top)
function readBody(res, limit, deadline, tooBig, partial = false) {
  return new Promise((resolve, reject) => {
    const length = Number(res.headers["content-length"]);
    if (!partial && Number.isFinite(length) && length > limit && !res.headers["content-encoding"]) {
      res.destroy();
      return reject(httpError(413, tooBig));
    }
    const encoding = String(res.headers["content-encoding"] || "").trim().toLowerCase();
    let stream = res;
    if (encoding === "gzip" || encoding === "x-gzip") stream = res.pipe(zlib.createGunzip());
    else if (encoding === "deflate") stream = res.pipe(zlib.createInflate());
    else if (encoding === "br") stream = res.pipe(zlib.createBrotliDecompress());

    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) {
        res.destroy();
        if (stream !== res) stream.destroy();
        reject(err);
      } else resolve(value);
    };
    const timer = setTimeout(() => finish(httpError(504, MESSAGES.timeout)), Math.max(1000, deadline - Date.now()));
    stream.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        if (!partial) return finish(httpError(413, tooBig));
        chunks.push(chunk.subarray(0, chunk.length - (size - limit)));
        const head = Buffer.concat(chunks);
        res.destroy();
        if (stream !== res) stream.destroy();
        clearTimeout(timer);
        done = true;
        return resolve(head);
      }
      chunks.push(chunk);
    });
    stream.on("end", () => finish(null, Buffer.concat(chunks)));
    const failed = (err) => finish(err?.status ? err : httpError(502, MESSAGES.unreachable));
    stream.on("error", failed);
    if (stream !== res) res.on("error", failed);
    res.on("aborted", () => finish(httpError(502, MESSAGES.unreachable)));
  });
}

// What the bytes are: { ext, kind } for kept formats, { convert } for photos to convert, or null
function detect(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: "jpg", kind: "image" };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: "png", kind: "image" };
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString("latin1"))) return { ext: "gif", kind: "image" };
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return { ext: "webp", kind: "image" };
  if (buf.length >= 4 && (buf.subarray(0, 4).toString("latin1") === "II*\0" || buf.subarray(0, 4).toString("latin1") === "MM\0*")) return { convert: "tiff" };
  if (buf.length >= 12 && buf.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("latin1");
    if (["avif", "avis"].includes(brand)) return { convert: "avif" }; // AVIF looks like MP4 at first
    if (["heic", "heix", "mif1", "msf1"].includes(brand)) return { convert: "heif" };
    return { ext: brand === "qt  " ? "mov" : "mp4", kind: "video" };
  }
  if (buf.length >= 4 && buf.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return { ext: "webm", kind: "video" };
  return null;
}

// AVIF / TIFF -> PNG (lossless: the upload's optimizer then makes it a JPEG or WebP).
// null when this server can't read it.
async function convertPhoto(buffer) {
  let sharp;
  try { sharp = require("sharp"); } catch { return null; }
  try {
    const data = await sharp(buffer, { failOn: "none", limitInputPixels: 50e6 }).rotate().png().toBuffer();
    return data.length <= MAX_IMAGE_BYTES * 3 ? data : null;
  } catch {
    return null;
  }
}

const looksLikeHtml = (type, buf) => /^(text\/html|application\/xhtml\+xml)/i.test(type)
  || /^\s*(<!doctype html|<html|<head|<meta|<!--)/i.test(buf.subarray(0, 512).toString("utf8"));

// Named character references: the basic five, Latin-1 (&nbsp; … &yuml;, with the German and
// French letters) and the typographic ones shops use in product texts
const NAMED_ENTITIES = { amp: "&", AMP: "&", lt: "<", LT: "<", gt: ">", GT: ">", quot: '"', QUOT: '"', apos: "'" };
"nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml"
  .split(" ").forEach((name, i) => { NAMED_ENTITIES[name] = String.fromCharCode(160 + i); });
Object.assign(NAMED_ENTITIES, {
  OElig: "\u0152", oelig: "\u0153", Scaron: "\u0160", scaron: "\u0161", Yuml: "\u0178", circ: "\u02C6", tilde: "\u02DC",
  ensp: "\u2002", emsp: "\u2003", thinsp: "\u2009", zwnj: "\u200C", zwj: "\u200D", lrm: "\u200E", rlm: "\u200F",
  ndash: "\u2013", mdash: "\u2014", lsquo: "\u2018", rsquo: "\u2019", sbquo: "\u201A", ldquo: "\u201C", rdquo: "\u201D",
  bdquo: "\u201E", bull: "\u2022", hellip: "\u2026", permil: "\u2030", prime: "\u2032", Prime: "\u2033",
  lsaquo: "\u2039", rsaquo: "\u203A", euro: "\u20AC", trade: "\u2122", larr: "\u2190", rarr: "\u2192",
  check: "\u2713", hearts: "\u2665", star: "\u2606", starf: "\u2605",
});

// One pass, so "&amp;lt;" stays "&lt;"; unknown names and impossible code points stay as written
function decodeEntities(text) {
  return String(text ?? "").replace(/&(#[xX][0-9a-fA-F]{1,8}|#\d{1,9}|[A-Za-z][A-Za-z0-9]{1,31});/g, (m, ref) => {
    if (ref[0] !== "#") return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, ref) ? NAMED_ENTITIES[ref] : m;
    const code = /^#x/i.test(ref) ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : m;
  });
}

// <tag a="1" b='2' c=3> -> { a: "1", b: "2", c: "3" } (names in lower case)
function attributesOf(tag) {
  const out = {};
  for (const m of tag.matchAll(/([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

// The product photos a web page names (absolute http(s) addresses, at most 12)
function pageImages(html, pageUrl) {
  const fromData = [];
  const add = (list, value) => {
    if (typeof value === "string") list.push(value);
    else if (Array.isArray(value)) value.forEach((v) => add(list, v));
    else if (value && typeof value === "object") add(list, value.contentUrl || value.url || value["@id"]);
  };

  // Structured data: the product's own photo list (shops built on Shopify, WooCommerce…)
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const walk = (node, depth) => {
      if (!node || depth > 8) return;
      if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
      if (typeof node !== "object") return;
      const types = [].concat(node["@type"] || []).map(String);
      if (types.some((t) => /^(Product|ProductGroup|IndividualProduct|ProductModel)$/i.test(t)) && node.image) add(fromData, node.image);
      for (const key of ["@graph", "hasVariant", "mainEntity", "itemOffered"]) if (node[key]) walk(node[key], depth + 1);
    };
    walk(data, 0);
  }

  // Else the page's share picture and the like
  const fromTags = [];
  if (!fromData.length) {
    const head = html;
    const want = ["og:image:secure_url", "og:image:url", "og:image", "twitter:image", "twitter:image:src"];
    const found = {};
    for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
      const a = attributesOf(m[0]);
      const key = String(a.property || a.name || a.itemprop || "").toLowerCase();
      if (a.content && (want.includes(key) || key === "image")) (found[key] ||= []).push(a.content);
    }
    for (const key of [...want, "image"]) add(fromTags, found[key]);
    for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
      const a = attributesOf(m[0]);
      if (/\bimage_src\b/i.test(a.rel || "") && a.href) fromTags.push(a.href);
    }
  }

  const seen = new Set();
  const out = [];
  for (const raw of [...fromData, ...fromTags]) {
    let url;
    try { url = new URL(String(raw).trim(), pageUrl); } catch { continue; }
    if (!["http:", "https:"].includes(url.protocol) || /\.svgz?$/i.test(url.pathname)) continue;
    const key = `${url.host}${url.pathname}${url.search}`; // the same photo over http and https
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url.href);
    if (out.length >= MAX_PAGE_IMAGES) break;
  }
  return out;
}

// AliExpress and Alibaba photo addresses usually point to a small preview
// (".../kf/S1a2b.jpg_480x480q75.jpg_.avif"); without that ending it is the full-size photo
function fullSizeVariant(raw) {
  let url;
  try { url = new URL(String(raw).trim()); } catch { return null; }
  if (!/(^|\.)(alicdn\.com|aliexpress-media\.com)$/i.test(url.hostname)) return null;
  const m = url.pathname.match(/^(.*\/kf\/[^/]*?\.(?:jpe?g|png|webp|gif))_[^/]+$/i);
  if (!m) return null;
  url.pathname = m[1];
  url.search = "";
  return url.href;
}

// rawUrl: the address typed in the dashboard; allowVideo: videos are welcome (gallery)
// -> { buffer, ext, kind: "image" | "video", url }   a photo or video to store
// -> { page: true, url, images: ["https://…", …] }   a web page: the product photos it names
// Throws an httpError with a message for the dashboard.
async function fetchRemoteMedia(address, options = {}) {
  const rawUrl = typeof address === "string" ? unwrapLink(address, "photo") : address;
  const full = typeof rawUrl === "string" ? fullSizeVariant(rawUrl) : null;
  if (full) {
    try {
      return await fetchOnce(full, options);
    } catch { /* the preview, as given */ }
  }
  return fetchOnce(rawUrl, options);
}

// One safe download: redirects followed and checked, size and time limited.
// -> { url, type, body } (body: Buffer; of a web page only the first MAX_PAGE_BYTES)
async function download(rawUrl, { accept, allowVideo = false, headers = {}, method = "GET", payload = null }) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) throw httpError(400, MESSAGES.badUrl);
  const deadline = Date.now() + TIMEOUT_MS;
  const jar = cookieJar();
  let url = checkUrl(rawUrl);
  let res;
  let currentMethod = method;
  let currentBody = payload;
  for (let hop = 0; ; hop += 1) {
    // Caller headers (an API token) go to the first address only, never across a redirect
    res = await get(url, accept, deadline, jar.header(url), hop === 0 ? headers : {}, { method: currentMethod, body: currentBody });
    jar.store(url, res.headers);
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.resume();
      if (hop >= MAX_REDIRECTS) throw withDetail(httpError(502, MESSAGES.redirects), url);
      // A 307/308 keeps method and body; the others turn the request into a plain GET
      if (![307, 308].includes(res.statusCode)) { currentMethod = "GET"; currentBody = null; }
      url = checkUrl(res.headers.location, url);
      continue;
    }
    break;
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    res.resume();
    const err = withDetail(httpError(502, `The website answered with error ${res.statusCode}`), url);
    err.remoteStatus = res.statusCode; // the website's own answer (productFromUrlController)
    throw err;
  }

  const type = String(res.headers["content-type"] || "").toLowerCase();
  const isVideoType = /^video\//.test(type);
  const isPageType = /^(text\/html|application\/xhtml\+xml)/.test(type);
  // Read up to the largest size this kind of answer may have; a photo's own limit is checked
  // once the bytes say it is one (a server can send a photo as "application/octet-stream")
  const limit = isPageType ? MAX_PAGE_BYTES : allowVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  const tooBig = isVideoType && allowVideo ? MESSAGES.videoTooBig : MESSAGES.imageTooBig;
  const body = await readBody(res, limit, deadline, tooBig, isPageType).catch((err) => { throw withDetail(err, url); });
  return { url, type, body };
}

async function fetchOnce(rawUrl, { allowVideo = false } = {}) {
  const accept = `image/webp,image/avif,image/png,image/jpeg,image/gif,${allowVideo ? "video/mp4,video/webm,video/quicktime," : ""}image/*;q=0.8,text/html;q=0.5,*/*;q=0.2`;
  const { url, type, body } = await download(rawUrl, { accept, allowVideo });

  const what = detect(body);
  if ((what?.kind === "image" || what?.convert) && body.length > MAX_IMAGE_BYTES) throw httpError(413, MESSAGES.imageTooBig);
  if (what?.kind === "image") return { buffer: body, ext: what.ext, kind: "image", url: url.href };
  if (what?.kind === "video") {
    if (!allowVideo) throw httpError(415, MESSAGES.notImage);
    return { buffer: body, ext: what.ext, kind: "video", url: url.href };
  }
  if (what?.convert) {
    const png = await convertPhoto(body);
    if (!png) throw httpError(415, allowVideo ? MESSAGES.notMedia : MESSAGES.notImage);
    return { buffer: png, ext: "png", kind: "image", url: url.href };
  }
  if (looksLikeHtml(type, body)) {
    const images = pageImages(decodeText(body, type), url.href);
    if (!images.length) throw httpError(422, MESSAGES.noPhotos);
    return { page: true, url: url.href, images };
  }
  throw httpError(415, allowVideo ? MESSAGES.notMedia : MESSAGES.notImage);
}

// The text of a web page in its own encoding (Content-Type or <meta charset>; UTF-8 if unknown)
function decodeText(body, type = "") {
  const head = body.subarray(0, 4096).toString("latin1");
  const label = (type.match(/charset=["']?([\w-]+)/i) || head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1];
  try {
    return new TextDecoder(label || "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

// A web page, for reading the product it shows (utils/pageProduct.js)
// -> { url, html }. A photo or another file instead of a page: an error that says so.
async function fetchPage(address) {
  const rawUrl = typeof address === "string" ? unwrapLink(address, "page") : address;
  const { url, type, body } = await download(rawUrl, { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" });
  if (looksLikeHtml(type, body)) return { url: url.href, html: decodeText(body, type) };
  if (detect(body)) throw httpError(422, MESSAGES.isPhoto);
  throw httpError(415, MESSAGES.notPage);
}

// A JSON answer (a shop's product endpoint, utils/shopify.js), with the same safeguards
// -> { url, text }: the caller parses. `headers` (an API token) go to the first address only.
async function fetchJson(address, { headers = {}, method = "GET", body = null } = {}) {
  const rawUrl = typeof address === "string" ? unwrapLink(address, "page") : address;
  const { url, type, body: bytes } = await download(rawUrl, { accept: "application/json,text/plain;q=0.8,*/*;q=0.5", headers, method, payload: body });
  return { url: url.href, text: decodeText(bytes, type) };
}

module.exports = { fetchRemoteMedia, fetchPage, fetchJson, fullSizeVariant, unwrapLink, cookieJar, isPublicAddress, pageImages, attributesOf, decodeEntities, decodeText, detect, MESSAGES };
