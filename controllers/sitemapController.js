// GET /sitemap.xml: the store's public pages, categories and products for search engines,
// each with its language versions (?lang=xx, the same addresses the storefront gives in its
// hreflang links: src/i18n/seo.js and controllers/seoPageController.js) and, for products,
// their photos (Google's image sitemap) and gallery videos (Google's video sitemap: the
// product page is each video's watch page). robots.txt (frontend public/) points here.
// This dynamic sitemap is the only one: /sitemap2.xml redirects to it in nginx (an older,
// hand-made copy in public/ used to go stale and shadow it).
//
//   SITE_URL  the storefront's public address, e.g. https://www.trend-gr.de (default: the
//             address the request came in on)
const Product = require("../modules/product");
const Category = require("../modules/category");
const { readSettings } = require("./settingsController");
const { photoFilter } = require("../utils/storeVisibility");
const events = require("../utils/events");

const LANGUAGES = ["en", "de", "ar", "fr", "es"];
const MAX_IMAGES = 10; // photos listed per product (its main photo and gallery)
const MAX_VIDEOS = 5; // gallery videos listed per product
const STATIC_PAGES = ["/", "/shop", "/offers", "/sitemap", "/about", "/contact", "/faq", "/privacy", "/terms", "/imprint", "/withdrawal", "/shipping"];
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
const isoDate = (date) => {
  const d = date ? new Date(date) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
};
const oneLineText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const textOf = (value, lang) => {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") return value[lang] || value.en || value.de || "";
  return "";
};

async function loadSitemapConfig() {
  try {
    const settings = await readSettings();
    const { localization = {}, advanced = {}, sitemap = {} } = settings || {};
    const offered = Array.isArray(localization.languages) && localization.languages.length
      ? localization.languages
      : advanced.languages;
    const languages = LANGUAGES.filter((code) => (Array.isArray(offered) ? offered.includes(code) : true));
    return {
      languages: languages.length ? languages : LANGUAGES,
      includeImages: sitemap.includeImages !== false,
      includeVideos: sitemap.includeVideos !== false,
      includeHreflang: sitemap.includeHreflang !== false,
      includeOutOfStock: sitemap.includeOutOfStock !== false,
      includeCategories: sitemap.includeCategories !== false,
      includeStaticPages: sitemap.includeStaticPages !== false,
      defaultChangefreq: sitemap.defaultChangefreq || "daily",
      homePriority: sitemap.homePriority || "1.0",
      categoryPriority: sitemap.categoryPriority || "0.8",
      productPriority: sitemap.productPriority || "0.7",
    };
  } catch {
    return {
      languages: LANGUAGES,
      includeImages: true,
      includeVideos: true,
      includeHreflang: true,
      includeOutOfStock: true,
      includeCategories: true,
      includeStaticPages: true,
      defaultChangefreq: "daily",
      homePriority: "1.0",
      categoryPriority: "0.8",
      productPriority: "0.7",
    };
  }
}

