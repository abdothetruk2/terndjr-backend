// Every store option the dashboard can change (Admin > Appearance), with its type,
// limits and default. controllers/settingsController.js validates against it, and the
// admin GET returns it so the dashboard knows the defaults.
//
// To add an option: add it here, add the same key to src/settings/schema.js in the
// frontend (form + default), then read it with useSiteSettings() where it applies.
const { SUPPORTED_CURRENCIES, DEFAULT_CURRENCY } = require("./currency");

const LANGS = ["en", "de", "ar", "fr", "es"];

// The store's own Facebook page: shown in the footer until another one is saved
const FACEBOOK_PAGE = "https://www.facebook.com/profile.php?id=61596505505412";
// Bank details for "bank transfer" (spaces allowed, checked in settingsController too)
const IBAN = /^([A-Z]{2}\d{2}[A-Z0-9 ]{11,40})?$/;
const BIC = /^([A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?)?$/;
// PayPal Client IDs and Secrets: about 80 letters, digits, "-" and "_"
const PAYPAL_KEY = /^([\w-]{20,120})?$/;
// A server or domain name (or IPv4 address), e.g. smtp.hostinger.com
const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*)?$/i;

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
  multi: (options, d, allowEmpty = false) => ({ type: "multi", options, default: d, allowEmpty }),
  // [{ product: <public product id>, minOrder: <euros> }], sorted by minOrder
  giftList: (max) => ({ type: "giftList", max, default: [] }),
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
    sections: f.sections(["banner", "trust", "categories", "bestSellers", "bogo", "newArrivals", "products", "flashDeals", "promoGift", "teaser"]),
    categoryDisplayMode: f.oneOf(["photo_filter", "photo_links", "filter_bar"], "photo_filter"),
    productsTitle: f.loc(80),
    autoSlideSections: f.multi(["bestSellers", "newArrivals", "products", "bogo", "flashDeals"], ["bestSellers"], true),
    sliderInterval: f.int(2, 15, 4),
  },
  product: {
    perPage: f.int(8, 60, 20),
    shopCategoryFilterStyle: f.oneOf(["photo_circles", "classic"], "photo_circles"),
    gridColumns: f.oneOf(["auto", "3", "4", "5", "6"], "auto"),
    gridColumnsPhone: f.oneOf(["1", "2"], "2"),
    // Products without a main photo are left out of store lists (utils/storeVisibility.js)
    hideWithoutImage: f.bool(false),
    // On the search page, when nothing is found: a button that searches Google for the same words
    searchGoogleLink: f.bool(false),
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
    deliveryMin: f.int(0, 90, 2),
    deliveryMax: f.int(0, 120, 4),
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
    facebook: { ...f.url(), default: FACEBOOK_PAGE }, instagram: f.url(), tiktok: f.url(), x: f.url(), youtube: f.url(),
    linkedin: f.url(), pinterest: f.url(), telegram: f.url(), snapchat: f.url(),
  },
  seo: {
    title: f.loc(70),
    description: f.loc(300),
    ogImage: f.image(),
    noindex: f.bool(false),
    googleSiteVerification: f.text("", 120, /^([A-Za-z0-9_-]{10,120})?$/, "must be a Google Search Console verification token"),
  },
  // XML Sitemap & Google Search Console options (Admin > Sitemap & SEO)
  sitemap: {
    includeImages: f.bool(true),
    includeVideos: f.bool(true),
    includeHreflang: f.bool(true),
    includeOutOfStock: f.bool(true),
    includeCategories: f.bool(true),
    includeStaticPages: f.bool(true),
    defaultChangefreq: f.oneOf(["always", "hourly", "daily", "weekly", "monthly", "yearly", "never"], "daily"),
    homePriority: f.oneOf(["1.0", "0.9", "0.8", "0.7", "0.5"], "1.0"),
    categoryPriority: f.oneOf(["1.0", "0.9", "0.8", "0.7", "0.6", "0.5"], "0.8"),
    productPriority: f.oneOf(["1.0", "0.9", "0.8", "0.7", "0.6", "0.5"], "0.7"),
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
    // Google search by a product's name in the product form ("Find photos on Google", "Find the
    // product on Google"). Google's own search API takes no new customers, so a search service
    // delivers Google's results (utils/googleSearch.js). Empty key: .env (SERPER_API_KEY,
    // SERPAPI_API_KEY); without any key the product form opens Google in a new tab instead.
    googleSearchProvider: f.oneOf(["serper", "serpapi"], "serper"),
    googleSearchKey: f.secret(/^([\w-]{20,100})?$/, "must be the API key of the search service (Serper.dev or SerpApi)"),
    // Google AdSense: the publisher ID is public by design (it is in every ad request).
    // The site code loads on store pages only, never in the dashboard.
    adsense: f.bool(false),
    adsenseClient: f.text("", 30, /^(ca-pub-\d{10,20})?$/, "must look like ca-pub-1234567890123456"),
    // Shopify product import ("Fill from a product page", utils/shopify.js): the shop's
    // Admin API access token (a custom app with read_products) and its domain — the token
    // alone cannot name the shop. Without them the public /products/<handle>.js endpoint
    // is used instead. Empty fields: .env (SHOPIFY_STORE, SHOPIFY_API_KEY).
    shopifyStore: f.text("", 100, HOST, "must be a shop domain like your-shop.myshopify.com"),
    shopifyApiKey: f.secret(/^([\w-]{10,120})?$/, "must be a Shopify Admin API access token (like shpat_…)"),
    // Apify (utils/apify.js): the owner's Apify account runs ready-made scrapers for pages this
    // server can't read itself (planned: supplier Facebook posts). Empty: .env APIFY_TOKEN.
    apifyToken: f.secret(/^([\w-]{20,120})?$/, "must be an Apify API token (like apify_api_…)"),
  },
  // Checkout payment methods (Admin > Payments). Provider keys are secrets: they stay on the
  // server. An empty key field falls back to .env (STRIPE_SECRET_KEY, PAYPAL_LIVE_CLIENT_ID, …).
  payments: {
    cod: f.bool(true), // cash on delivery
    // Bank transfer in advance ("Vorkasse"): the order page shows these details
    bankTransfer: f.bool(false),
    bankHolder: f.text("", 100),
    bankIban: f.text("", 42, IBAN, "must be an IBAN like DE89 3704 0044 0532 0130 00"),
    bankBic: f.text("", 11, BIC, "must be a BIC like COBADEFFXXX"),
    bankName: f.text("", 100),
    bankDays: f.int(1, 30, 7), // days the customer has to pay
    // Stripe: cards, Apple Pay, Google Pay, SEPA Direct Debit, Klarna, iDEAL, Bancontact, EPS,
    // Przelewy24… (whatever is turned on in the Stripe dashboard)
    stripe: f.bool(false),
    stripeSecretKey: f.secret(/^((sk|rk)_(test|live)_\w{10,})?$/, "must be a Stripe secret key (sk_live_… or sk_test_…)"),
    stripeWebhookSecret: f.secret(/^(whsec_\w{10,})?$/, "must be a Stripe webhook signing secret (whsec_…)"),
    // PayPal Checkout (REST app from developer.paypal.com). Sandbox and Live are separate apps
    // with their own Client ID and Secret: both can be saved, paypalMode says which one
    // checkout uses (utils/payments/paypal.js).
    paypal: f.bool(false),
    paypalMode: f.oneOf(["sandbox", "live"], "sandbox"),
    paypalSandboxClientId: f.text("", 120, PAYPAL_KEY, "must be the Client ID of a PayPal Sandbox REST app"),
    paypalSandboxClientSecret: f.secret(PAYPAL_KEY, "must be the Secret of a PayPal Sandbox REST app"),
    paypalLiveClientId: f.text("", 120, PAYPAL_KEY, "must be the Client ID of a PayPal Live REST app"),
    paypalLiveClientSecret: f.secret(PAYPAL_KEY, "must be the Secret of a PayPal Live REST app"),
    // Mollie: cards, PayPal, SEPA, Klarna, iDEAL, Bancontact, EPS, Przelewy24, Trustly…
    mollie: f.bool(false),
    mollieApiKey: f.secret(/^((live|test)_\w{20,})?$/, "must be a Mollie API key (live_… or test_…)"),
    // An online-payment order nobody paid is cancelled (stock given back) this many
    // minutes after it was placed, once the provider confirms it wasn't paid. 0 = never.
    holdMinutes: f.int(0, 10080, 60),
  },
  // Outgoing email (Admin > Sign-in & services > Email): order receipt, contract confirmation
  // with the legal texts, withdrawal receipt, copies to the shop. Server only; empty fields
  // fall back to .env (utils/mail/config.js).
  mail: {
    provider: f.oneOf(["", "off", "smtp", "brevo", "resend", "postmark", "mailgun", "sendgrid"], ""), // "" = MAIL_PROVIDER from .env, else off
    from: f.email(), // sender address, e.g. shop@trend-gr.de (a domain the service may send for)
    fromName: f.text("", 100), // "" = the store name
    replyTo: f.email(), // "" = the store email
    notify: f.email(), // gets a copy of new orders and withdrawals ("" = the store email)
    smtpHost: f.text("", 200, HOST, "must be a server name like smtp.hostinger.com"),
    smtpPort: f.int(1, 65535, 465), // 465 = SSL/TLS, 587 = STARTTLS
    smtpUser: f.text("", 200),
    smtpPass: f.secret(),
    apiKey: f.secret(/^(\S{10,200})?$/, "must be the API key of the email service"),
    mailgunDomain: f.text("", 200, HOST, "must be a domain like mg.trend-gr.de"),
    mailgunRegion: f.oneOf(["eu", "us"], "eu"),
  },
  // The seller's legal details, shown on the imprint, privacy, terms and withdrawal pages
  // (Admin > Appearance > Store info). Address, email and phone come from `store`.
  legal: {
    companyName: f.text("", 120),
    representative: f.text("", 120),
    registerCourt: f.text("", 120),
    registerNumber: f.text("", 60),
    vatId: f.text("", 20, /^([A-Z]{2}[A-Z0-9+*.]{2,13})?$/, "must be a VAT ID like DE123456789"),
    smallBusiness: f.bool(false), // § 19 UStG: no VAT charged
    contentResponsible: f.text("", 200),
    hostingProvider: f.text("", 300),
    supervisoryAuthority: f.text("", 300),
    updated: f.text("", 10, /^(\d{4}-\d{2}-\d{2})?$/, "must be a date like 2026-12-03"),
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
  // Free gifts at checkout (Admin > Free gifts): store products the customer gets for free once
  // the products in the order cost at least the gift's amount (after a coupon). When several
  // are reached the customer chooses one. With no gift products (or none in stock) the old rule
  // applies: config/offers.js giftFrom, and the packing team picks the gift. utils/gifts.js.
  gifts: {
    enabled: f.bool(true),
    placement: f.oneOf(["checkout", "after_checkout"], "checkout"),
    items: f.giftList(12),
  },
};

const defaultsOf = (section) => Object.fromEntries(Object.entries(SCHEMA[section]).map(([k, spec]) => [k, structuredClone(spec.default)]));
const DEFAULTS = Object.fromEntries(Object.keys(SCHEMA).map((s) => [s, defaultsOf(s)]));

module.exports = { SCHEMA, DEFAULTS, LANGS };
