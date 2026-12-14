// SEO titles and descriptions written from a product's own data (name, brand, description,
// price), per language: the "Fill missing SEO texts" bulk action (controllers/bulkController.js)
// and its planning helper. Pure functions on a plain product object (name / description / seo
// per language, brand, price as stored).
//
// The storefront adds "| <shop name>" to the title and clips descriptions (seoPageController.js),
// so generated titles stay short (60 chars) and descriptions short (155). Existing texts are
// never replaced here: generation only fills empty languages, and only where the product has
// a name in that language (else the bulk action translates the English SEO text instead).
const { BASE_CURRENCY } = require("../config/currency");

const TITLE_MAX = 60;
const DESCRIPTION_MAX = 220; // ideal 155–250 chars, strictly <= 300
const SEO_DESCRIPTION_HARD_MAX = 300;
const LANGS = ["en", "de", "ar", "fr", "es"];

const oneLine = (value) => String(value ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const has = (value) => typeof value === "string" && value.trim() !== "";

// Cut at a word boundary, without a trailing separator or comma
function clip(text, max) {
  const s = String(text || "");
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const at = cut.lastIndexOf(" ");
  return (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,–—:·-]+$/, "");
}

// The price as shoppers see it (Latin digits in every language, as the store writes prices)
function priceText(product) {
  const amount = Number(product?.price);
  if (!Number.isFinite(amount) || amount <= 0) return "";
  try {
    return new Intl.NumberFormat("de-DE", { style: "currency", currency: BASE_CURRENCY }).format(amount);
  } catch {
    return `${amount} ${BASE_CURRENCY}`;
  }
}

// "{name} – {brand}" (the brand only when the name does not already say it)
function seoTitleFor(product, lang) {
  const name = oneLine(product?.name?.[lang]);
  if (!name) return null;
  const brand = oneLine(product?.brand);
  const title = brand && !name.toLowerCase().includes(brand.toLowerCase()) ? `${name} – ${brand}` : name;
  return clip(title, TITLE_MAX) || null;
}

const DESC_WITH_BRAND = {
  en: (name, brand, base) => `${name} by ${brand}: ${base}`,
  de: (name, brand, base) => `${name} von ${brand}: ${base}`,
  fr: (name, brand, base) => `${name} de ${brand} : ${base}`,
  es: (name, brand, base) => `${name} de ${brand}: ${base}`,
  ar: (name, brand, base) => `${name} من ${brand}: ${base}`,
};
const DESC_FALLBACK = {
  en: (name, brand, price) => `Buy ${name}${brand ? ` by ${brand}` : ""} online${price ? ` for ${price}` : ""}.`,
  de: (name, brand, price) => `${name}${brand ? ` von ${brand}` : ""} online kaufen${price ? ` für ${price}` : ""}.`,
  fr: (name, brand, price) => `Achetez ${name}${brand ? ` de ${brand}` : ""} en ligne${price ? ` pour ${price}` : ""}.`,
  es: (name, brand, price) => `Compra ${name}${brand ? ` de ${brand}` : ""} en línea${price ? ` por ${price}` : ""}.`,
  ar: (name, brand, price) => `اشترِ ${name}${brand ? ` من ${brand}` : ""} عبر الإنترنت${price ? ` بسعر ${price}` : ""}.`,
};

// "{name} by {brand}: <first words of the description>", or a short buying sentence
function seoDescriptionFor(product, lang) {
  const name = oneLine(product?.name?.[lang]);
  if (!name) return null;
  const brand = oneLine(product?.brand);
  const base = oneLine(product?.description?.[lang]);
  const brandPart = brand && !name.toLowerCase().includes(brand.toLowerCase()) ? brand : "";
  const text = base
    ? (brandPart ? DESC_WITH_BRAND[lang](name, brandPart, base) : `${name}: ${base}`)
    : DESC_FALLBACK[lang](name, brandPart, priceText(product));
  return clip(text, DESCRIPTION_MAX) || null;
}

// The SEO texts this product is missing and can write itself (a name in that language
// exists): { "seo.title.de": "…", "seo.description.fr": "…" }
function generateMissingSeo(product, langs = LANGS) {
  const out = {};
  for (const lang of langs) {
    if (!has(product?.name?.[lang])) continue;
    if (!has(product?.seo?.title?.[lang])) {
      const title = seoTitleFor(product, lang);
      if (title) out[`seo.title.${lang}`] = title;
    }
    if (!has(product?.seo?.description?.[lang])) {
      const description = seoDescriptionFor(product, lang);
      if (description) out[`seo.description.${lang}`] = description;
    }
  }
  return out;
}

// What filling a product's missing languages still needs translating: the fields to fill
// (name and description, plus the SEO texts; with `seo`, only the SEO texts, after the
// generated ones above are counted as filled), each with its source language (English
// first, else the first language that has the text) and the languages that target misses.
// -> { generated: { path: text }, jobs: [{ path, lang, from, text }] }
const FIELDS = [
  { key: "name", get: (p) => p.name, path: (l) => `name.${l}` },
  { key: "description", get: (p) => p.description, path: (l) => `description.${l}` },
  { key: "seoTitle", get: (p) => p.seo?.title, path: (l) => `seo.title.${l}` },
  { key: "seoDescription", get: (p) => p.seo?.description, path: (l) => `seo.description.${l}` },
];

function planLocalize(product, langs = LANGS, { seo = false } = {}) {
  const generated = seo ? generateMissingSeo(product, langs) : {};
  const work = {
    name: { ...(product?.name || {}) },
    description: { ...(product?.description || {}) },
    seo: { title: { ...(product?.seo?.title || {}) }, description: { ...(product?.seo?.description || {}) } },
  };
  for (const [path, text] of Object.entries(generated)) {
    const [, field, lang] = path.split(".");
    work.seo[field][lang] = text;
  }
  const jobs = [];
  for (const def of seo ? FIELDS.slice(2) : FIELDS) {
    const values = def.get(work) || {};
    const from = ["en", ...langs].find((l) => has(values[l])) || null;
    if (!from) continue;
    const text = String(values[from]).trim();
    for (const lang of langs) {
      if (lang === from || has(values[lang])) continue;
      jobs.push({ path: def.path(lang), lang, from, text });
    }
  }
  return { generated, jobs };
}

module.exports = { seoTitleFor, seoDescriptionFor, generateMissingSeo, planLocalize, clip, TITLE_MAX, DESCRIPTION_MAX, SEO_DESCRIPTION_HARD_MAX, LANGS };
