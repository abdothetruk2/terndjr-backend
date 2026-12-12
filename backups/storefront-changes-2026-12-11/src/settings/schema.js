// Store options (Admin > Appearance): types, limits and defaults.
// Same keys as Trend-jr-back/config/settingsSchema.js (the server validates with that one).
//
// To add an option:
//   1. add it to SCHEMA here and in the backend file,
//   2. list it in a FORM group below (it then gets a control in the dashboard),
//   3. add its label to src/locales/<lang>/admin.json under builder.<section>.<key>,
//   4. read it in the component: const { settings } = useSiteSettings(); settings.<section>.<key>

const LANGS = ['en', 'de', 'ar', 'fr', 'es'];
// The display currencies the server supports (its SUPPORTED_CURRENCIES; the dashboard reads
// the server's list from the admin settings answer)
export const CURRENCIES = ['EUR', 'USD', 'GBP', 'EGP', 'SAR', 'AED', 'KWD', 'QAR', 'CHF', 'TRY', 'CAD', 'AUD', 'XOF', 'XAF'];
// The store's Facebook page (footer icon and "follow us" links until another one is saved)
export const FACEBOOK_PAGE = 'https://www.facebook.com/profile.php?id=61596505505412';

const f = {
  color: (d) => ({ type: 'color', default: d }),
  colorOpt: () => ({ type: 'colorOpt', default: '' }),
  text: (d = '', max = 200) => ({ type: 'text', default: d, max }),
  loc: (max = 200, multiline = false) => ({ type: 'localized', default: {}, max, multiline }),
  int: (min, max, d, unit = '', step = 1) => ({ type: 'int', min, max, default: d, unit, step }),
  bool: (d) => ({ type: 'bool', default: d }),
  oneOf: (options, d) => ({ type: 'oneOf', options, default: d }),
  image: () => ({ type: 'image', default: '' }),
  url: () => ({ type: 'url', default: '' }),
  email: () => ({ type: 'email', default: '' }),
  secret: () => ({ type: 'secret', default: '' }), // stays on the server; shown masked
  font: (d) => ({ type: 'font', default: d }),
  links: (max) => ({ type: 'links', max, default: [] }),
  sections: (ids) => ({ type: 'sections', ids, default: ids.map((id) => ({ id, enabled: true })) }),
  multi: (options, d) => ({ type: 'multi', options, default: d }),
};

