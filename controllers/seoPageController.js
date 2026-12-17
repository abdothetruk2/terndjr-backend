// The storefront's pages with their own <head> for search engines and link previews.
//
// nginx sends every page address here (not files, not /api: location @page in
// /etc/nginx/sites-available/trend-gr.de) and serves the plain dist/index.html when this API
// is down. The answer is the built index.html with its head filled in for the page, in the
// page's language:
//   - <title>, meta description, robots, <html lang dir>;
//   - canonical link and hreflang alternates (?lang=xx; the address without ?lang= is the
//     x-default one), the same addresses as the sitemap and src/i18n/seo.js;
//   - Open Graph tags with locale alternates, and Twitter card tags (WhatsApp, Facebook
//     and other previews don't run the app);
//   - structured data: Product (with its gallery videos as VideoObject) + BreadcrumbList on
//     product pages, BreadcrumbList on category pages, Organization + WebSite on the homepage;
//   - the store's own links as plain HTML in #root (buildFallback below): without them the
//     served page carries no links at all until the app runs, and Search Console's Links
//     report stays empty;
//   - a 404 status with noindex for a product, category or address that doesn't exist (the
//     app still shows its "not found" page), so search engines drop the address;
//   - a 301 from another name of a product or category (wrong slug, numeric id) to its own
//     address, and personal pages carry an X-Robots-Tag noindex header;
//   - a 301 redirect from the other names of the legal pages (/impressum, /agb…) and a 503
//     while the store is in maintenance mode (search engines come back later).
// The app then starts as usual and keeps these tags up to date while the visitor browses
// (src/i18n/seo.js).
//
//   DIST_DIR     the storefront build (default: ../dist next to this backend)
//   LOCALES_DIR  the storefront's texts (default: ../src/locales), for page titles; the legal
//                pages' own titles are read from src/legal next to it
const fs = require("fs");
const path = require("path");
const Product = require("../modules/product");
const Category = require("../modules/category");
const { readSettings } = require("./settingsController");
const cache = require("../utils/cache");
const { photoFilter } = require("../utils/storeVisibility");
const { BASE_CURRENCY } = require("../config/currency");
const { shippingFeeFor } = require("../config/offers");

const ROOT = path.join(__dirname, "..", "..");
const DIST_DIR = path.resolve(process.env.DIST_DIR || path.join(ROOT, "dist"));
const LOCALES_DIR = path.resolve(process.env.LOCALES_DIR || path.join(ROOT, "src", "locales"));
const LEGAL_DIR = path.join(path.dirname(LOCALES_DIR), "legal");

// As src/i18n/languages.js (og:locale as the app writes it: "ar" has no region)
const LANGUAGES = {
  en: { dir: "ltr", ogLocale: "en_US" },
  de: { dir: "ltr", ogLocale: "de_DE" },
  ar: { dir: "rtl", ogLocale: "ar" },
  fr: { dir: "ltr", ogLocale: "fr_FR" },
  es: { dir: "ltr", ogLocale: "es_ES" },
};
const CODES = Object.keys(LANGUAGES);
const SITE_NAME = "trend-gr"; // src/config/site.js
const DESCRIPTION_MAX = 220; // ideal 155–250 chars for auto-derived descriptions
const SEO_DESCRIPTION_MAX = 300; // hard cap <= 300 chars across DE, EN, AR, FR, ES

// Pages with fixed texts (the keys the pages give usePageMeta)
const STATIC_PAGES = {
  "/shop": { title: "shop.title", description: "shop.metaDescription" },
  "/offers": { title: "offers.metaTitle", description: "offers.text" },
  "/sitemap": { title: "sitemap.metaTitle", description: "sitemap.metaDescription", fallbackTitle: "Site Directory & All Categories", fallbackDesc: "Browse all trend-gr departments, subcategories, deals, and help pages." },
  "/about": { title: "about.metaTitle", description: "about.text" },
  "/contact": { title: "contact.title", description: "contact.text" },
  "/faq": { title: "faq.title", description: "faq.text" },
};
// Legal pages: the title and intro of their text in src/legal/<de|en>.json, German for German
// and English for every other language (pages/LegalPage.jsx); the footer's name if it is missing
const LEGAL_PAGES = {
  "/privacy": { doc: "privacy", title: "footer.privacy" },
  "/terms": { doc: "terms", title: "footer.terms" },
  "/imprint": { doc: "imprint", title: "footer.imprint" },
  "/withdrawal": { doc: "withdrawal", title: "footer.withdrawalPolicy" },
  "/shipping": { doc: "shipping", title: "footer.shippingPayment" },
};
// Other names of pages (LEGAL_ALIASES and /products in src/App.jsx): one address per page
const ALIASES = {
  "/datenschutz": "/privacy", "/privacy-policy": "/privacy", "/datenschutzerklaerung": "/privacy",
  "/agb": "/terms", "/terms-of-service": "/terms", "/terms-and-conditions": "/terms",
  "/impressum": "/imprint", "/legal-notice": "/imprint",
  "/widerruf": "/withdrawal", "/widerrufsbelehrung": "/withdrawal", "/vertrag-widerrufen": "/withdrawal#withdraw",
  "/data-deletion": "/privacy#data-deletion",
  "/versand": "/shipping", "/versand-und-zahlung": "/shipping", "/zahlung": "/shipping", "/zahlungsarten": "/shipping",
  "/shipping-payment": "/shipping", "/payment": "/shipping",
  "/products": "/shop",
};
// Files are never pages (nginx serves them; one that is missing stays a 404)
const FILE = /\.(js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|txt|xml|json|webmanifest|woff2?|ttf|mp4|webm|pdf|zip)$/i;
// Personal pages and the dashboard: the plain index.html, told to search engines with an
// X-Robots-Tag header (noindex). robots.txt only blocks /admin and /search, so crawlers can
// reach the rest, read the noindex and drop the addresses for good.
const PRIVATE = /^\/(admin|checkout|cart|wishlist|profile|orders|login|register|search|forgot-password|reset-password|account)(\/|$)/;
// Addresses the app itself routes (the <Routes> in src/App.jsx, handled above piece by piece,
// plus pages a plugin adds in src/plugins/<name> with "routes"). Anything else is not a page:
// a real 404 with noindex for search engines (the app still shows its "not found" page)
// instead of a soft 404. A plugin that adds a store route must add its path here too.
const STORE_PATHS = new Set(["/", ...Object.keys(STATIC_PAGES), ...Object.keys(LEGAL_PAGES)]);

