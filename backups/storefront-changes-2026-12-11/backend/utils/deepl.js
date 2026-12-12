// DeepL translation (https://developers.deepl.com). The key comes from
// Admin > Sign-in & services (settings.integrations.deeplApiKey) or DEEPL_API_KEY in .env.
// Keys ending in ":fx" are DeepL API Free keys (api-free.deepl.com), others are Pro.
const Setting = require("../modules/setting");
const baseHttpError = require("./httpError");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });

// Store language -> DeepL code (target English needs a variant)
const SOURCE = { en: "EN", de: "DE", ar: "AR", fr: "FR", es: "ES" };
const TARGET = { en: "EN-US", de: "DE", ar: "AR", fr: "FR", es: "ES" };

const endpoint = (key) => (key.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com");

// The key in use: dashboard first, then .env
async function deeplKey() {
  const doc = await Setting.findOne({ key: "site" }, { integrations: 1 }).lean();
  return doc?.integrations?.deeplApiKey || process.env.DEEPL_API_KEY || "";
}

async function call(key, path, options = {}) {
  let res;
  try {
    res = await fetch(`${endpoint(key)}${path}`, {
      ...options,
      headers: { Authorization: `DeepL-Auth-Key ${key}`, "Content-Type": "application/json", ...(options.headers || {}) },
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw httpError(502, `DeepL could not be reached: ${err.message}`);
  }
  if (res.status === 403 || res.status === 401) throw httpError(400, "DeepL rejected the API key");
  if (res.status === 456) throw httpError(429, "The DeepL character limit for this month is used up");
  if (res.status === 429) throw httpError(429, "DeepL is busy (too many requests). Please try again in a moment.");
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw httpError(502, `DeepL error ${res.status}${body.message ? `: ${body.message}` : ""}`);
  }
  return res.json();
}

// fields { name: "…", description: "…" } -> { de: { name, description }, ar: { … } }
async function deeplTranslate(fields, from, to, key) {
  const keys = Object.keys(fields);
  const texts = keys.map((k) => fields[k]);
  const out = {};
  // One request per target language, all fields together
  await Promise.all(to.map(async (lang) => {
    const data = await call(key, "/v2/translate", {
      method: "POST",
      body: JSON.stringify({ text: texts, source_lang: SOURCE[from], target_lang: TARGET[lang], preserve_formatting: true }),
    });
    out[lang] = Object.fromEntries(keys.map((k, i) => [k, data.translations?.[i]?.text || ""]));
  }));
  return out;
}

// { used, limit, plan }
async function deeplUsage(key) {
  const data = await call(key, "/v2/usage");
  return { used: data.character_count ?? 0, limit: data.character_limit ?? 0, plan: key.endsWith(":fx") ? "free" : "pro" };
}

module.exports = { deeplTranslate, deeplUsage, deeplKey };
