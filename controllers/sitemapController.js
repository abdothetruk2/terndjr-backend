// GET /sitemap.xml: the store's public pages, categories and products for search engines,
// each with its language versions (?lang=xx, the same addresses the storefront gives in its
// hreflang links: src/i18n/seo.js). robots.txt (frontend public/) points here.
//
//   SITE_URL  the storefront's public address, e.g. https://www.trend-gr.de (default: the
//             address the request came in on)
const Product = require("../modules/product");
const Category = require("../modules/category");
const { readSettings } = require("./settingsController");
const { photoFilter } = require("../utils/storeVisibility");

const LANGUAGES = ["en", "de", "ar", "fr", "es"];
const STATIC_PAGES = ["/", "/shop", "/offers", "/about", "/contact", "/faq", "/privacy", "/terms", "/imprint", "/withdrawal"];
const CACHE_MS = 10 * 60 * 1000;

const XML_ESCAPES = { "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" };
const escapeXml = (value) => String(value).replace(/[<>&'"]/g, (c) => XML_ESCAPES[c]);

function siteUrl(req) {
  const fixed = String(process.env.SITE_URL || "").trim().replace(/\/+$/, "");
  if (fixed) return fixed;
  const proto = String(req.get("x-forwarded-proto") || req.protocol || "https").split(",")[0].trim();
  return `${proto}://${req.get("host")}`;
}

const day = (date) => {
  const d = date ? new Date(date) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : null;
};

// The languages the store offers (Admin > Currency & language), in a fixed order
async function storeLanguages() {
  try {
    const { localization = {}, advanced = {} } = await readSettings();
    const offered = Array.isArray(localization.languages) && localization.languages.length
      ? localization.languages
      : advanced.languages;
    const list = LANGUAGES.filter((code) => (Array.isArray(offered) ? offered.includes(code) : true));
    return list.length ? list : LANGUAGES;
  } catch {
    return LANGUAGES;
  }
}

async function buildSitemap(base) {
  const [languages, categories, products] = await Promise.all([
    storeLanguages(),
    Category.find({ isActive: { $ne: false }, is_active: { $ne: false } }).select("slug updatedAt").lean(),
    // Products hidden from the store ("Hide products without a photo") stay out of it too
    photoFilter().then((extra) => Product.find({ is_active: { $ne: false }, ...extra }).select("id slug updated_at").sort({ id: 1 }).lean()),
  ]);

  const pages = [
    ...STATIC_PAGES.map((path) => ({ path })),
    ...categories.filter((c) => c.slug).map((c) => ({ path: `/category/${encodeURIComponent(c.slug)}`, lastmod: day(c.updatedAt) })),
    ...products.filter((p) => p.id !== undefined && p.id !== null).map((p) => ({
      path: p.slug ? `/product/${p.id}/${encodeURIComponent(p.slug)}` : `/product/${p.id}`,
      lastmod: day(p.updated_at),
    })),
  ];

  const urlFor = (path, lang) => `${base}${path}${lang ? `?lang=${lang}` : ""}`;
  const entries = [];
  for (const { path, lastmod } of pages) {
    const alternates = [
      ...languages.map((lang) => `    <xhtml:link rel="alternate" hreflang="${lang}" href="${escapeXml(urlFor(path, lang))}"/>`),
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(urlFor(path, ""))}"/>`,
    ].join("\n");
    for (const lang of ["", ...languages]) {
      entries.push([
        "  <url>",
        `    <loc>${escapeXml(urlFor(path, lang))}</loc>`,
        lastmod ? `    <lastmod>${lastmod}</lastmod>` : null,
        alternates,
        "  </url>",
      ].filter(Boolean).join("\n"));
    }
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}

const cache = new Map(); // base URL -> { xml, at }

async function getSitemap(req, res) {
  const base = siteUrl(req);
  let hit = cache.get(base);
  if (!hit || Date.now() - hit.at > CACHE_MS) {
    hit = { xml: await buildSitemap(base), at: Date.now() };
    cache.set(base, hit);
  }
  res.set("Content-Type", "application/xml; charset=utf-8");
  res.set("Cache-Control", "public, max-age=3600");
  res.send(hit.xml);
}

module.exports = { getSitemap };
