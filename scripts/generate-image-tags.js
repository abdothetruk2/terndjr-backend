// One-time job: shows each product's main photo to a vision model and saves 5–10 short
// keywords per language in `imageTags` (what is visible: objects, materials, colours,
// features such as "magnet", "wood", "led"). The store search matches these keywords, so
// "magnetic" finds a product whose photo shows a magnet even when its name doesn't say so.
//
//   npm run media:tags -- --limit=5        tag the first 5 products that have no tags yet
//   npm run media:tags                     tag every product that has no tags yet
//   npm run media:tags -- --ids=14,19      only these products (by numeric id)
//   npm run media:tags -- --force          tag again products that already have tags
//   npm run media:tags -- --dry-run        show the keywords, write nothing
//
// Settings (backend/.env):
//   VISION_PROVIDER      ollama (default) | gemini | openai | anthropic | file
//   VISION_MODEL         default per provider: gemma3:4b, gemini-2.5-flash, claude-haiku-5-5;
//                        required for openai
//   IMAGE_TAGS_FILE      for file: keywords written beforehand (by hand, or by a model run
//                        elsewhere) instead of asking a model, default scripts/data/image-tags.json:
//                        { "uploads/x.jpg": { "en": ["…"], "de": ["…"] }, … }. Keyed by the
//                        photo, so a product whose main photo has changed is not tagged from it.
//   OLLAMA_URL           default http://localhost:11434
//   GEMINI_API_KEY       for gemini
//   OPENAI_API_KEY       for openai; OPENAI_BASE_URL (default https://api.openai.com/v1) also
//                        points it at any OpenAI-compatible server (LM Studio, vLLM, OpenRouter …)
//   ANTHROPIC_API_KEY    for anthropic
//   IMAGE_TAG_LANGUAGES  default "en,de" (any of en, de, ar, fr, es)
//   VISION_DELAY_MS      pause between two calls, default 1500
//   VISION_TIMEOUT_MS    time allowed for one answer, default 180000 (a small model on CPU is slow)
//
// Resuming: each product is saved as soon as its keywords arrive, and products that already
// have keywords in every language asked for are skipped, so running the same command again
// continues where a stopped run ended. Every result is also appended to
// backups/image-tags/progress.log (one JSON line per product).
// Backup: before its first write, each run exports the whole products collection to
// backups/image-tags/products-before-<time>.json.
// Only `imageTags` is written (with $set, without touching updated_at).
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const mongoose = require("mongoose");
const Product = require("../modules/product");
const { UPLOAD_DIR } = require("../utils/mediaStorage");

const LANGUAGE_NAMES = { en: "English", de: "German", ar: "Arabic", fr: "French", es: "Spanish" };
const DEFAULT_MODELS = { ollama: "gemma3:4b", gemini: "gemini-2.5-flash", anthropic: "claude-haiku-5-5" };
const MIN_TAGS = 3; // fewer counts as a failed answer (5–10 are asked for)
const MAX_TAGS = 10;
const LOG_DIR = path.join(__dirname, "..", "backups", "image-tags");
const PROGRESS_LOG = path.join(LOG_DIR, "progress.log");

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];

const DRY = flag("dry-run");
const FORCE = flag("force");
const LIMIT = option("limit") ? Number(option("limit")) : Infinity;
const IDS = option("ids") ? option("ids").split(",").map(Number) : null;