// ---------------------------------------------------------------- files (re-read when changed)

function watchedFile(file, parse) {
  let entry = { value: undefined, mtimeMs: -1, checked: 0 };
  return () => {
    const now = Date.now();
    if (now - entry.checked < 2000) return entry.value;
    entry.checked = now;
    try {
      const { mtimeMs } = fs.statSync(file);
      if (mtimeMs !== entry.mtimeMs) entry = { value: parse(fs.readFileSync(file, "utf8")), mtimeMs, checked: now };
    } catch {
      entry = { value: undefined, mtimeMs: -1, checked: now };
    }
    return entry.value;
  };
}

const indexHtml = watchedFile(path.join(DIST_DIR, "index.html"), (text) => text);
const localeFiles = Object.fromEntries(CODES.map((code) => [code, watchedFile(path.join(LOCALES_DIR, code, "common.json"), JSON.parse)]));
const legalFiles = Object.fromEntries(["de", "en"].map((code) => [code, watchedFile(path.join(LEGAL_DIR, `${code}.json`), JSON.parse)]));

// ---------------------------------------------------------------- texts

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const oneLine = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const clip = (value, max = DESCRIPTION_MAX) => {
  const text = oneLine(value);
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

// A localized value ({ en, de, … } or a string) in `lang`, else English, else any (src/utils/product.js getText)
function textOf(value, lang) {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (value && typeof value === "object") return value[lang] || value.en || value.de || value.fr || value.es || value.ar || "";
  return "";
}

// A storefront text (common.json, with the admin's own wording from Admin > Appearance > Texts)
function t(settings, lang, key, vars = {}) {
  const lookup = (code) => {
    const own = settings.texts?.[code]?.[key];
    if (typeof own === "string" && own) return own;
    const value = key.split(".").reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), localeFiles[code]?.());
    return typeof value === "string" ? value : "";
  };
  const text = lookup(lang) || lookup("en");
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, name) => (vars[name] !== undefined ? String(vars[name]) : m));
}

const DEFAULT_SHARE_IMAGE_PATH = "/WhatsApp_Image_2026-12-14_at_8.43.34_PM_4817c900.jpeg";
const INDEX_ROBOTS = "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1";

const siteNameOf = (settings) => settings.branding?.siteName?.trim() || SITE_NAME;
const defaultTitle = (settings, lang) => {
  const custom = textOf(settings.seo?.title, lang).trim();
  const brand = siteNameOf(settings);
  if (custom && custom.toLowerCase() !== brand.toLowerCase() && custom.length >= 16) return custom;
  return t(settings, lang, "seo.defaultTitle") || `${brand} – Electronics, Skincare, Toys & Home Essentials`;
};
const defaultDescription = (settings, lang) => textOf(settings.seo?.description, lang) || t(settings, lang, "seo.defaultDescription");

// ---------------------------------------------------------------- addresses

function siteUrl(req) {
  const fixed = String(process.env.SITE_URL || "").trim().replace(/\/+$/, "");
  if (fixed) return fixed;
  const proto = String(req.get("x-forwarded-proto") || req.protocol || "https").split(",")[0].trim();
  return `${proto}://${req.get("host")}`;
}

