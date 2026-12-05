// Google search by a product's name in the product form (utils/googleSearch.js):
//   GET  /api/admin/google-search/status -> { enabled, provider, name, from }
//   POST /api/admin/google-search  { q, type: "images" | "web", lang, page }
//        -> { provider, type, page, results, more }
//        images: [{ title, imageUrl, thumbnailUrl, width, height, site, pageUrl }]
//        web:    [{ title, url, snippet, site }]
//   POST /api/admin/google-search/test  { provider, key } -> { ok, provider, name, count, sample }
//        `key` (not saved yet) tests that key with `provider`; without it (or masked) the
//        service in use is tested. A test is one real search.
//   POST /api/admin/google-search/key  { provider, key } -> { enabled, provider, name, from }
//        the key typed in the product form: tested like above, then saved in the settings
//        (integrations.googleSearchProvider / googleSearchKey, as Admin > Sign-in & services).
// Nothing is saved: the photos the admin picks are copied through POST /api/admin/uploads/from-url,
// and a page they pick is read by POST /api/admin/products/from-url.
const baseHttpError = require("../utils/httpError");
const { searchConfig, googleSearch, PROVIDERS, NAMES, LANGUAGES, KEY_PATTERN, MAX_PAGE } = require("../utils/googleSearch");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });

const MASKED = /^•+$/;

function searchWords(raw) {
  const q = typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (q.length < 2) throw httpError(400, "Enter the product name or other search words");
  if (q.length > 200) throw httpError(400, "Use at most 200 characters to search");
  return q;
}

async function status(req, res) {
  const config = await searchConfig();
  res.json({
    enabled: Boolean(config),
    provider: config?.provider || null,
    name: config ? NAMES[config.provider] : null,
    from: config?.from || null,
  });
}

async function search(req, res) {
  const body = req.body || {};
  const q = searchWords(body.q);
  const config = await searchConfig();
  if (!config) throw httpError(409, "No Google search service is set up yet (Admin > Sign-in & services)");
  const type = body.type === "web" ? "web" : "images";
  const lang = LANGUAGES.includes(body.lang) ? body.lang : "en";
  const page = Number.isInteger(body.page) ? Math.min(MAX_PAGE, Math.max(1, body.page)) : 1;
  const { results, more } = await googleSearch(config, { type, q, lang, page });
  res.json({ provider: config.provider, type, page, results, more });
}

async function test(req, res) {
  const typed = typeof req.body?.key === "string" ? req.body.key.trim() : "";
  let config;
  if (typed && !MASKED.test(typed)) {
    if (!KEY_PATTERN.test(typed)) throw httpError(400, "This doesn't look like an API key of the search service");
    config = { provider: PROVIDERS.includes(req.body?.provider) ? req.body.provider : "serper", key: typed };
  } else {
    config = await searchConfig();
  }
  if (!config) throw httpError(400, "Enter the API key of the search service first");
  const { results } = await googleSearch(config, { type: "images", q: "coffee mug", lang: "en", fresh: true });
  res.json({ ok: true, provider: config.provider, name: NAMES[config.provider], count: results.length, sample: results.slice(0, 4) });
}

async function saveKey(req, res) {
  const typed = typeof req.body?.key === "string" ? req.body.key.trim() : "";
  if (!typed || MASKED.test(typed)) throw httpError(400, "Enter the API key of the search service first");
  if (!KEY_PATTERN.test(typed)) throw httpError(400, "This doesn't look like an API key of the search service");
  const provider = PROVIDERS.includes(req.body?.provider) ? req.body.provider : "serper";
  // Saved only when the service accepts it (one real search)
  await googleSearch({ provider, key: typed }, { type: "images", q: "coffee mug", lang: "en", fresh: true });
  // Loaded here, like utils/storeVisibility.js does, so no require cycle can form
  const { readSettings, saveSettings } = require("./settingsController");
  const current = await readSettings();
  await saveSettings({ integrations: { ...current.integrations, googleSearchProvider: provider, googleSearchKey: typed } });
  res.json({ enabled: true, provider, name: NAMES[provider], from: "settings" });
}

module.exports = { status, search, test, saveKey };