const PROVIDER = (process.env.VISION_PROVIDER || "ollama").toLowerCase();
const FROM_FILE = PROVIDER === "file";
const TAGS_FILE = path.resolve(__dirname, "..", process.env.IMAGE_TAGS_FILE || "scripts/data/image-tags.json");
const MODEL = FROM_FILE ? path.relative(path.join(__dirname, ".."), TAGS_FILE) : process.env.VISION_MODEL || DEFAULT_MODELS[PROVIDER];
const LANGUAGES = (process.env.IMAGE_TAG_LANGUAGES || "en,de").split(",").map((s) => s.trim()).filter(Boolean);
const DELAY_MS = Number(process.env.VISION_DELAY_MS ?? 1500);
const TIMEOUT_MS = Number(process.env.VISION_TIMEOUT_MS ?? 180000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function prompt() {
  const langs = LANGUAGES.map((l) => `"${l}" (${LANGUAGE_NAMES[l]})`).join(", ");
  return [
    "This is a product photo from an online shop. List what is visible in it, as search keywords.",
    `Give 5 to ${MAX_TAGS} short keywords (one or two words each) for each language: ${langs}.`,
    "Describe the product type, objects, materials, colours and visible features,",
    'for example "magnet", "magnetic", "wood", "led", "usb", "transparent", "remote control".',
    "Leave out shop logos, watermarks, prices and advertising slogans.",
    "Write every keyword in lowercase, in that language.",
    `Answer with JSON only, like {${LANGUAGES.map((l) => `"${l}": ["…", "…"]`).join(", ")}}.`,
  ].join("\n");
}

// JSON schema of the answer (Ollama "format", Gemini "responseSchema")
function answerSchema(upper) {
  const t = (name) => (upper ? name.toUpperCase() : name);
  const list = { type: t("array"), items: { type: t("string") } };
  return { type: t("object"), properties: Object.fromEntries(LANGUAGES.map((l) => [l, list])), required: LANGUAGES };
}

async function post(url, headers, body) {
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    // Nothing listening (e.g. Ollama not started): stop instead of failing every product
    if (["ECONNREFUSED", "ENOTFOUND"].includes(error.cause?.code)) {
      throw Object.assign(new Error(`Cannot reach ${new URL(url).origin} (${error.cause.code})`), { fatal: true });
    }
    error.retry = true; // timeout or dropped connection
    throw error;
  }
  const text = await res.text();
  if (!res.ok) {
    const error = new Error(`${PROVIDER} answered HTTP ${res.status}: ${text.replace(/\s+/g, " ").slice(0, 300)}`);
    error.retry = res.status === 429 || res.status >= 500;
    // Bad key, no credit or no access: every other product would fail the same way
    error.fatal = [401, 402, 403].includes(res.status);
    throw error;
  }
  return JSON.parse(text);
}

