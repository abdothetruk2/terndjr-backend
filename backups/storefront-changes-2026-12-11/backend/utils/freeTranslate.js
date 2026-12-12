// Free machine translation, used when ANTHROPIC_API_KEY is not set or Claude is unavailable.
// The first one that is set up is used:
//
//   DeepL API Free: DEEPL_API_KEY in .env (free account at deepl.com/pro-api,
//     500,000 characters a month, best quality of the free options).
//   LibreTranslate: LIBRETRANSLATE_URL (e.g. a self-hosted, free instance), with
//     LIBRETRANSLATE_API_KEY if that server needs one.
//   MyMemory (no setup at all) (https://mymemory.translated.net): free, 5,000 characters a day per IP,
//     50,000 a day when MYMEMORY_EMAIL is set in .env. Max ~500 bytes per request,
//     so longer texts are sent in pieces (split at line breaks, then sentences).
//
// If DeepL / LibreTranslate fail, MyMemory is tried next.
const MAX_CHUNK_BYTES = 480;
const bytes = (text) => Buffer.byteLength(text, "utf8");

const providerError = (status, message) => Object.assign(new Error(message), { status, expose: true });

// Splits text into pieces of at most MAX_CHUNK_BYTES, keeping line breaks between them.
// Returns [{ text, sep }] where sep is what followed the piece in the source.
function chunk(text) {
  const pieces = [];
  const lines = text.split("\n");
  let current = "";
  const flush = (sep) => {
    pieces.push({ text: current, sep });
    current = "";
  };
  lines.forEach((line, i) => {
    const last = i === lines.length - 1;
    const candidate = current ? `${current}\n${line}` : line;
    if (bytes(candidate) <= MAX_CHUNK_BYTES) {
      current = candidate;
    } else {
      if (current) flush("\n");
      // A single long line: split at sentence ends, then at spaces
      let rest = line;
      while (bytes(rest) > MAX_CHUNK_BYTES) {
        let cut = -1;
        const sentence = /[.!?;:](\s)/g;
        let m;
        while ((m = sentence.exec(rest)) && bytes(rest.slice(0, m.index + 1)) <= MAX_CHUNK_BYTES) cut = m.index + 1;
        if (cut <= 0) {
          let space = rest.lastIndexOf(" ");
          while (space > 0 && bytes(rest.slice(0, space)) > MAX_CHUNK_BYTES) space = rest.lastIndexOf(" ", space - 1);
          cut = space > 0 ? space : Math.floor(MAX_CHUNK_BYTES / 4);
        }
        current = rest.slice(0, cut).trim();
        flush(" ");
        rest = rest.slice(cut).trim();
      }
      current = rest;
    }
    if (last) flush("");
  });
  return pieces.filter((p) => p.text.trim() || p.sep);
}

async function myMemory(text, from, to) {
  // onlyprivate + mt: neural machine translation only. Without them MyMemory may answer
  // with a loosely matching community translation ("gold" -> "rose gold").
  const params = new URLSearchParams({ q: text, langpair: `${from}|${to}`, onlyprivate: "1", mt: "1" });
  if (process.env.MYMEMORY_EMAIL) params.set("de", process.env.MYMEMORY_EMAIL);
  let res;
  try {
    res = await fetch(`https://api.mymemory.translated.net/get?${params}`, { signal: AbortSignal.timeout(20000) });
  } catch {
    throw providerError(502, "The free translation service could not be reached. Try again.");
  }
  const data = await res.json().catch(() => null);
  if (res.status === 429 || data?.quotaFinished || data?.responseStatus === 429) {
    throw providerError(503, "The free translation limit for today is used up. Try again tomorrow, or set MYMEMORY_EMAIL (50,000 characters a day) or ANTHROPIC_API_KEY in the backend .env.");
  }
  const out = data?.responseData?.translatedText;
  if (!res.ok || typeof out !== "string" || Number(data?.responseStatus) >= 400) {
    throw providerError(502, "The free translation service returned an error. Try again.");
  }
  // MyMemory reports some problems as the "translation" itself
  if (/^(MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID LANGUAGE PAIR)/i.test(out)) {
    throw providerError(503, "The free translation service refused the text. Try again later.");
  }
  return out;
}

async function libreTranslate(text, from, to) {
  const base = process.env.LIBRETRANSLATE_URL.replace(/\/+$/, "");
  const res = await fetch(`${base}/translate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ q: text, source: from, target: to, format: "text", api_key: process.env.LIBRETRANSLATE_API_KEY || undefined }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || typeof data?.translatedText !== "string") throw providerError(502, "LibreTranslate returned an error");
  return data.translatedText;
}

// DeepL takes several texts per request and keeps line breaks
async function deepL(texts, from, to) {
  const key = process.env.DEEPL_API_KEY.trim();
  const host = key.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";
  const res = await fetch(`${host}/v2/translate`, {
    method: "POST",
    headers: { Authorization: `DeepL-Auth-Key ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      text: texts,
      source_lang: from.toUpperCase(),
      target_lang: to === "en" ? "EN-US" : to.toUpperCase(),
      preserve_formatting: true,
    }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => null);
  if (res.status === 456) throw providerError(503, "The DeepL free monthly limit is used up");
  if (!res.ok || !Array.isArray(data?.translations)) throw providerError(502, `DeepL returned an error (${res.status})`);
  return data.translations.map((item) => item.text);
}

function freeProviderName() {
  if (process.env.DEEPL_API_KEY) return "deepl";
  if (process.env.LIBRETRANSLATE_URL) return "libretranslate";
  return "mymemory";
}

async function translateText(text, from, to) {
  if (process.env.LIBRETRANSLATE_URL) {
    try {
      return await libreTranslate(text, from, to);
    } catch (err) {
      console.error("LibreTranslate failed, using MyMemory:", err.message);
    }
  }
  let out = "";
  for (const piece of chunk(text)) {
    out += (piece.text.trim() ? await myMemory(piece.text, from, to) : piece.text) + piece.sep;
  }
  return out.trim();
}

// fields: { name: "…", description: "…" } -> { de: { name, description }, ar: { … } }
// Languages run in parallel, the fields of one language one after another.
async function freeTranslate(fields, from, to) {
  const keys = Object.keys(fields);
  const entries = await Promise.all(to.map(async (lang) => {
    if (process.env.DEEPL_API_KEY) {
      try {
        const texts = await deepL(keys.map((key) => fields[key]), from, lang);
        return [lang, Object.fromEntries(keys.map((key, i) => [key, texts[i]]))];
      } catch (err) {
        console.error("DeepL failed, using the next free service:", err.message);
      }
    }
    const out = {};
    for (const key of keys) out[key] = await translateText(fields[key], from, lang);
    return [lang, out];
  }));
  return Object.fromEntries(entries);
}

module.exports = { freeTranslate, freeProviderName, chunk };