export const SCHEMA = {
  theme: {
    primary: f.color('#4e0d6c'),
    secondary: f.color('#111a2e'),
    accent: f.color('#8ac926'),
    background: f.color('#f6f7fb'),
    textColor: f.color('#0f172a'),
    saleColor: f.color('#e11d48'),
    headerBg: f.colorOpt(),
    footerBg: f.colorOpt(),
    font: f.font('Plus Jakarta Sans'),
    headingFont: f.font(''),
    fontScale: f.int(80, 130, 100, '%'),
    roundness: f.oneOf(['sharp', 'default', 'round'], 'default'),
    buttonShape: f.oneOf(['default', 'pill', 'square'], 'default'),
    containerWidth: f.oneOf(['narrow', 'default', 'wide', 'full'], 'default'),
    shadow: f.oneOf(['none', 'soft', 'default', 'strong'], 'default'),
    reduceMotion: f.bool(false),
  },
  branding: {
    siteName: f.text('', 60),
    logo: f.image(),
    logoHeight: f.int(20, 120, 40, 'px'),
    showName: f.bool(true),
    favicon: f.image(),
  },
  store: {
    tagline: f.loc(120),
    email: f.email(),
    phone: f.text('', 40),
    whatsapp: f.text('', 20),
    address: f.text('', 200),
    mapUrl: f.url(),
    promoCode: f.text('', 30),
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
    sections: f.sections(['categories', 'banner', 'flashDeals', 'products', 'trust']),
    productsEyebrow: f.loc(60),
    productsTitle: f.loc(80),
  },
  product: {
    perPage: f.int(8, 60, 20),
    gridColumns: f.oneOf(['auto', '3', '4', '5', '6'], 'auto'),
    gridColumnsPhone: f.oneOf(['1', '2'], '2'),
    hideWithoutImage: f.bool(false), // the server leaves these products out of store lists
    searchGoogleLink: f.bool(false), // ProductGrid: Google button when a search finds nothing
    cardImageFit: f.oneOf(['cover', 'contain'], 'cover'),
    cardRatio: f.oneOf(['square', 'portrait', 'landscape'], 'square'),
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
    deliveryMin: f.int(0, 90, 7, 'd'),
    deliveryMax: f.int(0, 120, 21, 'd'),
    pageShowShare: f.bool(true),
    pageShowTrust: f.bool(true),
    pageShowRelated: f.bool(true),
    // "This is a gift" switch and its hint line; their texts are store texts (gift.toggle,
    // gift.toggleHint). Edited in the Products tab's own gift panel (GiftOptionEditor), not a FORM group.
    giftOption: f.bool(true),
    giftShowHint: f.bool(true),
  },
  footer: {
    about: f.loc(400, true),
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
    description: f.loc(170, true),
    ogImage: f.image(),
    noindex: f.bool(false),
  },
  // Sign-in options (Login / Register pages)
  auth: {
    googleLogin: f.bool(false),
    googleClientId: f.text('', 200),
    facebookLogin: f.bool(false),
    facebookAppId: f.text('', 20),
    facebookAppSecret: f.secret(),
    allowRegistration: f.bool(true),
  },
  // Outside services (Admin > Sign-in & services)
  integrations: {
    deeplApiKey: f.secret(),
    // Google search by a product's name in the product form (Serper.dev or SerpApi)
    googleSearchProvider: f.oneOf(['serper', 'serpapi'], 'serper'),
    googleSearchKey: f.secret(),
    // Google AdSense (store pages only; the publisher ID is public by design)
    adsense: f.bool(false),
    adsenseClient: f.text('', 30),
    // Shopify product import (utils/shopify.js): shop domain + Admin API access token
    shopifyStore: f.text('', 100),
    shopifyApiKey: f.secret(),
    // Apify (backend utils/apify.js): the owner's Apify account, for pages the server can't read itself
    apifyToken: f.secret(),
  },
  // Checkout payment methods (Admin > Payments). Not in the public settings: the storefront
  // reads GET /api/payments/options.
  payments: {
    cod: f.bool(true),
    bankTransfer: f.bool(false),
    bankHolder: f.text('', 100),
    bankIban: f.text('', 42),
    bankBic: f.text('', 11),
    bankName: f.text('', 100),
    bankDays: f.int(1, 30, 7),
    stripe: f.bool(false),
    stripeSecretKey: f.secret(),
    stripeWebhookSecret: f.secret(),
    paypal: f.bool(false),
    paypalMode: f.oneOf(['sandbox', 'live'], 'sandbox'),
    // Sandbox and Live are separate PayPal apps: both key pairs can be saved, paypalMode picks one
    paypalSandboxClientId: f.text('', 120),
    paypalSandboxClientSecret: f.secret(),
    paypalLiveClientId: f.text('', 120),
    paypalLiveClientSecret: f.secret(),
    mollie: f.bool(false),
    mollieApiKey: f.secret(),
    holdMinutes: f.int(0, 10080, 60),
  },
  // Outgoing order emails (Admin > Sign-in & services > Email). Not in the public settings.
  // provider '' = MAIL_PROVIDER from the server's .env (else off).
  mail: {
    provider: f.oneOf(['', 'off', 'smtp', 'brevo', 'resend', 'postmark', 'mailgun', 'sendgrid'], ''),
    from: f.email(),
    fromName: f.text('', 100),
    replyTo: f.email(),
    notify: f.email(),
    smtpHost: f.text('', 200),
    smtpPort: f.int(1, 65535, 465),
    smtpUser: f.text('', 200),
    smtpPass: f.secret(),
    apiKey: f.secret(),
    mailgunDomain: f.text('', 200),
    mailgunRegion: f.oneOf(['eu', 'us'], 'eu'),
  },
  // The seller's legal details for the imprint, privacy, terms and withdrawal pages.
  // Address, email and phone come from `store`.
  legal: {
    companyName: f.text('', 120),
    representative: f.text('', 120),
    registerCourt: f.text('', 120),
    registerNumber: f.text('', 60),
    vatId: f.text('', 20),
    smallBusiness: f.bool(false),
    contentResponsible: f.text('', 200),
    hostingProvider: f.text('', 300),
    supervisoryAuthority: f.text('', 300),
    updated: f.text('', 10),
  },
  advanced: {
    maintenance: f.bool(false),
    maintenanceMessage: f.loc(300, true),
  },
  // The store's main language and currency, and which ones shoppers can pick
  // (Admin > Currency & language). Prices stay stored in EUR.
  localization: {
    defaultLanguage: f.oneOf(LANGS, 'en'),
    languages: f.multi(LANGS, LANGS),
    detectLanguage: f.bool(true),
    defaultCurrency: f.oneOf(CURRENCIES, 'EUR'),
    currencies: f.multi(CURRENCIES, CURRENCIES),
  },
};