// Sends the photo (JPEG, base64) and returns the model's text answer
const PROVIDERS = {
  async ollama(image) {
    const base = (process.env.OLLAMA_URL || "http://localhost:11434").replace(/\/+$/, "");
    const json = await post(`${base}/api/chat`, {}, {
      model: MODEL,
      stream: false,
      format: answerSchema(false),
      options: { temperature: 0.2 },
      messages: [{ role: "user", content: prompt(), images: [image] }],
    });
    return json.message?.content;
  },

  async gemini(image) {
    const key = required("GEMINI_API_KEY");
    const json = await post(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`,
      { "x-goog-api-key": key },
      {
        contents: [{ role: "user", parts: [{ inline_data: { mime_type: "image/jpeg", data: image } }, { text: prompt() }] }],
        generationConfig: { temperature: 0.2, responseMimeType: "application/json", responseSchema: answerSchema(true) },
      }
    );
    return json.candidates?.[0]?.content?.parts?.filter((p) => p.text && !p.thought).map((p) => p.text).join("");
  },

  async openai(image) {
    const key = required("OPENAI_API_KEY");
    const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
    const json = await post(`${base}/chat/completions`, { authorization: `Bearer ${key}` }, {
      model: MODEL,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: prompt() },
          { type: "image_url", image_url: { url: `data:image/jpeg;base64,${image}` } },
        ],
      }],
    });
    return json.choices?.[0]?.message?.content;
  },

  async anthropic(image) {
    const key = required("ANTHROPIC_API_KEY");
    const json = await post("https://api.anthropic.com/v1/messages", { "x-api-key": key, "anthropic-version": "2023-06-01" }, {
      model: MODEL,
      max_tokens: 600,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } },
          { type: "text", text: prompt() },
        ],
      }],
    });
    return json.content?.filter((block) => block.type === "text").map((block) => block.text).join("");
  },
};

function required(name) {
  if (!process.env[name]) throw Object.assign(new Error(`${name} is not set in backend/.env`), { fatal: true });
  return process.env[name];
}

// Lowercase, trimmed, without surrounding punctuation or repeats; at most MAX_TAGS
function cleanTags(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (typeof raw !== "string") continue;
    const tag = raw.toLowerCase().replace(/\s+/g, " ").replace(/^[\s"'`#*.,;:!?()[\]-]+|[\s"'`#*.,;:!?()[\]-]+$/g, "");
    if (tag && tag.length <= 40 && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, MAX_TAGS);
}

// { en: [...], de: [...] } from the model's answer (also when it is wrapped in ```json fences)
function parseAnswer(text) {
  const match = String(text || "").match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`No JSON in the answer: ${String(text).slice(0, 200)}`);
  const data = JSON.parse(match[0]);
  const tags = {};
  for (const lang of LANGUAGES) {
    tags[lang] = cleanTags(data[lang]);
    if (tags[lang].length < MIN_TAGS) throw new Error(`Only ${tags[lang].length} "${lang}" keywords in the answer: ${match[0].slice(0, 200)}`);
  }
  return tags;
}

// "uploads/x.jpg" -> "x.jpg"; null for an empty image, a URL or a path outside uploads/
function uploadName(image) {
  const name = String(image || "").replace(/^\/?uploads\//, "");
  return !image || name === image || name.includes("/") || name.includes("..") ? null : name;
}

// Keywords from IMAGE_TAGS_FILE, by upload file name
function readTagsFile() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(TAGS_FILE, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read IMAGE_TAGS_FILE ${TAGS_FILE}: ${error.message}`);
  }
  return new Map(Object.entries(data).map(([image, tags]) => [uploadName(image) || image, tags]));
}

// The main photo as base64 JPEG (at most 768 px)
async function readMainImage(name) {
  const file = path.join(UPLOAD_DIR, name);
  if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
  const sharp = require("sharp");
  const buffer = await sharp(file, { failOn: "none" })
    .rotate()
    .resize({ width: 768, height: 768, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 85 })
    .toBuffer();
  return buffer.toString("base64");
}

async function describe(image) {
  // Up to 3 tries on rate limits, server errors, timeouts and unusable answers
  for (let attempt = 1; ; attempt++) {
    try {
      return parseAnswer(await PROVIDERS[PROVIDER](image));
    } catch (error) {
      const retry = error.retry || error.name === "SyntaxError" || /keywords|No JSON/.test(error.message);
      if (error.fatal || attempt >= 3 || !retry) throw error;
      console.log(`   retrying (${error.message.slice(0, 120)})`);
      await sleep(DELAY_MS * attempt * 2);
    }
  }
}

function logProgress(entry) {
  if (DRY) return;
  fs.appendFileSync(PROGRESS_LOG, JSON.stringify({ time: new Date().toISOString(), provider: PROVIDER, model: MODEL, ...entry }) + "\n");
}

async function backupProducts() {
  const { EJSON } = mongoose.mongo.BSON;
  const all = await Product.collection.find({}).toArray();
  const file = path.join(LOG_DIR, `products-before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, EJSON.stringify(all, null, 1, { relaxed: false }));
  console.log(`Backup: ${all.length} products -> ${path.relative(process.cwd(), file)}\n`);
}

async function main() {
  if (!FROM_FILE && !PROVIDERS[PROVIDER]) throw new Error(`VISION_PROVIDER must be one of: ${[...Object.keys(PROVIDERS), "file"].join(", ")}`);
  if (!MODEL) throw new Error(`Set VISION_MODEL for ${PROVIDER}`);
  const fileTags = FROM_FILE ? readTagsFile() : null;
  const unknown = LANGUAGES.filter((l) => !LANGUAGE_NAMES[l]);
  if (!LANGUAGES.length || unknown.length) throw new Error(`IMAGE_TAG_LANGUAGES: use some of ${Object.keys(LANGUAGE_NAMES).join(", ")}`);
  if (IDS && IDS.some((id) => !Number.isInteger(id))) throw new Error("--ids must be numbers, e.g. --ids=14,19");
  if (!(LIMIT > 0)) throw new Error("--limit must be a positive number");

  fs.mkdirSync(LOG_DIR, { recursive: true });
  await mongoose.connect(process.env.MONGO_URI || "mongodb://127.0.0.1:27017/trendjr");
  const products = await Product.find(IDS ? { id: { $in: IDS } } : {}).sort({ id: 1 }).lean();
  console.log(`${PROVIDER} / ${MODEL} · languages ${LANGUAGES.join(", ")} · ${products.length} products${DRY ? " · dry run" : ""}\n`);

  const count = { tagged: 0, failed: 0, skipped: 0 };
  const noImage = [];
  const notInFile = [];
  let backedUp = DRY;
  let sent = 0;

  for (const product of products) {
    if (sent >= LIMIT) break;
    const label = `#${product.id} ${product.name?.en || product.name?.de || product.slug}`;
    const has = product.imageTags || {};
    if (!FORCE && LANGUAGES.every((l) => has[l]?.length)) {
      count.skipped++;
      continue;
    }
    const name = uploadName(product.image);
    if (!name) {
      noImage.push(`#${product.id}`);
      continue;
    }
    if (FROM_FILE && !fileTags.has(name)) {
      notInFile.push(`#${product.id}`);
      continue;
    }

    let image = null;
    if (!FROM_FILE) {
      try {
        image = await readMainImage(name);
      } catch (error) {
        console.log(`${label}: ${error.message}`);
        logProgress({ id: product.id, status: "failed", error: error.message });
        count.failed++;
        continue;
      }
      if (sent > 0 && DELAY_MS > 0) await sleep(DELAY_MS);
    }
    sent++;
    try {
      const tags = FROM_FILE ? parseAnswer(JSON.stringify(fileTags.get(name))) : await describe(image);
      console.log(label);
      for (const lang of LANGUAGES) console.log(`   ${lang}: ${tags[lang].join(", ")}`);
      if (!DRY) {
        if (!backedUp) {
          await backupProducts();
          backedUp = true;
        }
        const $set = Object.fromEntries(LANGUAGES.map((l) => [`imageTags.${l}`, tags[l]]));
        await Product.updateOne({ id: product.id }, { $set }, { timestamps: false });
      }
      logProgress({ id: product.id, status: DRY ? "dry-run" : "tagged", image: product.image, tags });
      count.tagged++;
    } catch (error) {
      if (error.fatal) throw error;
      console.log(`${label}: FAILED ${error.message}`);
      logProgress({ id: product.id, status: "failed", image: product.image, error: error.message });
      count.failed++;
    }
  }

  const left = products.filter((p) => p.image && !LANGUAGES.every((l) => p.imageTags?.[l]?.length)).length - count.tagged;
  if (noImage.length) console.log(`\nNo uploaded main image (skipped): ${noImage.join(", ")}`);
  if (notInFile.length) console.log(`\nMain photo not in ${MODEL} (skipped): ${notInFile.join(", ")}`);
  console.log(
    `\n${DRY ? "Would tag" : "Tagged"} ${count.tagged}, failed ${count.failed}, already tagged ${count.skipped}.` +
      (DRY ? " Dry run: nothing written." : ` Still untagged (with a photo): ${Math.max(0, left)}.`)
  );
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
