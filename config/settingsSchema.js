// Every store option the dashboard can change (Admin > Appearance), with its type,
// limits and default. controllers/settingsController.js validates against it, and the
// admin GET returns it so the dashboard knows the defaults.
//
// To add an option: add it here, add the same key to src/settings/schema.js in the
// frontend (form + default), then read it with useSiteSettings() where it applies.
const { SUPPORTED_CURRENCIES, DEFAULT_CURRENCY } = require("./currency");

const LANGS = ["en", "de", "ar", "fr", "es"];

const f = {
  color: (d) => ({ type: "color", default: d }),
  colorOpt: () => ({ type: "colorOpt", default: "" }), // "" = automatic
  text: (d = "", max = 200, pattern = null, patternMessage = "") => ({ type: "text", default: d, max, pattern, patternMessage }),
  loc: (max = 200) => ({ type: "localized", default: {}, max }),
  int: (min, max, d) => ({ type: "int", min, max, default: d }),
  bool: (d) => ({ type: "bool", default: d }),
  oneOf: (options, d) => ({ type: "oneOf", options, default: d }),
  image: () => ({ type: "image", default: "" }),
  url: () => ({ type: "url", default: "" }), // https://… only
  email: () => ({ type: "email", default: "" }),
  // Kept on the server: never in GET /api/settings, masked in the dashboard
  secret: (pattern, patternMessage) => ({ type: "secret", default: "", pattern, patternMessage }),
  font: (d) => ({ type: "font", default: d }),
  links: (max) => ({ type: "links", max, default: [] }), // [{ label: { en, … }, url: "/x" | "https://…" }]
  sections: (ids) => ({ type: "sections", ids, default: ids.map((id) => ({ id, enabled: true })) }),
  multi: (options, d) => ({ type: "multi", options, default: d }),
};