const defaultsOf = (section) => Object.fromEntries(Object.entries(SCHEMA[section]).map(([k, spec]) => [k, structuredClone(spec.default)]));

export const DEFAULT_SETTINGS = {
  ...Object.fromEntries(Object.keys(SCHEMA).map((s) => [s, defaultsOf(s)])),
  // Size per device (Admin > Appearance > Banner): phone <640px, tablet 640-1023,
  // laptop 1024-1279, desktop 1280+. Heights px, widths % of the page content.
  banner: { mode: 'default', heightDesktop: 300, heightLaptop: 275, heightTablet: 215, heightMobile: 340, widthDesktop: 100, widthLaptop: 100, widthTablet: 100, widthMobile: 100, autoplay: true, interval: 6, slides: [] },
  customCode: { enabled: true, css: '', head: '', body: '' },
  // { [lang]: { 'about.title': '…' } }: replaces store texts (Admin > Appearance > Texts)
  texts: {},
  plugins: {},
};

// Dashboard form: tabs -> groups -> fields. Tabs with `custom` have hand-made editors
// (AdminAppearancePage); `groups` are drawn from SCHEMA automatically.
export const FORM = [
  { key: 'theme', custom: true, groups: [
    { key: 'moreStyle', section: 'theme', fields: ['textColor', 'saleColor', 'headerBg', 'footerBg', 'buttonShape', 'containerWidth', 'shadow', 'reduceMotion'] },
  ] },
  { key: 'branding', custom: true },
  { key: 'banner', custom: true },
  { key: 'layout', groups: [
    { key: 'header', section: 'header', fields: ['sticky', 'showPromoBar', 'showNav', 'navLinks', 'showCategoriesButton', 'showSearch', 'showLanguage', 'showCurrency', 'showAccount', 'showWishlist', 'showCartTotal', 'showTagline'] },
    { key: 'home', section: 'home', fields: ['sections', 'productsEyebrow', 'productsTitle'] },
  ] },
  { key: 'products', groups: [
    { key: 'grid', section: 'product', fields: ['perPage', 'gridColumns', 'gridColumnsPhone', 'hideWithoutImage', 'searchGoogleLink'] },
    { key: 'card', section: 'product', fields: ['cardImageFit', 'cardRatio', 'cardShowBrand', 'cardShowRating', 'cardShowDiscount', 'cardShowWishlist', 'cardShowQuickView', 'cardShowAddToCart', 'cardHoverPhoto'] },
    { key: 'page', section: 'product', fields: ['pageShowSku', 'pageShowStock', 'pageShowRewards', 'pageShowDelivery', 'deliveryMin', 'deliveryMax', 'pageShowShare', 'pageShowTrust', 'pageShowRelated'] },
  ] },
  { key: 'footer', groups: [
    { key: 'footer', section: 'footer', fields: ['about', 'copyright', 'showNewsletter', 'showShopLinks', 'showCareLinks', 'showCompanyLinks', 'linksTitle', 'links', 'showPayments', 'showSocial'] },
    { key: 'social', section: 'social', fields: ['facebook', 'instagram', 'tiktok', 'x', 'youtube', 'linkedin', 'pinterest', 'telegram', 'snapchat'] },
  ] },
  { key: 'info', groups: [
    { key: 'store', section: 'store', fields: ['tagline', 'email', 'phone', 'whatsapp', 'address', 'mapUrl', 'promoCode'] },
    { key: 'legal', section: 'legal', fields: ['companyName', 'representative', 'registerCourt', 'registerNumber', 'vatId', 'smallBusiness', 'contentResponsible', 'hostingProvider', 'supervisoryAuthority', 'updated'] },
    { key: 'seo', section: 'seo', fields: ['title', 'description', 'ogImage', 'noindex'] },
  ] },
  { key: 'texts', custom: true },
  { key: 'advanced', groups: [
    { key: 'advanced', section: 'advanced', fields: ['maintenance', 'maintenanceMessage'] },
  ] },
  { key: 'customCode', custom: true },
];

// Sections with their own dashboard page (Admin > Sign-in & services, Admin > Currency & language,
// Admin > Payments)
export const SERVICE_SECTIONS = ['auth', 'integrations', 'localization', 'payments', 'mail'];

// Every section the Appearance page edits and saves
export const EDITABLE_SECTIONS = [...Object.keys(SCHEMA).filter((s) => !SERVICE_SECTIONS.includes(s)), 'banner', 'customCode', 'texts'];