// Photos and logos: uploads are served by this API at the store's address
function absoluteImage(base, value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  if (/^\/?uploads\//.test(raw)) return `${base}/${raw.replace(/^\//, "")}`;
  return /^https:\/\//i.test(raw) ? raw : "";
}

// The product page's first gallery photo, as the storefront asks for it (src/components/
// ProductGallery.jsx: ProductImage with the WebP copies of src/utils/product.js webpCopies() and
// these sizes). Announced in the page's <head>, the phone starts downloading it with the page
// instead of after the app has loaded the product: that photo is the page's Largest Contentful
// Paint. The URLs must stay exactly those of the storefront, or the photo loads twice.
const GALLERY_SIZES = "(min-width: 1024px) 600px, 100vw";
const encodeFileName = (name) => {
  try { return encodeURIComponent(decodeURIComponent(name)); } catch { return encodeURIComponent(name); }
};
function galleryPreload(base, product) {
  const main = typeof product.image === "string" ? product.image : product.image?.url;
  const raw = typeof main === "string" ? main.trim() : "";
  if (!raw || /\.(mp4|webm|mov|m4v)([?#]|$)/i.test(raw) || /^(data|blob):/.test(raw)) return null;
  // the storefront's API address (VITE_API_URL) is this API's public address
  const api = String(process.env.PUBLIC_API_URL || "").trim().replace(/\/+$/, "") || base;
  if (/^\/?uploads\//.test(raw)) {
    const file = /^([^/?#]+)\.(jpe?g|png|webp|gif)$/i.exec(raw.replace(/^\/?uploads\//, ""));
    if (!file) return { href: `${api}/${raw.replace(/^\//, "")}` };
    const name = encodeFileName(file[1]);
    return {
      href: `${api}/uploads/w960/${name}.webp`,
      srcset: [320, 480, 640, 960].map((w) => `${api}/uploads/w${w}/${name}.webp ${w}w`).join(", "),
      sizes: GALLERY_SIZES,
    };
  }
  const fileName = raw.split(/[?#]/)[0].split("/").pop();
  const media = /^([^/]+)\.(jpe?g|png|webp)$/i.exec(fileName || "");
  if (!media) return fileName ? { href: `/media/${fileName}` } : null;
  return {
    href: `/media/w960/${media[1]}.webp`,
    srcset: `/media/w480/${media[1]}.webp 480w, /media/w960/${media[1]}.webp 960w`,
    sizes: GALLERY_SIZES,
  };
}

// The languages the store offers and its main one (Admin > Currency & language)
function storeLanguages(settings) {
  const loc = settings.localization || {};
  const offered = Array.isArray(loc.languages) ? loc.languages.filter((c) => CODES.includes(c)) : [];
  const languages = offered.length ? offered : CODES;
  const main = languages.includes(loc.defaultLanguage) ? loc.defaultLanguage : languages[0];
  return { languages, main, detect: loc.detectLanguage !== false };
}

// The page's language: ?lang= (explicit: its own address), else the visitor's browser
// language, else the store's main one (src/i18n/languages.js detectLanguage)
function pageLanguage(req, settings) {
  const { languages, main, detect } = storeLanguages(settings);
  const asked = typeof req.query.lang === "string" ? req.query.lang : "";
  if (languages.includes(asked)) return { lang: asked, explicit: true, languages };
  if (detect) {
    for (const part of String(req.get("accept-language") || "").split(",")) {
      const code = part.trim().slice(0, 2).toLowerCase();
      if (languages.includes(code)) return { lang: code, explicit: false, languages };
    }
  }
  return { lang: main, explicit: false, languages };
}

// ---------------------------------------------------------------- data (cached with the API's own cache generation)

const DATA_TTL = 5 * 60 * 1000;
const dataCache = new Map();
async function cached(key, generation, load) {
  const hit = dataCache.get(key);
  if (hit && hit.generation === generation && Date.now() - hit.at < DATA_TTL) return hit.value;
  const value = await load();
  dataCache.set(key, { value, generation, at: Date.now() });
  return value;
}

const activeCategory = { isActive: { $ne: false }, is_active: { $ne: false } };
const loadCategories = (generation) => cached("categories", generation, () => Category.find(activeCategory).select("id slug name description subtitle parent_id image").lean());

// /category/:id: the slug, the numeric id or the MongoDB _id (pages/CategoryPage.jsx)
function findCategory(categories, key) {
  return categories.find((c) => c.slug === key || String(c.id) === key || String(c._id) === key) || null;
}

function productCategorySlug(product) {
  if (product.category) return product.category;
  const tag = Array.isArray(product.tags) ? product.tags.find((x) => typeof x === "string" && x.startsWith("category-request:")) : null;
  return tag ? tag.slice("category-request:".length) : "";
}

// ---------------------------------------------------------------- the page

const productPath = (p) => (p.slug ? `/product/${p.id}/${encodeURIComponent(p.slug)}` : `/product/${p.id}`);
const decoded = (value) => { try { return decodeURIComponent(value); } catch { return value; } };

// The address that counts for search engines: the path, ?page= beyond the first, and
// ?lang= for an explicit language (tracking, sorting and filters are left out)
function canonicalPath(pathname, query) {
  const page = Number.parseInt(query.page, 10);
  return page > 1 ? `${pathname}?page=${page}` : pathname;
}

function withLang(url, lang) {
  if (!lang) return url;
  return `${url}${url.includes("?") ? "&" : "?"}lang=${lang}`;
}

// A social profile's address without tracking parameters (?utm_…, ?__d=, ?igsh=…); the ones
// that name the profile stay (facebook.com/profile.php?id=…)
function profileLink(value) {
  if (typeof value !== "string" || !/^https:\/\//i.test(value.trim())) return "";
  try {
    const url = new URL(value.trim());
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|__|fbclid$|gclid$|igshid$|igsh$|mibextid$|ref$|si$)/i.test(key)) url.searchParams.delete(key);
    }
    url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

const breadcrumbs = (items) => ({
  "@type": "BreadcrumbList",
  itemListElement: items.map((item, i) => ({ "@type": "ListItem", position: i + 1, name: item.name, ...(item.url ? { item: item.url } : {}) })),
});

// Everything the head of one page needs -> { status, lang, title, description, image, type, path, noindex, jsonLd }
async function describePage(req, settings, lang, base, generation) {
  const pathname = decodeURIComponent(req.path).replace(/\/+$/, "") || "/";
  const siteName = siteNameOf(settings);
  const home = { name: t(settings, lang, "nav.home") || "Home", url: `${base}/` };
  const page = { status: 200, title: "", description: "", image: "", type: "website", path: canonicalPath(pathname, req.query), jsonLd: null };

  if (pathname === "/") {
    const social = Object.values(settings.social || {}).map(profileLink).filter(Boolean);
    const store = settings.store || {};
    const address = /^(.+?),\s*(\d{4,5})\s+(.+)$/.exec(oneLine(store.address));
    const logo = absoluteImage(base, settings.branding?.logo);
    page.jsonLd = [
      {
        "@type": "Organization",
        "@id": `${base}/#organization`,
        name: siteName,
        url: `${base}/`,
        ...(logo ? { logo } : {}),
        ...(social.length ? { sameAs: social } : {}),
        ...(store.email ? { email: store.email } : {}),
        ...(store.phone ? { telephone: store.phone } : {}),
        ...(address ? { address: { "@type": "PostalAddress", streetAddress: address[1], postalCode: address[2], addressLocality: address[3] } } : {}),
      },
      {
        "@type": "WebSite",
        "@id": `${base}/#website`,
        name: siteName,
        url: `${base}/`,
        inLanguage: lang,
        publisher: { "@id": `${base}/#organization` },
        potentialAction: {
          "@type": "SearchAction",
          target: { "@type": "EntryPoint", urlTemplate: `${base}/search?q={search_term_string}` },
          "query-input": "required name=search_term_string",
        },
      },
    ];
    return page;
  }

  const productMatch = /^\/product\/([^/]+)(?:\/[^/]*)?$/.exec(pathname);
  if (productMatch) {
    const id = Number(productMatch[1]);
    const product = Number.isSafeInteger(id)
      ? await cached(`product:${id}`, generation, () => Product.findOne({ id, is_active: { $ne: false } }).select("-imageTags").lean())
      : null;
    if (!product) return { ...page, status: 404, noindex: true, title: t(settings, lang, "productPage.notFound") };

    const name = textOf(product.name, lang) || t(settings, lang, "product.unnamed");
    const text = textOf(product.description, lang);
    const own = (value) => (typeof value === "string" ? value : value?.[lang]) || "";
    const images = [...new Set([product.image, ...(Array.isArray(product.images) ? product.images : [])].map((p) => absoluteImage(base, p)).filter((u) => u && !/\.(mp4|webm|mov|m4v)(\?|$)/i.test(u)))];
    // Gallery videos (the product page is their watch page): VideoObject data below, and the
    // same list in the sitemap (controllers/sitemapController.js), so search engines can
    // index them with this page instead of "isn't on a watch page"
    const videos = [...new Set([product.image, ...(Array.isArray(product.images) ? product.images : [])].map((p) => absoluteImage(base, p)).filter((u) => u && /\.(mp4|webm|mov|m4v)(\?|$)/i.test(u)))];
    const uploaded = product.updated_at || product.created_at;
    const uploadDate = uploaded && !Number.isNaN(new Date(uploaded).getTime()) ? new Date(uploaded).toISOString() : "";
    const price = Number(product.price);
    const ratingValue = Number(product.rating);
    const reviewCount = Math.floor(Number(product.reviews_count) || 0);
    const stock = Math.max(0, Math.floor(Number(product.stock) || 0));
    const tracked = typeof product.track_inventory === "boolean" ? product.track_inventory : stock > 0;
    const url = `${base}${productPath(product)}`;
    const categories = await loadCategories(generation);
    const category = findCategory(categories, productCategorySlug(product));
    const parent = category?.parent_id != null ? categories.find((c) => c.id === category.parent_id) : null;

    Object.assign(page, {
      path: productPath(product),
      // Another name of this product (no slug, an old or wrong one): one address, moved for good
      ...(decoded(pathname) !== decoded(productPath(product)) ? { redirectTo: productPath(product) } : {}),
      type: "product",
      title: own(product.seo?.title) || name,
      description: own(product.seo?.description)
        ? clip(own(product.seo?.description), SEO_DESCRIPTION_MAX)
        : clip(text, DESCRIPTION_MAX),
      image: images[0] || "",
      preloadImage: galleryPreload(base, product),
    });
    page.jsonLd = [
      {
        "@type": "Product",
        "@id": `${url}#product`,
        name,
        url,
        ...(images.length ? { image: images } : {}),
        ...(text ? { description: oneLine(text).slice(0, 5000) } : {}),
        // A video needs a still picture of its own (thumbnailUrl): only with a photo
        ...(videos.length && images.length ? {
          video: videos.map((contentUrl) => ({
            "@type": "VideoObject",
            name,
            ...(text ? { description: oneLine(text).slice(0, 1000) } : {}),
            thumbnailUrl: images,
            contentUrl,
            ...(uploadDate ? { uploadDate } : {}),
          })),
        } : {}),
        ...(product.sku ? { sku: product.sku } : {}),
        ...(product.brand ? { brand: { "@type": "Brand", name: product.brand } } : {}),
        ...(category ? { category: textOf(category.name, lang) || category.slug } : {}),
        ...(Number.isFinite(ratingValue) && ratingValue > 0 && ratingValue <= 5 && reviewCount > 0 ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: ratingValue.toFixed(1),
            reviewCount,
            bestRating: "5",
            worstRating: "1",
          },
        } : {}),
        ...(Number.isFinite(price) && price > 0 ? {
          offers: {
            "@type": "Offer",
            url,
            price: price.toFixed(2),
            priceCurrency: BASE_CURRENCY,
            availability: !tracked || stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
            itemCondition: "https://schema.org/NewCondition",
            seller: { "@type": "Organization", name: siteName },
            // Merchant listing details Google asks for: delivery time (Admin > Appearance >
            // Products, business days), the shipping the checkout charges (orderController
            // SHIPPING_FEE: none today) and the 14-day right of withdrawal
            shippingDetails: {
              "@type": "OfferShippingDetails",
              shippingRate: { "@type": "MonetaryAmount", value: String(shippingFeeFor(price)), currency: BASE_CURRENCY },
              shippingDestination: { "@type": "DefinedRegion", addressCountry: "DE" },
              deliveryTime: {
                "@type": "ShippingDeliveryTime",
                handlingTime: { "@type": "QuantitativeValue", minValue: 0, maxValue: 1, unitCode: "DAY" },
                transitTime: {
                  "@type": "QuantitativeValue",
                  minValue: Math.max(0, Number(settings?.product?.deliveryMin ?? 2) || 0),
                  maxValue: Math.max(0, Number(settings?.product?.deliveryMax ?? 4) || 0),
                  unitCode: "DAY",
                },
              },
            },
            hasMerchantReturnPolicy: {
              "@type": "MerchantReturnPolicy",
              applicableCountry: "DE",
              returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
              merchantReturnDays: 14,
              returnMethod: "https://schema.org/ReturnByMail",
              merchantReturnLink: `${base}/withdrawal`,
            },
          },
        } : {}),
      },
      breadcrumbs([
        home,
        ...(parent ? [{ name: textOf(parent.name, lang) || parent.slug, url: `${base}/category/${encodeURIComponent(parent.slug)}` }] : []),
        ...(category ? [{ name: textOf(category.name, lang) || category.slug, url: `${base}/category/${encodeURIComponent(category.slug)}` }] : []),
        { name },
      ]),
    ];
    // The same trail as plain links in the page (buildFallback below)
    page.fallbackHeading = name;
    page.fallbackCrumbs = page.jsonLd[1].itemListElement.map((item) => ({ name: item.name, url: item.item ? item.item.slice(base.length) : "" }));
    return page;
  }

  const categoryMatch = /^\/category\/([^/]+)$/.exec(pathname);
  // /shop?category=x lists the same products as /category/x: one address for both
  const shopCategory = pathname === "/shop" && typeof req.query.category === "string" && req.query.category !== "all" ? req.query.category : "";
  if (categoryMatch || shopCategory) {
    const categories = await loadCategories(generation);
    const category = findCategory(categories, categoryMatch ? categoryMatch[1] : shopCategory);
    if (!category) {
      if (shopCategory) return { ...page, path: "/shop", noindex: true, title: t(settings, lang, "categoryPage.notFound") };
      return { ...page, status: 404, noindex: true, title: t(settings, lang, "categoryPage.notFound") };
    }
    const label = textOf(category.name, lang) || category.slug;
    const own = textOf(category.description, lang) || textOf(category.subtitle, lang);
    Object.assign(page, {
      // /category/<number-or-id> works in the app too: move it to the slug address for good
      // (/shop?category=… keeps its canonical instead: it is the shop page with a filter)
      ...(categoryMatch && decoded(pathname) !== decoded(`/category/${category.slug}`) ? { redirectTo: `/category/${encodeURIComponent(category.slug)}` } : {}),
      path: canonicalPath(`/category/${encodeURIComponent(category.slug)}`, req.query),
      title: label,
      description: clip(own || t(settings, lang, "categoryPage.metaDescription", { name: label })),
      image: absoluteImage(base, category.image),
    });
    page.jsonLd = [breadcrumbs([home, { name: label }])];
    page.fallbackHeading = label;
    return page;
  }

  const known = STATIC_PAGES[pathname];
  if (known) {
    page.title = t(settings, lang, known.title) || known.fallbackTitle || "";
    page.description = clip(t(settings, lang, known.description) || known.fallbackDesc || "");
    page.fallbackHeading = page.title;
    return page;
  }

  const legal = LEGAL_PAGES[pathname];
  if (legal) {
    const doc = legalFiles[lang === "de" ? "de" : "en"]()?.[legal.doc];
    page.title = oneLine(doc?.title) || t(settings, lang, legal.title);
    page.description = clip(doc?.intro);
    page.fallbackHeading = page.title;
    return page;
  }

  // A page the app routes but this file does not describe (a plugin's page): the store's own
  // texts, no canonical of its own (the app decides). Anything else does not exist: a real
  // 404 with noindex, so search engines drop the address instead of reporting a soft 404
  // (the app still shows its "not found" page in the same HTML).
  if (STORE_PATHS.has(pathname)) return { ...page, path: null };
  return { ...page, status: 404, noindex: true, path: null, title: t(settings, lang, "notFound.title") };
}

// ---------------------------------------------------------------- the HTML

function headFor(page, { settings, lang, languages, explicit, base }) {
  const siteName = siteNameOf(settings);
  const title = page.title ? `${page.title} | ${siteName}` : defaultTitle(settings, lang);
  const description = page.description || clip(defaultDescription(settings, lang), SEO_DESCRIPTION_MAX);
  const image = page.image || absoluteImage(base, settings.seo?.ogImage) || absoluteImage(base, DEFAULT_SHARE_IMAGE_PATH);
  const noindex = page.noindex || settings.seo?.noindex === true;
  const tags = [];
  const meta = (attr, key, content) => { if (content) tags.push(`<meta ${attr}="${key}" content="${escapeHtml(content)}" />`); };

  if (page.preloadImage?.href) {
    const p = page.preloadImage;
    tags.push(`<link rel="preload" as="image" fetchpriority="high" href="${escapeHtml(p.href)}"${p.srcset ? ` imagesrcset="${escapeHtml(p.srcset)}" imagesizes="${escapeHtml(p.sizes)}"` : ""} />`);
  }
  meta("name", "robots", noindex ? "noindex, nofollow" : INDEX_ROBOTS);
  const gsc = typeof settings.seo?.googleSiteVerification === "string" ? settings.seo.googleSiteVerification.trim() : "";
  if (/^[A-Za-z0-9_-]{10,120}$/.test(gsc)) meta("name", "google-site-verification", gsc);
  if (page.path && !noindex) {
    const url = `${base}${page.path}`;
    tags.push(`<link rel="canonical" href="${escapeHtml(withLang(url, explicit ? lang : ""))}" />`);
    for (const code of languages) tags.push(`<link rel="alternate" hreflang="${code}" href="${escapeHtml(withLang(url, code))}" />`);
    tags.push(`<link rel="alternate" hreflang="x-default" href="${escapeHtml(url)}" />`);
    meta("property", "og:url", withLang(url, explicit ? lang : ""));
  }
  meta("property", "og:type", page.type);
  meta("property", "og:title", title);
  meta("property", "og:description", description);
  meta("property", "og:site_name", siteName);
  meta("property", "og:locale", LANGUAGES[lang].ogLocale);
  for (const code of languages) if (code !== lang) meta("property", "og:locale:alternate", LANGUAGES[code].ogLocale);
  meta("property", "og:image", image);
  if (image) meta("property", "og:image:alt", title);
  meta("name", "twitter:card", image ? "summary_large_image" : "summary");
  meta("name", "twitter:title", title);
  meta("name", "twitter:description", description);
  meta("name", "twitter:image", image);
  if (page.jsonLd && !noindex) {
    const data = JSON.stringify({ "@context": "https://schema.org", "@graph": page.jsonLd }).replace(/</g, "\\u003c");
    tags.push(`<script type="application/ld+json" id="seo-jsonld">${data}</script>`);
  }
  return { title, description, tags };
}

// The store's navigation as plain HTML, in the page's language: the main pages, every
// category, the legal pages and the social profiles, plus the page's own heading (and its
// breadcrumb trail on product pages). It stands in #root only until the app starts and
// replaces it (src/main.jsx), so a visitor sees it just while the app loads, and a crawler
// that does not run the app still finds the store's links on every page.
function buildFallback({ settings, lang, explicit, page, categories = [], products = [] }) {
  const href = (path) => escapeHtml(withLang(path, explicit ? lang : ""));
  const item = (path, label) => `        <li><a href="${href(path)}">${escapeHtml(label)}</a></li>`;
  const list = (items) => (items.length
    ? `      <ul style="display:flex;flex-wrap:wrap;gap:0.5rem 1.25rem;list-style:none;margin:0.5rem 0;padding:0">\n${items.join("\n")}\n      </ul>`
    : "");
  const heading = page.fallbackHeading || page.title || siteNameOf(settings);
  const text = page.description || (page.path === "/" ? clip(defaultDescription(settings, lang)) : "");
  const crumbs = (page.fallbackCrumbs || []).map((crumb) => (crumb.url
    ? `<li><a href="${href(crumb.url)}">${escapeHtml(crumb.name)}</a></li>`
    : `<li><span aria-current="page">${escapeHtml(crumb.name)}</span></li>`)).join("");
  const navCats = categories.filter((c) => c.slug).slice(0, 30);
  const socials = Object.values(settings.social || {}).map(profileLink).filter(Boolean).slice(0, 6)
    .map((url) => {
      let label = url;
      try { label = new URL(url).hostname.replace(/^www\./, ""); } catch { /* keep the address itself */ }
      return { url, label };
    });
  const email = typeof settings.store?.email === "string" ? settings.store.email.trim() : "";
  const navList = `      <ul style="display:flex;flex-wrap:wrap;gap:0.5rem 1.25rem;list-style:none;margin:0;padding:0">`;

  return [
    '<div id="seo-fallback" style="font-family:ui-sans-serif,system-ui,sans-serif;color:#1e293b;max-width:72rem;margin:0 auto;padding:1.5rem 1rem;line-height:1.5">',
    "  <header>",
    `    <p style="margin:0 0 0.75rem"><a href="${href("/")}">${escapeHtml(siteNameOf(settings))}</a></p>`,
    `    <nav aria-label="${escapeHtml(t(settings, lang, "header.mainNav") || "Main")}">`,
    navList,
    item("/", t(settings, lang, "nav.home") || "Home"),
    item("/shop", t(settings, lang, "nav.shop") || "Shop"),
    item("/offers", t(settings, lang, "nav.offers") || "Offers"),
    item("/about", t(settings, lang, "nav.about") || "About"),
    item("/contact", t(settings, lang, "nav.contact") || "Contact"),
    item("/faq", t(settings, lang, "nav.faq") || "FAQ"),
    "      </ul>",
    "    </nav>",
    "  </header>",
    "  <main>",
    crumbs ? `    <nav aria-label="Breadcrumb"><ol style="display:flex;flex-wrap:wrap;gap:0.5rem;list-style:none;margin:1rem 0;padding:0">${crumbs}</ol></nav>` : "",
    `    <h1 style="font-size:1.75rem;line-height:1.2;margin:1rem 0 0.5rem">${escapeHtml(heading)}</h1>`,
    text ? `    <p style="margin:0 0 1rem">${escapeHtml(text)}</p>` : "",
    products.length ? `    <h2 style="font-size:1.25rem;margin:1.25rem 0 0">${escapeHtml(t(settings, lang, "nav.shop") || "Shop")}</h2>\n${list(products.map((p) => item(productPath(p), textOf(p.name, lang) || productPath(p))))}` : "",
    navCats.length ? `    <h2 style="font-size:1.25rem;margin:1.25rem 0 0">${escapeHtml(t(settings, lang, "nav.categories") || "Categories")}</h2>\n${list(navCats.map((c) => item(`/category/${encodeURIComponent(c.slug)}`, textOf(c.name, lang) || c.slug)))}` : "",
    "  </main>",
    '  <footer style="margin-top:2rem">',
    `    <nav aria-label="${escapeHtml(t(settings, lang, "footer.legal") || "Legal")}">`,
    navList,
    item("/privacy", t(settings, lang, "footer.privacy") || "Privacy policy"),
    item("/terms", t(settings, lang, "footer.terms") || "Terms & conditions"),
    item("/imprint", t(settings, lang, "footer.imprint") || "Legal notice"),
    item("/withdrawal", t(settings, lang, "footer.withdrawalPolicy") || "Withdrawal policy"),
    item("/shipping", t(settings, lang, "footer.shippingPayment") || "Shipping & payment"),
    item("/sitemap", t(settings, lang, "footer.sitemapShort") || "Sitemap"),
    "      </ul>",
    "    </nav>",
    socials.length || email
      ? `    <ul style="display:flex;flex-wrap:wrap;gap:0.5rem 1.25rem;list-style:none;margin:0.75rem 0 0;padding:0">${[
        ...socials.map(({ url, label }) => `        <li><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a></li>`),
        ...(email ? [`        <li><a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></li>`] : []),
      ].join("\n")}</ul>`
      : "",
    "  </footer>",
    "</div>",
  ].filter(Boolean).join("\n");
}

// The categories (and, on the homepage and category pages, the products) behind
// buildFallback. A failure here only costs the links, never the page: the navigation is
// built from whatever loaded.
async function fallbackFor(page, settings, lang, explicit, generation) {
  if (page.status !== 200 || page.noindex || page.redirectTo) return "";
  let categories = [];
  let products = [];
  try {
    categories = await loadCategories(generation);
    const extra = await photoFilter();
    if (page.path === "/") {
      products = await cached("fallback-home", generation, () =>
        Product.find({ is_active: { $ne: false }, ...extra }).select("id slug name").sort({ id: -1 }).limit(12).lean());
    } else {
      const match = /^\/category\/([^/]+)/.exec(page.path || "");
      const category = match ? findCategory(categories, decoded(match[1])) : null;
      if (category) {
        // The category page lists its sub-categories' products too (pages/CategoryPage.jsx)
        const slugs = [category.slug, ...categories
          .filter((c) => c.slug && category.id != null && c.parent_id === category.id)
          .map((c) => c.slug)];
        products = await cached(`fallback-category:${slugs.join(",")}`, generation, () =>
          Product.find({
            is_active: { $ne: false },
            ...extra,
            $or: [
              { category: { $in: slugs } },
              { tags: { $in: slugs.map((slug) => `category-request:${slug}`) } },
            ],
          }).select("id slug name").sort({ id: 1 }).limit(24).lean());
      }
    }
  } catch {
    products = [];
  }
  try {
    return buildFallback({ settings, lang, explicit, page, categories, products });
  } catch {
    return "";
  }
}

function render(html, head, lang, fallback = "") {
  let out = html
    // Remove static SPA head SEO tags before injecting page-specific SSR tags (avoid duplicates)
    .replace(/\s*<meta\s+name="(?:robots|twitter:[^"]+)"[^>]*>/gi, "")
    .replace(/\s*<meta\s+property="og:[^"]+"[^>]*>/gi, "")
    .replace(/\s*<link\s+rel="(?:canonical|alternate)"[^>]*>/gi, "")
    .replace(/\s*<script\s+type="application\/ld\+json"[^>]*id="seo-jsonld"[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<html\b[^>]*>/i, `<html lang="${lang}" dir="${LANGUAGES[lang].dir}">`)
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtml(head.title)}</title>`);
  const description = `<meta name="description" content="${escapeHtml(head.description)}" />`;
  out = /<meta\s+name="description"[^>]*>/i.test(out)
    ? out.replace(/<meta\s+name="description"[^>]*>/i, () => description)
    : out.replace(/<\/head>/i, () => `    ${description}\n  </head>`);
  out = out.replace(/<\/head>/i, () => `    ${head.tags.join("\n    ")}\n  </head>`);
  if (fallback) out = out.replace(/<div id="root">/, () => `<div id="root">${fallback}`);
  return out;
}

// ---------------------------------------------------------------- the route

const PAGE_TTL = 5 * 60 * 1000;
const PAGE_MAX = 400;
const pages = new Map(); // key -> { status, body, vary, at }

async function servePage(req, res, next) {
  const html = indexHtml();
  if (!html || FILE.test(req.path)) return next(); // no build here, or a file: the 404 handler answers
  const alias = ALIASES[req.path.replace(/\/+$/, "").toLowerCase()];
  if (alias) {
    const query = req.originalUrl.indexOf("?");
    const [target, hash = ""] = alias.split("#");
    return res.redirect(301, `${target}${query === -1 ? "" : req.originalUrl.slice(query)}${hash ? `#${hash}` : ""}`);
  }
  // One address per page: a trailing slash moves to the address without it
  if (req.path.length > 1 && req.path.endsWith("/")) {
    const query = req.originalUrl.indexOf("?");
    return res.redirect(301, `${req.path.replace(/\/+$/, "")}${query === -1 ? "" : req.originalUrl.slice(query)}`);
  }
  res.set("Content-Type", "text/html; charset=utf-8");
  res.set("Cache-Control", "no-cache");
  if (PRIVATE.test(req.path)) {
    res.set("X-Robots-Tag", "noindex, nofollow"); // header stays even while the app takes over
    return res.send(html);
  }

  try {
    const generation = await cache.generation();
    const settings = await cached("settings", generation, readSettings);
    // Maintenance mode (Admin > Settings > Advanced): shoppers see a notice, admins the
    // store; search engines are told to come back rather than to index the notice
    if (settings.advanced?.maintenance === true) {
      res.set("Retry-After", "3600");
      return res.status(503).send(html);
    }
    const { lang, explicit, languages } = pageLanguage(req, settings);
    const key = [generation, lang, explicit, req.path, req.query.page || "", typeof req.query.category === "string" ? req.query.category : ""].join("|");
    let hit = pages.get(key);
    if (!hit || hit.html !== html || Date.now() - hit.at > PAGE_TTL) {
      const base = siteUrl(req);
      const page = await describePage(req, settings, lang, base, generation);
      // Another name of a product or category (wrong slug, numeric id): moved for good,
      // the query (?lang=, ?page=…) stays as it was
      if (page.redirectTo) {
        const query = req.originalUrl.indexOf("?");
        return res.redirect(301, `${page.redirectTo}${query === -1 ? "" : req.originalUrl.slice(query)}`);
      }
      const head = headFor(page, { settings, lang, languages, explicit, base });
      const fallback = await fallbackFor(page, settings, lang, explicit, generation);
      hit = { status: page.status, body: render(html, head, lang, fallback), html, at: Date.now() };
      if (pages.size >= PAGE_MAX) pages.delete(pages.keys().next().value);
      pages.set(key, hit);
    }
    if (!explicit) res.set("Vary", "Accept-Language");
    res.status(hit.status).send(hit.body);
  } catch (err) {
    // Never a broken page: the plain index.html (the app sets its own head)
    console.warn(`Page head for ${req.path} could not be made: ${err.message}`);
    res.send(html);
  }
}

module.exports = { servePage, describePage, headFor, render, buildFallback, fallbackFor, canonicalPath, pageLanguage, ALIASES };
