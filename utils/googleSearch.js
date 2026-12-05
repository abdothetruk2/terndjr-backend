// Google search by a product's name, for the product form: photos ("Find photos on Google"
// under Images) and pages ("Find the product on Google" in "Fill from a product page").
//
// Google's own Custom Search JSON API takes no new customers (since January 2026) and stops
// on January 1, 2027, so the results come from a search service that returns Google's
// results as JSON:
//   - Serper.dev  POST https://google.serper.dev/images | /search   (header X-API-KEY)
//   - SerpApi     GET  https://serpapi.com/search.json?engine=google_images | google
// Service and key: Admin > Sign-in & services (settings.integrations.googleSearchProvider
// and googleSearchKey), else .env: SERPER_API_KEY or SERPAPI_API_KEY.
// GOOGLE_SEARCH_COUNTRY (two letters, default "de"): the country Google searches for.
//
// Nothing is saved here. An answer is kept 30 minutes (same words, language and page), so
// the same search again uses no search credit.
const Setting = require("../modules/setting");
const baseHttpError = require("./httpError");

// These messages are meant for the admin, so they are sent even for 5xx statuses
const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });

const PROVIDERS = ["serper", "serpapi"];
const NAMES = { serper: "Serper.dev", serpapi: "SerpApi" };
const ENV_KEYS = { serper: "SERPER_API_KEY", serpapi: "SERPAPI_API_KEY" };
const LANGUAGES = ["en", "de", "ar", "fr", "es"];
const KEY_PATTERN = /^[\w-]{20,100}$/;
const MAX_PAGE = 5;
const MAX_RESULTS = 100;
const PER_PAGE = { images: 20, web: 10 }; // Serper (SerpApi has its own page sizes)
const TIMEOUT_MS = 20000;
const CACHE_MS = 30 * 60 * 1000;
const CACHE_SIZE = 200;

function country() {
  const code = String(process.env.GOOGLE_SEARCH_COUNTRY || "").trim().toLowerCase();
  return /^[a-z]{2}$/.test(code) ? code : "de";
}

// The service in use: { provider, key, from: "settings" | "env" }, or null without a key
async function searchConfig() {
  const doc = await Setting.findOne({ key: "site" }, { integrations: 1 }).lean();
  const saved = doc?.integrations || {};
  const chosen = PROVIDERS.includes(saved.googleSearchProvider) ? saved.googleSearchProvider : "serper";
  if (saved.googleSearchKey) return { provider: chosen, key: saved.googleSearchKey, from: "settings" };
  // .env: the chosen service's key first
  for (const provider of [chosen, ...PROVIDERS.filter((p) => p !== chosen)]) {
    const key = String(process.env[ENV_KEYS[provider]] || "").trim();
    if (key) return { provider, key, from: "env" };
  }
  return null;
}