const SCHEMA = {
  theme: {
    primary: f.color("#4e0d6c"),
    secondary: f.color("#111a2e"),
    accent: f.color("#8ac926"),
    background: f.color("#f6f7fb"),
    textColor: f.color("#0f172a"),
    saleColor: f.color("#e11d48"),
    headerBg: f.colorOpt(),
    footerBg: f.colorOpt(),
    font: f.font("Plus Jakarta Sans"),
    headingFont: f.font(""),
    fontScale: f.int(80, 130, 100),
    roundness: f.oneOf(["sharp", "default", "round"], "default"),
    buttonShape: f.oneOf(["default", "pill", "square"], "default"),
    containerWidth: f.oneOf(["narrow", "default", "wide", "full"], "default"),
    shadow: f.oneOf(["none", "soft", "default", "strong"], "default"),
    reduceMotion: f.bool(false),
  },
  branding: {
    siteName: f.text("", 60),
    logo: f.image(),
    logoHeight: f.int(20, 120, 40),
    showName: f.bool(true),
    favicon: f.image(),
  },
  store: {
    tagline: f.loc(120),
    email: f.email(),
    phone: f.text("", 40),
    whatsapp: f.text("", 20),
    address: f.text("", 200),
    mapUrl: f.url(),
    promoCode: f.text("", 30),
  },
  header: {
    sticky: f.bool(true),
    showPromoBar: f.bool(true),
    showNav: f.bool(true),
    navLinks: f.links(10),
    showCategoriesButton: f.bool(true),
    showSearch: f.bool(true),
    showLanguage: f.bool(true),
    showCurrency: f.bool(true),
    showAccount: f.bool(true),
    showWishlist: f.bool(true),
    showCartTotal: f.bool(true),
    showTagline: f.bool(true),
  },
  home: {
    sections: f.sections(["categories", "banner", "flashDeals", "products", "trust"]),
    productsEyebrow: f.loc(60),
    productsTitle: f.loc(80),
  },
  product: {
    perPage: f.int(8, 60, 20),
    gridColumns: f.oneOf(["auto", "3", "4", "5", "6"], "auto"),
    gridColumnsPhone: f.oneOf(["1", "2"], "2"),
    cardImageFit: f.oneOf(["cover", "contain"], "cover"),
    cardRatio: f.oneOf(["square", "portrait", "landscape"], "square"),
    cardShowBrand: f.bool(true),
    cardShowRating: f.bool(true),
    cardShowDiscount: f.bool(true),
    cardShowWishlist: f.bool(true),
    cardShowQuickView: f.bool(true),
    cardShowAddToCart: f.bool(true),
    cardHoverPhoto: f.bool(true),
    pageShowSku: f.bool(true),
    pageShowStock: f.bool(true),
    pageShowRewards: f.bool(true),
    pageShowDelivery: f.bool(true),
    deliveryMin: f.int(0, 90, 7),
    deliveryMax: f.int(0, 120, 21),
    pageShowShare: f.bool(true),
    pageShowTrust: f.bool(true),
    pageShowRelated: f.bool(true),
  },
  footer: {
    about: f.loc(400),
    copyright: f.loc(150),
    showNewsletter: f.bool(true),
    showShopLinks: f.bool(true),
    showCareLinks: f.bool(true),
    showCompanyLinks: f.bool(true),
    linksTitle: f.loc(40),
    links: f.links(12),
    showPayments: f.bool(true),
    showSocial: f.bool(true),
  },
  social: {
    facebook: f.url(), instagram: f.url(), tiktok: f.url(), x: f.url(), youtube: f.url(),
    linkedin: f.url(), pinterest: f.url(), telegram: f.url(), snapchat: f.url(),
  },
  seo: {
    title: f.loc(70),
    description: f.loc(170),
    ogImage: f.image(),
    noindex: f.bool(false),
  },
  // Sign-in options (Login / Register pages). googleClientId: OAuth client ID from
  // Google Cloud Console > APIs & Services > Credentials (type "Web application").
  auth: {
    googleLogin: f.bool(false),
    googleClientId: f.text("", 200, /^([\w-]+\.apps\.googleusercontent\.com)?$/, "must look like 1234-abc.apps.googleusercontent.com"),
    // Facebook: developers.facebook.com > My Apps > (app) > App settings > Basic
    facebookLogin: f.bool(false),
    facebookAppId: f.text("", 20, /^(\d{5,20})?$/, "must be the numeric App ID"),
    facebookAppSecret: f.secret(/^([a-f0-9]{32})?$/i, "must be the 32-character App Secret"),
    allowRegistration: f.bool(true),
  },
  // Outside services (Admin > Sign-in & services)
  integrations: {
    deeplApiKey: f.secret(/^([\w-]{20,60}(:fx)?)?$/, "must be a DeepL API key (like 1234…-abcd:fx)"),
  },
  advanced: {
    maintenance: f.bool(false),
    maintenanceMessage: f.loc(300),
  },
  // The store's main language and currency, and which ones shoppers can switch to
  // (Admin > Currency & language). Prices stay stored in BASE_CURRENCY (config/currency.js);
  // the currencies are shown with daily exchange rates.
  localization: {
    defaultLanguage: f.oneOf(LANGS, "en"),
    languages: f.multi(LANGS, LANGS),
    // New visitors get their browser's language when the store offers it (else the main one)
    detectLanguage: f.bool(true),
    defaultCurrency: f.oneOf(SUPPORTED_CURRENCIES, DEFAULT_CURRENCY),
    currencies: f.multi(SUPPORTED_CURRENCIES, SUPPORTED_CURRENCIES),
  },
};

const defaultsOf = (section) => Object.fromEntries(Object.entries(SCHEMA[section]).map(([k, spec]) => [k, structuredClone(spec.default)]));
const DEFAULTS = Object.fromEntries(Object.keys(SCHEMA).map((s) => [s, defaultsOf(s)]));

module.exports = { SCHEMA, DEFAULTS, LANGS };