// A product's photos as full addresses: uploads are served at the store's address (videos
// and photos kept elsewhere are left out)
function photosOf(product, base) {
  const paths = [product.image, ...(Array.isArray(product.images) ? product.images : [])];
  const urls = paths
    .filter((p) => typeof p === "string" && /^\/?uploads\//.test(p.trim()) && !/\.(mp4|webm|mov)$/i.test(p.trim()))
    .map((p) => `${base}/${p.trim().replace(/^\//, "")}`);
  return [...new Set(urls)].slice(0, MAX_IMAGES);
}

const VIDEO_EXT = /\.(mp4|webm|mov|m4v)([?#]|$)/i;

// A product's gallery videos as full addresses (hosted uploads, or an https address kept in
// the gallery: the same ones the product page's VideoObject data lists)
function videosOf(product, base) {
  const paths = [product.image, ...(Array.isArray(product.images) ? product.images : [])];
  const urls = paths
    .filter((p) => typeof p === "string" && VIDEO_EXT.test(p.trim()))
    .map((p) => {
      const value = p.trim();
      if (/^\/?uploads\//.test(value)) return `${base}/${value.replace(/^\//, "")}`;
      return /^https:\/\//i.test(value) ? value : "";
    })
    .filter(Boolean);
  return [...new Set(urls)].slice(0, MAX_VIDEOS);
}

async function buildSitemap(base) {
  const cfg = await loadSitemapConfig();
  const stockFilter = cfg.includeOutOfStock
    ? {}
    : { $or: [{ track_inventory: false }, { stock: { $gt: 0 } }] };

  const [categories, products] = await Promise.all([
    cfg.includeCategories
      ? Category.find({ isActive: { $ne: false }, is_active: { $ne: false } }).select("slug updatedAt").lean()
      : Promise.resolve([]),
    // Products hidden from the store ("Hide products without a photo") stay out of it too
    photoFilter().then((extra) =>
      Product.find({ is_active: { $ne: false }, ...extra, ...stockFilter })
        .select("id slug updated_at created_at name description image images")
        .sort({ id: 1 })
        .lean()
    ),
  ]);

  const pages = [
    ...(cfg.includeStaticPages
      ? STATIC_PAGES.map((path) => ({
          path,
          changefreq: path === "/" || path === "/offers" || path === "/shop" ? cfg.defaultChangefreq : "weekly",
          priority: path === "/" ? cfg.homePriority : path === "/shop" || path === "/sitemap" ? "0.9" : "0.6",
        }))
      : [{ path: "/", changefreq: cfg.defaultChangefreq, priority: cfg.homePriority }]),
    ...categories
      .filter((c) => c.slug)
      .map((c) => ({
        path: `/category/${encodeURIComponent(c.slug)}`,
        lastmod: day(c.updatedAt),
        changefreq: cfg.defaultChangefreq,
        priority: cfg.categoryPriority,
      })),
    ...products
      .filter((p) => p.id !== undefined && p.id !== null)
      .map((p) => {
        const images = cfg.includeImages ? photosOf(p, base) : [];
        const videos = cfg.includeVideos ? videosOf(p, base) : [];
        return {
          path: p.slug ? `/product/${p.id}/${encodeURIComponent(p.slug)}` : `/product/${p.id}`,
          lastmod: day(p.updated_at),
          changefreq: cfg.defaultChangefreq,
          priority: cfg.productPriority,
          images,
          videos,
          poster: images[0] || "",
          name: p.name,
          description: p.description,
          published: isoDate(p.created_at || p.updated_at),
        };
      }),
  ];

  const urlFor = (path, lang) => `${base}${path}${lang ? `?lang=${lang}` : ""}`;
  const langVariants = cfg.includeHreflang ? ["", ...cfg.languages] : [""];
  const entries = [];
  for (const { path, lastmod, changefreq, priority, images = [], videos = [], poster = "", name, description, published } of pages) {
    const alternates = cfg.includeHreflang
      ? [
          ...cfg.languages.map((lang) => `    <xhtml:link rel="alternate" hreflang="${lang}" href="${escapeXml(urlFor(path, lang))}"/>`),
          `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(urlFor(path, ""))}"/>`,
        ].join("\n")
      : "";
    for (const lang of langVariants) {
      const videoTitle = textOf(name, lang) || path;
      const caption = textOf(name, lang);
      const videoText = oneLineText(textOf(description, lang)).slice(0, 2048);
      const videoEntries = cfg.includeVideos && videos.length && poster
        ? videos.map((src) => [
            "    <video:video>",
            `      <video:thumbnail_loc>${escapeXml(poster)}</video:thumbnail_loc>`,
            `      <video:title>${escapeXml(videoTitle)}</video:title>`,
            videoText ? `      <video:description>${escapeXml(videoText)}</video:description>` : null,
            `      <video:content_loc>${escapeXml(src)}</video:content_loc>`,
            published ? `      <video:publication_date>${published}</video:publication_date>` : null,
            "      <video:family_friendly>yes</video:family_friendly>",
            "    </video:video>",
          ].filter(Boolean).join("\n"))
        : [];
      entries.push([
        "  <url>",
        `    <loc>${escapeXml(urlFor(path, lang))}</loc>`,
        lastmod ? `    <lastmod>${lastmod}</lastmod>` : null,
        changefreq ? `    <changefreq>${changefreq}</changefreq>` : null,
        priority ? `    <priority>${priority}</priority>` : null,
        alternates || null,
        ...(cfg.includeImages ? images.map((src) => `    <image:image><image:loc>${escapeXml(src)}</image:loc>${caption ? `<image:caption>${escapeXml(caption)}</image:caption>` : ""}</image:image>`) : []),
        ...videoEntries,
        "  </url>",
      ].filter(Boolean).join("\n"));
    }
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}

const cache = new Map(); // base URL -> { xml, at }
if (events && typeof events.on === "function") {
  events.on("settings:updated", () => cache.clear());
}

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

module.exports = { getSitemap, buildSitemap };