const clip = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const webUrl = (value) => (typeof value === "string" && value.length <= 2048 && /^https?:\/\/[^\s"'<>]+$/i.test(value) ? value : "");
function pixels(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n > 0 && n < 100000 ? n : null;
}
function hostOf(address) {
  try {
    return new URL(address).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// One photo: { title, imageUrl, thumbnailUrl, width, height, site, pageUrl } (null if unusable)
function photo({ title, imageUrl, thumbnailUrl, width, height, site, pageUrl }) {
  const full = webUrl(imageUrl);
  if (!full) return null;
  const page = webUrl(pageUrl);
  return {
    title: clip(title, 200),
    imageUrl: full,
    thumbnailUrl: webUrl(thumbnailUrl) || full,
    width: pixels(width),
    height: pixels(height),
    site: clip(site, 80) || hostOf(page) || hostOf(full),
    pageUrl: page,
  };
}

// One web page: { title, url, snippet, site } (null if unusable)
function webPage({ title, link, snippet, site }) {
  const url = webUrl(link);
  if (!url) return null;
  return { title: clip(title, 200), url, snippet: clip(snippet, 300), site: hostOf(url) || clip(site, 80) };
}

// The service's answer as JSON, or an error the admin can act on. Never logs or returns the key.
async function request(provider, url, init = {}) {
  const name = NAMES[provider];
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") throw httpError(504, `${name} did not answer in time. Please try again.`);
    throw httpError(502, `${name} could not be reached (${err?.cause?.code || "network error"})`);
  }
  const body = await res.json().catch(() => null);
  const said = clip(body?.message || body?.error || "", 200);
  if (res.status === 401 || res.status === 403) throw httpError(400, `${name} did not accept the API key${said ? ` (${said})` : ""}`);
  if (res.status === 429 || /credits|run out of searches/i.test(said)) {
    throw httpError(429, `${name}: no searches left, or too many at once${said ? ` (${said})` : ""}`);
  }
  if (!res.ok || !body) throw httpError(502, `${name} answered with error ${res.status}${said ? `: ${said}` : ""}`);
  return body;
}

async function serper(key, { type, q, lang, page }) {
  const body = await request("serper", `https://google.serper.dev/${type === "images" ? "images" : "search"}`, {
    method: "POST",
    headers: { "X-API-KEY": key, "Content-Type": "application/json" },
    body: JSON.stringify({ q, gl: country(), hl: lang, num: PER_PAGE[type], page }),
  });
  if (type === "images") {
    const list = Array.isArray(body.images) ? body.images : [];
    return {
      results: list.map((item) => photo({
        title: item?.title,
        imageUrl: item?.imageUrl,
        thumbnailUrl: item?.thumbnailUrl,
        width: item?.imageWidth,
        height: item?.imageHeight,
        site: item?.source || item?.domain,
        pageUrl: item?.link,
      })),
      more: list.length >= PER_PAGE.images / 2,
    };
  }
  const list = Array.isArray(body.organic) ? body.organic : [];
  return {
    results: list.map((item) => webPage({ title: item?.title, link: item?.link, snippet: item?.snippet })),
    more: list.length >= PER_PAGE.web / 2,
  };
}

async function serpapi(key, { type, q, lang, page }) {
  const params = new URLSearchParams({
    engine: type === "images" ? "google_images" : "google",
    q,
    hl: lang,
    gl: country(),
    safe: "active",
    api_key: key,
  });
  if (type === "images") params.set("ijn", String(page - 1));
  else if (page > 1) params.set("start", String((page - 1) * 10));
  const body = await request("serpapi", `https://serpapi.com/search.json?${params}`);
  if (body.error) {
    // A search without results is answered this way too
    if (/hasn't returned any results|no results/i.test(body.error)) return { results: [], more: false };
    throw httpError(502, `SerpApi: ${clip(body.error, 200)}`);
  }
  if (type === "images") {
    const list = Array.isArray(body.images_results) ? body.images_results : [];
    return {
      results: list.map((item) => photo({
        title: item?.title,
        imageUrl: item?.original,
        thumbnailUrl: item?.thumbnail,
        width: item?.original_width,
        height: item?.original_height,
        site: item?.source,
        pageUrl: item?.link,
      })),
      more: list.length >= 50,
    };
  }
  const list = Array.isArray(body.organic_results) ? body.organic_results : [];
  return {
    results: list.map((item) => webPage({ title: item?.title, link: item?.link, snippet: item?.snippet, site: item?.source })),
    more: Boolean(body.serpapi_pagination?.next || body.pagination?.next),
  };
}

const cache = new Map(); // "provider|type|lang|page|words" -> { at, value }

// config: from searchConfig() (or a key to test). type "images" | "web".
//   -> { results, more }   fresh: ask the service even when the answer is kept
async function googleSearch(config, { type, q, lang, page = 1, fresh = false }) {
  const kind = type === "web" ? "web" : "images";
  const language = LANGUAGES.includes(lang) ? lang : "en";
  const pageNo = Math.min(MAX_PAGE, Math.max(1, Number.parseInt(page, 10) || 1));
  const cacheKey = [config.provider, kind, language, pageNo, q.toLowerCase()].join("|");
  const kept = cache.get(cacheKey);
  if (!fresh && kept && Date.now() - kept.at < CACHE_MS) return kept.value;

  const run = config.provider === "serpapi" ? serpapi : serper;
  const answer = await run(config.key, { type: kind, q, lang: language, page: pageNo });
  const seen = new Set();
  const results = answer.results.filter((item) => {
    const id = item && (item.imageUrl || item.url);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).slice(0, MAX_RESULTS);
  const value = { results, more: Boolean(answer.more) && results.length > 0 && pageNo < MAX_PAGE };

  cache.delete(cacheKey);
  cache.set(cacheKey, { at: Date.now(), value });
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
  return value;
}

module.exports = { searchConfig, googleSearch, PROVIDERS, NAMES, LANGUAGES, KEY_PATTERN, MAX_PAGE };
