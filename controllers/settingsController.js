// Store appearance and plugin settings (Admin > Appearance, Admin > Plugins).
//
// GET  /api/settings                 public: theme, branding, banner, customCode, localization, plugins (no secrets, no payments, no mail)
// GET  /api/admin/settings           admin: the same + defaults
// PUT  /api/admin/settings           admin: { theme?, branding?, banner?, customCode?, localization?, … } (each section replaced)
// GET  /api/admin/plugins            admin: backend plugins with their state
// PUT  /api/admin/plugins/:name      admin: { enabled?, config? } (frontend-only plugins too)
const Setting = require("../modules/setting");
const baseHttpError = require("../utils/httpError");
const v = require("../utils/validate");
const plugins = require("../utils/plugins");
const events = require("../utils/events");
const mailConfig = require("../utils/mail/config");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });
const KEY = "site";
const LANGS = v.STORE_LANGUAGES || ["en", "de", "ar", "fr", "es"];

const { SCHEMA, DEFAULTS: SCHEMA_DEFAULTS } = require("../config/settingsSchema");
const { SUPPORTED_CURRENCIES, DEFAULT_CURRENCY } = require("../config/currency");

const DEFAULTS = Object.freeze({
  ...SCHEMA_DEFAULTS,
  banner: {
    mode: "default", // default | custom | hidden
    // Size per device: phone (<640px), tablet (640-1023), laptop (1024-1279), desktop (1280+).
    // Heights in px, widths in % of the page content (100 = full width).
    // Built-in banner: heightMobile is the phone total (text block + picture).
    heightDesktop: 300,
    heightLaptop: 275,
    heightTablet: 215,
    heightMobile: 260,
    widthDesktop: 100,
    widthLaptop: 100,
    widthTablet: 100,
    widthMobile: 100,
    autoplay: true,
    interval: 6,
    slides: [],
  },
  customCode: {
    enabled: true,
    css: "",
    head: "",
    body: "",
  },
  // Text overrides (Admin > Appearance > Texts): { [lang]: { "about.title": "…" } }
  // Any storefront text (src/locales/<lang>/common.json) can be replaced per language.
  texts: {},
  // Live Visual Editor overrides, custom blocks, and real-time jQuery/React/JS scripts
  visualEditor: { enabled: true, overrides: {}, blocks: [], scripts: [], customCss: "" },
});

const COLOR = /^#[0-9a-f]{6}$/i;
const FONT = /^[A-Za-z0-9 ]{2,40}$/;
const IMAGE = /^(https?:\/\/\S+|\/?(media|uploads)\/[\w\-./]+)?$/i;
const SECRET_MASK = "••••••"; // what the dashboard sees instead of a saved secret
const PLUGIN_SECTION = /^plugin:[a-z0-9][a-z0-9-]{0,48}:[\w-]{1,40}$/;
const TEXT_KEY = /^[A-Za-z0-9_][\w.-]{0,119}$/;
const LINK = /^(\/(?!\/)\S*|https?:\/\/\S+|mailto:\S+|tel:[+\d\s-]+)$/i;

function color(value, field, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string" || !COLOR.test(value.trim())) throw httpError(400, `${field} must be a color like #4e0d6c`);
  return value.trim().toLowerCase();
}
function int(value, field, min, max, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return v.number(value, field, { min, max, integer: true });
}
function image(value, field) {
  const text = v.text(value ?? "", field, { max: 1000, allowEmpty: true }) ?? "";
  if (!IMAGE.test(text)) throw httpError(400, `${field} must be an http(s) URL or a media/ or uploads/ path`);
  return text;
}
function localizedShort(value, field, max) {
  if (value === undefined || value === null || value === "") return {};
  if (typeof value === "string") value = { en: value };
  if (!v.isPlainObject(value)) throw httpError(400, `${field} must be text per language`);
  const out = {};
  for (const lang of LANGS) {
    const text = v.text(value[lang] ?? "", `${field}.${lang}`, { max, allowEmpty: true });
    if (text) out[lang] = text;
  }
  return out;
}

// One value checked against its schema entry (config/settingsSchema.js)
function cleanValue(spec, value, field) {
  if (value === undefined) return structuredClone(spec.default);
  switch (spec.type) {
    case "color": return color(value, field, spec.default);
    case "colorOpt": return value === "" || value === null ? "" : color(value, field, "");
    case "text": {
      const text = v.text(value ?? "", field, { max: spec.max, allowEmpty: true }) ?? "";
      if (spec.pattern && !spec.pattern.test(text)) throw httpError(400, `${field} ${spec.patternMessage || "is not valid"}`);
      return text;
    }
    case "localized": return localizedShort(value, field, spec.max);
    case "int": return int(value, field, spec.min, spec.max, spec.default);
    case "bool": return value === null ? spec.default : v.boolean(value, field);
    case "oneOf": return v.oneOf(value === null || value === "" ? spec.default : String(value), field, spec.options);
    case "image": return image(value, field);
    case "url": {
      const text = v.text(value ?? "", field, { max: 500, allowEmpty: true }) ?? "";
      if (text && !/^https?:\/\/\S+$/i.test(text)) throw httpError(400, `${field} must start with http:// or https://`);
      return text;
    }
    case "secret": {
      if (value === SECRET_MASK) return SECRET_MASK; // unchanged: saveSettings keeps the saved one
      const text = v.text(value ?? "", field, { max: 200, allowEmpty: true }) ?? "";
      if (spec.pattern && !spec.pattern.test(text)) throw httpError(400, `${field} ${spec.patternMessage || "is not valid"}`);
      return text;
    }
    case "email": {
      const text = v.text(value ?? "", field, { max: 200, allowEmpty: true }) ?? "";
      if (text && !/^\S+@\S+\.\S+$/.test(text)) throw httpError(400, `${field} must be an email address`);
      return text;
    }
    case "font": {
      const text = v.text(value ?? "", field, { max: 40, allowEmpty: true }) ?? "";
      if (text && !FONT.test(text)) throw httpError(400, "Font names may only use letters, digits and spaces");
      return text || spec.default;
    }
    case "links": {
      if (value === null) return [];
      if (!Array.isArray(value)) throw httpError(400, `${field} must be a list`);
      if (value.length > spec.max) throw httpError(400, `${field}: at most ${spec.max} links`);
      return value.map((item, i) => {
        if (!v.isPlainObject(item)) throw httpError(400, `${field}[${i}] must be an object`);
        const url = v.text(item.url ?? "", `${field}[${i}].url`, { max: 500, allowEmpty: true }) ?? "";
        if (!url || !LINK.test(url)) throw httpError(400, `${field}[${i}]: a link must start with /, https://, mailto: or tel:`);
        const label = localizedShort(item.label, `${field}[${i}].label`, 60);
        if (!Object.keys(label).length) throw httpError(400, `${field}[${i}]: the link needs a label`);
        return { label, url, newTab: item.newTab === true };
      });
    }
    case "sections": {
      if (!Array.isArray(value)) throw httpError(400, `${field} must be a list`);
      const seen = new Set();
      const out = [];
      for (const item of value.slice(0, 40)) {
        const id = v.isPlainObject(item) ? item.id : null;
        // Built-in sections, or a plugin's section ("plugin:<plugin>:<section>", see PLUGINS.md)
        const known = spec.ids.includes(id) || (typeof id === "string" && PLUGIN_SECTION.test(id));
        if (!known || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, enabled: item.enabled !== false });
      }
      for (const id of spec.ids) if (!seen.has(id)) out.push({ id, enabled: true }); // sections added later
      return out;
    }
    case "multi": {
      if (!Array.isArray(value)) throw httpError(400, `${field} must be a list`);
      const out = spec.options.filter((o) => value.includes(o));
      if (!out.length && !spec.allowEmpty) throw httpError(400, `${field}: choose at least one`);
      return out;
    }
    case "giftList": {
      if (value === null || value === "") return [];
      if (!Array.isArray(value)) throw httpError(400, `${field} must be a list`);
      if (value.length > spec.max) throw httpError(400, `At most ${spec.max} gifts`);
      const seen = new Set();
      const out = [];
      for (const item of value) {
        if (!v.isPlainObject(item)) throw httpError(400, `${field}: each gift needs a product and an amount`);
        const product = v.number(item.product, "Gift product", { required: true, min: 1, integer: true });
        const minOrder = v.number(item.minOrder, "Gift amount", { required: true, min: 0, max: 100000 });
        if (seen.has(product)) continue; // the same product twice: the first one counts
        seen.add(product);
        out.push({ product, minOrder: Math.round(minOrder * 100) / 100 });
      }
      return out.sort((a, b) => a.minOrder - b.minOrder);
    }
    default: throw new Error(`Unknown setting type ${spec.type}`);
  }
}

function cleanSection(section, body) {
  if (!v.isPlainObject(body)) throw httpError(400, `${section} must be an object`);
  const out = {};
  for (const [key, spec] of Object.entries(SCHEMA[section])) out[key] = cleanValue(spec, body[key], `${section}.${key}`);
  return out;
}

function cleanBanner(body) {
  if (!v.isPlainObject(body)) throw httpError(400, "banner must be an object");
  const d = DEFAULTS.banner;
  const slides = body.slides ?? [];
  if (!Array.isArray(slides)) throw httpError(400, "banner.slides must be a list");
  if (slides.length > 8) throw httpError(400, "At most 8 banner slides");
  return {
    mode: v.oneOf(body.mode ?? d.mode, "banner.mode", ["default", "custom", "hidden"]),
    heightDesktop: int(body.heightDesktop, "banner.heightDesktop", 160, 900, d.heightDesktop),
    heightLaptop: int(body.heightLaptop, "banner.heightLaptop", 160, 900, d.heightLaptop),
    heightTablet: int(body.heightTablet, "banner.heightTablet", 160, 900, d.heightTablet),
    heightMobile: int(body.heightMobile, "banner.heightMobile", 120, 900, d.heightMobile),
    widthDesktop: int(body.widthDesktop, "banner.widthDesktop", 50, 100, d.widthDesktop),
    widthLaptop: int(body.widthLaptop, "banner.widthLaptop", 50, 100, d.widthLaptop),
    widthTablet: int(body.widthTablet, "banner.widthTablet", 50, 100, d.widthTablet),
    widthMobile: int(body.widthMobile, "banner.widthMobile", 50, 100, d.widthMobile),
    autoplay: body.autoplay === undefined ? d.autoplay : v.boolean(body.autoplay, "banner.autoplay"),
    interval: int(body.interval, "banner.interval", 2, 30, d.interval),
    slides: slides.map((slide, i) => {
      if (!v.isPlainObject(slide)) throw httpError(400, `banner.slides[${i}] must be an object`);
      const link = v.text(slide.buttonLink ?? "", `slides[${i}].buttonLink`, { max: 500, allowEmpty: true }) ?? "";
      if (link && !/^(\/(?!\/)|https?:\/\/)/i.test(link)) throw httpError(400, "A button link must start with / or http(s)://");
      return {
        image: image(slide.image, `slides[${i}].image`),
        mobileImage: image(slide.mobileImage, `slides[${i}].mobileImage`),
        // Image alt text per language (SEO + screen readers); falls back to the slide title
        alt: localizedShort(slide.alt, `slides[${i}].alt`, 150),
        title: localizedShort(slide.title, `slides[${i}].title`, 120),
        subtitle: localizedShort(slide.subtitle, `slides[${i}].subtitle`, 240),
        buttonText: localizedShort(slide.buttonText, `slides[${i}].buttonText`, 40),
        buttonLink: link,
        align: v.oneOf(slide.align ?? "start", `slides[${i}].align`, ["start", "center", "end"]),
        textColor: v.oneOf(slide.textColor ?? "light", `slides[${i}].textColor`, ["light", "dark"]),
        overlay: int(slide.overlay, `slides[${i}].overlay`, 0, 80, 35),
      };
    }),
  };
}

function cleanCustomCode(body) {
  if (!v.isPlainObject(body)) throw httpError(400, "customCode must be an object");
  const code = (value, field, max) => {
    if (value === undefined || value === null) return "";
    if (typeof value !== "string") throw httpError(400, `${field} must be text`);
    if (value.length > max) throw httpError(400, `${field} must be at most ${max} characters`);
    return value;
  };
  return {
    enabled: body.enabled === undefined ? true : v.boolean(body.enabled, "customCode.enabled"),
    css: code(body.css, "customCode.css", 50000),
    head: code(body.head, "customCode.head", 20000),
    body: code(body.body, "customCode.body", 20000),
  };
}

function cleanTexts(body) {
  if (!v.isPlainObject(body)) throw httpError(400, "texts must be an object");
  const out = {};
  for (const lang of LANGS) {
    const list = body[lang];
    if (list === undefined || list === null) continue;
    if (!v.isPlainObject(list)) throw httpError(400, `texts.${lang} must be an object`);
    const entries = Object.entries(list);
    if (entries.length > 2000) throw httpError(400, `texts.${lang}: at most 2000 texts`);
    const clean = {};
    for (const [key, value] of entries) {
      if (!TEXT_KEY.test(key)) throw httpError(400, `texts.${lang}: invalid key "${key}"`);
      if (value === null || value === "") continue; // back to the built-in text
      if (typeof value !== "string") throw httpError(400, `texts.${lang}.${key} must be text`);
      if (value.length > 3000) throw httpError(400, `texts.${lang}.${key} must be at most 3000 characters`);
      clean[key] = value;
    }
    if (Object.keys(clean).length) out[lang] = clean;
  }
  return out;
}

function cleanVisualEditor(body) {
  if (!v.isPlainObject(body)) throw httpError(400, "visualEditor must be an object");
  const str = (val, max = 500) => (typeof val === "string" ? val.trim().slice(0, max) : "");
  const safeSel = (val) => {
    const s = str(val, 240);
    if (!s || /[{};<>`]/.test(s) || /javascript:|expression\(/i.test(s)) return "";
    return s;
  };
  const safeUrl = (val) => {
    const u = str(val, 1000);
    if (!u) return "";
    if (/^(javascript|vbscript|data):/i.test(u)) return "";
    if (/^(\/(?!\/)|https?:\/\/|mailto:|tel:|#)/i.test(u)) return u;
    return "";
  };

  const overrides = {};
  const rawMap = v.isPlainObject(body.overrides) ? body.overrides : (v.isPlainObject(body.elements) ? body.elements : null);
  if (rawMap) {
    for (const [rawSel, rawCfg] of Object.entries(rawMap).slice(0, 120)) {
      const sel = safeSel(rawSel);
      if (!sel || !v.isPlainObject(rawCfg)) continue;
      const clean = {};
      for (const key of [
        "route", "text", "width", "height", "fontSize", "fontWeight",
        "color", "bgColor", "borderRadius", "padding", "opacity", "animation",
      ]) {
        if (rawCfg[key] !== undefined && rawCfg[key] !== null) {
          clean[key] = typeof rawCfg[key] === "number" ? String(rawCfg[key]) : str(String(rawCfg[key]), key === "text" ? 2000 : 120);
        }
      }
      if (rawCfg.animDuration !== undefined) clean.animDuration = Math.min(10, Math.max(0.15, Number(rawCfg.animDuration) || 0.6));
      if (rawCfg.animDelay !== undefined) clean.animDelay = Math.min(5, Math.max(0, Number(rawCfg.animDelay) || 0));
      if (rawCfg.animLoop !== undefined) clean.animLoop = Boolean(rawCfg.animLoop);
      if (rawCfg.className !== undefined) {
        clean.className = str(String(rawCfg.className), 600)
          .split(/\s+/)
          .filter((tok) => tok && /^[a-zA-Z0-9_\-:/.[\]#%(),!]+$/.test(tok))
          .join(" ");
      }
      if (rawCfg.imgSrc !== undefined) clean.imgSrc = safeUrl(rawCfg.imgSrc);
      if (rawCfg.href !== undefined) clean.href = safeUrl(rawCfg.href);
      if (rawCfg.hidden !== undefined) clean.hidden = Boolean(rawCfg.hidden);
      overrides[sel] = clean;
    }
  }

  const blocks = [];
  if (Array.isArray(body.blocks)) {
    for (const b of body.blocks.slice(0, 60)) {
      if (!v.isPlainObject(b)) continue;
      const id = str(b.id, 60) || `blk_${blocks.length + 1}`;
      const type = ["text", "button", "shape", "image"].includes(b.type) ? b.type : "text";
      const placement = ["before", "after", "inside-start", "inside-end", "floating"].includes(b.placement) ? b.placement : "after";
      blocks.push({
        id,
        type,
        route: str(b.route || "*", 120) || "*",
        anchorSelector: safeSel(b.anchorSelector || "main") || "main",
        placement,
        text: str(b.text, 2000),
        alt: str(b.alt, 200),
        href: safeUrl(b.href),
        imgSrc: safeUrl(b.imgSrc || b.imageSrc),
        shape: ["pill", "rectangle", "circle", "badge", "card", "divider"].includes(b.shape) ? b.shape : "rectangle",
        width: str(b.width || "auto", 40),
        height: str(b.height || "auto", 40),
        x: Math.max(0, Math.min(3000, Number(b.x) || 24)),
        y: Math.max(0, Math.min(6000, Number(b.y) || 120)),
        fontSize: str(b.fontSize || "15px", 24),
        fontWeight: str(b.fontWeight || "600", 12),
        color: str(b.color || "#161124", 40),
        bgColor: str(b.bgColor || "transparent", 40),
        borderColor: str(b.borderColor || "transparent", 40),
        borderRadius: str(b.borderRadius || "14px", 24),
        padding: str(b.padding || "12px 18px", 40),
        shadow: ["none", "soft", "strong"].includes(b.shadow) ? b.shadow : "soft",
        animation: str(b.animation || "none", 40) || "none",
        animDuration: Math.min(10, Math.max(0.15, Number(b.animDuration) || 0.6)),
        animDelay: Math.min(5, Math.max(0, Number(b.animDelay) || 0)),
        animLoop: Boolean(b.animLoop),
      });
    }
  }

  const scripts = [];
  if (Array.isArray(body.scripts)) {
    for (const s of body.scripts.slice(0, 40)) {
      if (!v.isPlainObject(s)) continue;
      const code = typeof s.code === "string" ? s.code.slice(0, 12000) : "";
      scripts.push({
        id: str(s.id, 60) || `scr_${scripts.length + 1}`,
        name: str(s.name || "Custom Script", 80) || "Custom Script",
        engine: ["jquery", "react", "js"].includes(s.engine) ? s.engine : "jquery",
        route: str(s.route || "*", 120) || "*",
        selector: safeSel(s.selector || s.targetSelector),
        enabled: s.enabled !== false,
        code,
      });
    }
  }

  const rawCss = typeof body.customCss === "string" ? body.customCss.slice(0, 24000) : "";
  const customCss = rawCss
    .replace(/<\/?style[^>]*>/gi, "")
    .replace(/<\/?script[^>]*>/gi, "")
    .replace(/expression\s*\(/gi, "/* blocked */(")
    .replace(/javascript\s*:/gi, "/* blocked */:");

  return {
    enabled: body.enabled !== false,
    overrides,
    blocks,
    scripts,
    customCss,
  };
}

const CLEANERS = {
  ...Object.fromEntries(Object.keys(SCHEMA).map((section) => [section, (body) => cleanSection(section, body)])),
  banner: cleanBanner,
  customCode: cleanCustomCode,
  texts: cleanTexts,
  visualEditor: cleanVisualEditor,
};

// Secret settings (type "secret"): [[section, key], …]
const SECRET_FIELDS = Object.entries(SCHEMA).flatMap(([section, fields]) =>
  Object.entries(fields).filter(([, spec]) => spec.type === "secret").map(([key]) => [section, key]));

// For the storefront: secrets removed. For the dashboard: secrets masked.
function withoutSecrets(settings, mask = false) {
  const out = { ...settings };
  for (const [section, key] of SECRET_FIELDS) {
    if (!out[section]) continue;
    out[section] = { ...out[section] };
    if (mask && out[section][key]) out[section][key] = SECRET_MASK;
    else delete out[section][key];
  }
  return out;
}

// Cross-field rules
function checkTogether(update, current) {
  const localization = update.localization;
  if (localization && !localization.languages.includes(localization.defaultLanguage)) {
    throw httpError(400, "The default language must be one of the enabled languages");
  }
  if (localization && !localization.currencies.includes(localization.defaultCurrency)) {
    throw httpError(400, "The default currency must be one of the enabled currencies");
  }
  const auth = update.auth;
  if (auth && auth.googleLogin && !auth.googleClientId && !process.env.GOOGLE_CLIENT_ID) {
    throw httpError(400, "Enter the Google client ID to turn on Google sign-in");
  }
  if (auth && auth.facebookLogin
    && (!(auth.facebookAppId || process.env.FACEBOOK_APP_ID) || !(auth.facebookAppSecret || process.env.FACEBOOK_APP_SECRET))) {
    throw httpError(400, "Enter the Facebook App ID and App Secret to turn on Facebook sign-in");
  }
  const product = update.product;
  if (product && product.deliveryMin > product.deliveryMax) {
    throw httpError(400, "The earliest delivery day can't be after the latest one");
  }
  const pay = update.payments;
  if (pay) {
    const env = (name) => String(process.env[name] || "").trim();
    if (pay.stripe && !pay.stripeSecretKey && !env("STRIPE_SECRET_KEY")) throw httpError(400, "Enter the Stripe secret key to turn on Stripe");
    if (pay.paypal) {
      // The pair of the chosen environment (Sandbox or Live) must be there, here or in .env
      const live = pay.paypalMode === "live";
      const MODE = live ? "LIVE" : "SANDBOX";
      const legacy = (name) => ((env("PAYPAL_MODE") === "live") === live ? env(`PAYPAL_${name}`) : "");
      const id = (live ? pay.paypalLiveClientId : pay.paypalSandboxClientId) || env(`PAYPAL_${MODE}_CLIENT_ID`) || legacy("CLIENT_ID");
      const secret = (live ? pay.paypalLiveClientSecret : pay.paypalSandboxClientSecret) || env(`PAYPAL_${MODE}_CLIENT_SECRET`) || legacy("CLIENT_SECRET");
      if (!id || !secret) {
        throw httpError(400, live
          ? "Enter the Client ID and Secret of your PayPal Live app to turn on PayPal in Live mode"
          : "Enter the Client ID and Secret of your PayPal Sandbox app to turn on PayPal in Sandbox mode");
      }
    }
    if (pay.mollie && !pay.mollieApiKey && !env("MOLLIE_API_KEY")) throw httpError(400, "Enter the Mollie API key to turn on Mollie");
    if (pay.bankIban && !validIban(pay.bankIban)) throw httpError(400, "The IBAN is not valid: please check it");
    if (pay.bankTransfer && (!pay.bankIban || !pay.bankHolder)) throw httpError(400, "Enter the account holder and the IBAN to offer bank transfer");
    if (!pay.cod && !pay.bankTransfer && !pay.stripe && !pay.paypal && !pay.mollie) throw httpError(400, "Turn on at least one payment method");
  }
  if (update.integrations?.adsense && !update.integrations.adsenseClient) {
    throw httpError(400, "Enter the AdSense publisher ID to show ads");
  }
  // An email service chosen in the dashboard needs its details (here or in .env)
  if (update.mail && mailConfig.PROVIDERS.includes(update.mail.provider)) {
    const problem = mailConfig.mailProblem(mailConfig.resolveMail(update.mail));
    if (problem) throw httpError(400, problem);
  }
  return current;
}

// IBAN check digits (ISO 13616: mod 97 = 1)
function validIban(value) {
  const iban = String(value).replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  return rest === 1;
}

async function loadSettings() {
  const doc = await Setting.findOne({ key: KEY }).lean();
  return doc || { key: KEY };
}

// The store languages used to be part of `advanced` (until Dec 2026). Saved values that
// were never moved to `localization` (migrateSettings) still count.
function legacyLanguages(doc) {
  if (doc.localization && Object.keys(doc.localization).length) return {};
  const { languages, defaultLanguage } = doc.advanced || {};
  return {
    ...(Array.isArray(languages) && languages.length ? { languages } : {}),
    ...(typeof defaultLanguage === "string" ? { defaultLanguage } : {}),
  };
}

// Only languages and currencies this server knows (SUPPORTED_CURRENCIES can change in
// .env), never an empty list, and the main ones always included
function cleanLocalization(value) {
  const pick = (list, options) => (Array.isArray(list) ? options.filter((o) => list.includes(o)) : []);
  const languages = pick(value.languages, LANGS);
  const currencies = pick(value.currencies, SUPPORTED_CURRENCIES);
  const out = {
    ...value,
    languages: languages.length ? languages : [...LANGS],
    currencies: currencies.length ? currencies : [...SUPPORTED_CURRENCIES],
    detectLanguage: value.detectLanguage !== false,
  };
  if (!out.languages.includes(out.defaultLanguage)) out.defaultLanguage = out.languages[0];
  if (!out.currencies.includes(out.defaultCurrency)) {
    out.defaultCurrency = out.currencies.includes(DEFAULT_CURRENCY) ? DEFAULT_CURRENCY : out.currencies[0];
  }
  return out;
}

// Saved values over the defaults
function merged(doc) {
  const out = {};
  for (const section of Object.keys(DEFAULTS)) out[section] = { ...DEFAULTS[section], ...(doc[section] || {}) };
  if (!out.branding.siteName || /^\s*t?rend\s?-?gr\s*$/i.test(out.branding.siteName)) {
    out.branding = { ...out.branding, siteName: "trend-gr" };
  }
  if (Number(out.product?.deliveryMin) === 7 && Number(out.product?.deliveryMax) === 21) {
    out.product = { ...out.product, deliveryMin: 2, deliveryMax: 4 };
  }
  if (out.seo?.description && typeof out.seo.description === "object") {
    const desc = { ...out.seo.description };
    for (const lang of LANGS) {
      if (typeof desc[lang] === "string" && desc[lang].length > 300) {
        desc[lang] = desc[lang].slice(0, 250).trimEnd();
      }
    }
    out.seo = { ...out.seo, description: desc };
  }
  out.banner.slides = Array.isArray(doc.banner?.slides) ? doc.banner.slides : [];
  out.localization = cleanLocalization({ ...DEFAULTS.localization, ...legacyLanguages(doc), ...(doc.localization || {}) });
  // Also where store pages built before Dec 2026 look for them
  out.advanced = { ...out.advanced, languages: out.localization.languages, defaultLanguage: out.localization.defaultLanguage };
  return out;
}

// Once: the store's Facebook page (the default of social.facebook) also for a store whose
// social links were saved before that default existed. A link removed later stays removed.
async function addFacebookPage(doc) {
  if (doc.migrations?.facebookPage) return;
  const set = { "migrations.facebookPage": true };
  if (!doc.social?.facebook) set["social.facebook"] = DEFAULTS.social.facebook;
  const result = await Setting.collection.updateOne({ _id: doc._id, "migrations.facebookPage": { $exists: false } }, { $set: set });
  if (result.modifiedCount && set["social.facebook"]) console.log("Facebook page added to the social links (Admin > Appearance > Footer)");
}

// Once: banner sizes per device (Admin > Appearance > Banner). Custom slides keep their
// old meaning (mobile height below 1024px, desktop from 1024px): tablet gets the mobile
// height, laptop the desktop one. The built-in banner ignored the heights before (fixed
// 215/275/300px there, about 300px total on phones), so it gets those sizes; heights that
// are still exactly the old defaults (520/420) were never really chosen and become the
// new defaults. Widths need no write: merged() fills them with 100.
async function addBannerSizes(doc) {
  if (doc.migrations?.bannerResponsive) return;
  const set = { "migrations.bannerResponsive": true };
  const b = doc.banner || {};
  const has = (k) => b[k] !== undefined && b[k] !== null && b[k] !== "";
  if (b.mode === "custom") {
    if (!has("heightTablet") && has("heightMobile")) set["banner.heightTablet"] = b.heightMobile;
    if (!has("heightLaptop") && has("heightDesktop")) set["banner.heightLaptop"] = b.heightDesktop;
  } else if (b.mode === "default" || b.mode === undefined) {
    if (Number(b.heightDesktop) === 520 && Number(b.heightMobile) === 420) {
      set["banner.heightDesktop"] = DEFAULTS.banner.heightDesktop;
      set["banner.heightMobile"] = DEFAULTS.banner.heightMobile;
    }
    if (!has("heightTablet")) set["banner.heightTablet"] = DEFAULTS.banner.heightTablet;
    if (!has("heightLaptop")) set["banner.heightLaptop"] = DEFAULTS.banner.heightLaptop;
  }
  const result = await Setting.collection.updateOne({ _id: doc._id, "migrations.bannerResponsive": { $exists: false } }, { $set: set });
  if (result.modifiedCount && set["banner.heightTablet"] !== undefined) console.log("Banner sizes for phones, tablets, laptops and computers added (Admin > Appearance > Banner)");
}

// One-time: the phone band shrank (176px -> 132px), so the old 340px phone default
// would render taller than before. Shops still on exactly that old default move to the
// new compact 260px default; a hand-picked height is left alone.
async function addCompactMobileHero(doc) {
  if (doc.migrations?.compactMobileHero) return;
  const b = doc.banner || {};
  if ((b.mode === "default" || b.mode === undefined) && Number(b.heightMobile) === 340) {
    const result = await Setting.collection.updateOne(
      { _id: doc._id, "migrations.compactMobileHero": { $exists: false } },
      { $set: { "banner.heightMobile": 260, "migrations.compactMobileHero": true } },
    );
    if (result.modifiedCount) console.log("Mobile banner height compacted to 260px (Admin > Appearance > Banner)");
    return;
  }
  await Setting.collection.updateOne(
    { _id: doc._id, "migrations.compactMobileHero": { $exists: false } },
    { $set: { "migrations.compactMobileHero": true } },
  );
}

// One-time Phase 1 + Phase 3 upgrade (branding "trend-gr", homepage section order,
// delivery days 2–4, SEO description <= 300 chars across DE/EN/AR/FR/ES, removed UI text
// overrides, and Categories Overhaul in MongoDB).
async function applyPhase3Upgrade(doc) {
  if (doc.migrations?.phase3Upgrade20261214) return;
  try {
    const Category = require("../modules/category");
    const Product = require("../modules/product");
    const { clip } = require("../utils/productSeo");
    const {
      RENAMES_BY_SLUG,
      AI_WATCHES_CATEGORY,
      DELETED_SLUGS,
      DELETED_AR_NAMES,
    } = require("../config/categoryOverhaul");

    const set = { "migrations.phase3Upgrade20261214": true };
    const fixBrand = (s) =>
      String(s || "")
        .replace(/^(\s*)t?rendgr\b/i, "$1trend-gr")
        .replace(/\btrend ?gr\b/gi, "trend-gr")
        .replace(/ {2,}/g, " ");

    if (doc.branding?.siteName !== "trend-gr") set["branding.siteName"] = "trend-gr";
    for (const field of ["store.tagline", "seo.title", "seo.description", "footer.about"]) {
      const [sec, key] = field.split(".");
      for (const [lang, raw] of Object.entries(doc[sec]?.[key] || {})) {
        if (typeof raw !== "string") continue;
        let next = fixBrand(raw);
        if (field === "seo.description" && next.length > 300) next = clip(next, 250);
        if (next !== raw) set[`${field}.${lang}`] = next;
      }
    }

    if (Number(doc.product?.deliveryMin) === 7 && Number(doc.product?.deliveryMax) === 21) {
      set["product.deliveryMin"] = 2;
      set["product.deliveryMax"] = 4;
    }

    const desiredOrder = ["categories", "banner", "bestSellers", "newArrivals", "products", "trust", "bogo", "flashDeals"];
    const savedSections = Array.isArray(doc.home?.sections) ? doc.home.sections : [];
    const idOf = (s) => (s && typeof s === "object" ? s.id : s);
    const enabledOf = (id) => {
      const found = savedSections.find((x) => idOf(x) === id);
      return !(found && typeof found === "object" && found.enabled === false);
    };
    set["home.sections"] = [
      ...desiredOrder.map((id) => ({ id, enabled: enabledOf(id) })),
      ...savedSections.filter((s) => !desiredOrder.includes(idOf(s)) && idOf(s) !== "promoGift" && idOf(s) !== "teaser"),
    ];

    if (doc.plugins?.["announcement-bar"]?.config?.text?.ar) {
      set["plugins.announcement-bar.config.text.ar"] = "للطلبات أعلى من 49 يورو الشحن مجاناً";
    }

    const bannedPhrases = ["أي سعر", "الترتيب", "اكتشف المنتجات", "هذه هدية", "توصيل مجاني"];
    for (const [lang, texts] of Object.entries(doc.texts || {})) {
      if (!texts || typeof texts !== "object") continue;
      const kept = Object.fromEntries(
        Object.entries(texts).filter(([k, val]) => {
          if (k === "gift" || k.startsWith("gift.") || k === "grid.anyPrice" || k.startsWith("grid.sort")) return false;
          if (typeof val === "string" && bannedPhrases.some((p) => val.includes(p))) return false;
          if (typeof val === "string" && val.trim() === "شحن مجاني") return false;
          return true;
        })
      );
      if (Object.keys(kept).length !== Object.keys(texts).length) set[`texts.${lang}`] = kept;
    }

    await Setting.collection.updateOne(
      { _id: doc._id, "migrations.phase3Upgrade20261214": { $exists: false } },
      { $set: set }
    );

    // Clamp any product seo.description > 300 chars across DE, EN, AR, FR, ES
    const overlongProducts = await Product.collection
      .find({
        $or: LANGS.map((l) => ({
          [`seo.description.${l}`]: { $exists: true, $type: "string" },
          $expr: { $gt: [{ $strLenCP: { $ifNull: [`$seo.description.${l}`, ""] } }, 300] },
        })),
      })
      .project({ _id: 1, seo: 1 })
      .toArray();
    for (const p of overlongProducts) {
      const pSet = {};
      for (const l of LANGS) {
        const txt = p.seo?.description?.[l];
        if (typeof txt === "string" && txt.length > 300) pSet[`seo.description.${l}`] = clip(txt, 250);
      }
      if (Object.keys(pSet).length) await Product.collection.updateOne({ _id: p._id }, { $set: pSet });
    }

    // Categories overhaul in MongoDB: delete "ملابس حريمي", rename 3 categories, ensure "ساعات ونظارات AI"
    const deletedCats = await Category.collection
      .find({ $or: [{ slug: { $in: [...DELETED_SLUGS] } }, { "name.ar": { $in: [...DELETED_AR_NAMES] } }] })
      .toArray();
    for (const oldCat of deletedCats) {
      await Product.collection.updateMany({ category: oldCat.slug }, { $unset: { category: "" } });
      await Product.collection.updateMany(
        { tags: `category-request:${oldCat.slug}` },
        { $pull: { tags: `category-request:${oldCat.slug}` } }
      );
      await Category.collection.deleteOne({ _id: oldCat._id });
    }

    for (const [slug, change] of Object.entries(RENAMES_BY_SLUG)) {
      const cat = await Category.collection.findOne({ slug });
      if (!cat) continue;
      const nextName = { ...(typeof cat.name === "object" ? cat.name : {}), ...change.name };
      const cSet = { name: nextName, updatedAt: new Date() };
      if (change.subtitleAr && cat.subtitle && typeof cat.subtitle === "object") {
        cSet.subtitle = { ...cat.subtitle, ar: change.subtitleAr };
      }
      await Category.collection.updateOne({ _id: cat._id }, { $set: cSet });
    }

    const aiExisting = await Category.collection.findOne({
      $or: [{ slug: "ai-watches-glasses" }, { slug: "watches-glasses" }, { "name.ar": "ساعات ونظارات AI" }],
    });
    if (!aiExisting) {
      const topId = (await Category.collection.find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray())[0]?.id || 0;
      await Category.collection.insertOne({
        ...AI_WATCHES_CATEGORY,
        id: topId + 1,
        createdAt: new Date(),
        updatedAt: new Date(),
        __v: 0,
      });
    }
  } catch (err) {
    console.warn("Phase 3 startup migration skipped:", err.message);
  }
}

// Start-up: one-time updates of saved settings. Moves the store languages saved in
// `advanced` to `localization`, once.
async function migrateSettings() {
  const doc = await Setting.findOne({ key: KEY }).lean();
  if (!doc) return;
  await addFacebookPage(doc);
  await addBannerSizes(doc);
  await addCompactMobileHero(doc);
  await applyPhase3Upgrade(doc);
  const legacy = legacyLanguages(doc);
  if (!Object.keys(legacy).length) return;
  const localization = cleanLocalization({ ...DEFAULTS.localization, ...legacy });
  const result = await Setting.updateOne(
    { key: KEY, $or: [{ localization: { $exists: false } }, { localization: {} }] },
    { $set: { localization } },
  );
  if (result.modifiedCount) console.log("Store languages moved to Admin > Currency & language");
}

// Plugin state for the storefront: secret settings removed
function publicPlugins(state = {}) {
  const out = {};
  for (const [name, entry] of Object.entries(state)) {
    const secrets = new Set((plugins.manifestOf(name)?.settings || []).filter((f) => f.secret).map((f) => f.key));
    const config = {};
    for (const [key, value] of Object.entries(entry?.config || {})) if (!secrets.has(key)) config[key] = value;
    out[name] = { enabled: entry?.enabled === true, config };
  }
  // Backend plugins turned on by default but never saved
  for (const plugin of plugins.list()) {
    if (!out[plugin.name]) out[plugin.name] = { enabled: plugin.enabled, config: {} };
  }
  return out;
}

// Sections only the server and the dashboard need: never sent to the storefront
// (checkout reads GET /api/payments/options instead; mail is the email service)
const SERVER_ONLY_SECTIONS = ["payments", "mail"];

// Pixel size of an uploaded picture ("uploads/<name>"), read once per file: the storefront puts
// the logo's size on its <img>, so the header doesn't move when the picture arrives
const pictureSizes = new Map();
function uploadedPictureSize(file) {
  const name = typeof file === "string" ? /^\/?uploads\/([^/\\]+)$/.exec(file)?.[1] : null;
  if (!name || name.startsWith(".")) return Promise.resolve(null);
  if (!pictureSizes.has(name)) {
    const { UPLOAD_DIR } = require("../utils/mediaStorage");
    const { inspect } = require("../utils/imageOptimizer");
    const job = inspect(require("path").join(UPLOAD_DIR, name))
      .then((info) => (info ? { width: info.width, height: info.height } : null))
      .catch(() => null)
      .then((size) => { if (!size) pictureSizes.delete(name); return size; });
    pictureSizes.set(name, job);
  }
  return pictureSizes.get(name);
}

async function getPublicSettings(req, res) {
  const doc = await loadSettings();
  const settings = withoutSecrets(merged(doc));
  for (const section of SERVER_ONLY_SECTIONS) delete settings[section];
  const logoSize = await uploadedPictureSize(settings.branding?.logo);
  if (logoSize && settings.branding) settings.branding = { ...settings.branding, logoSize };
  res.json({ ...settings, plugins: publicPlugins(doc.plugins), updatedAt: doc.updatedAt || null });
}

async function getAdminSettings(req, res) {
  const doc = await loadSettings();
  res.json({ ...withoutSecrets(merged(doc), true), defaults: DEFAULTS, schema: SCHEMA, updatedAt: doc.updatedAt || null });
}

// Validates and saves { section: values, … } (each given section replaced). Also used by
// plugins (api.siteSettings.update). Returns the merged settings.
async function saveSettings(body) {
  if (!v.isPlainObject(body)) throw httpError(400, "Request body must be a JSON object");
  const update = {};
  for (const [section, clean] of Object.entries(CLEANERS)) {
    if (body[section] !== undefined) update[section] = clean(body[section]);
  }
  if (!Object.keys(update).length) throw httpError(400, "Nothing to save");
  // A masked secret means "keep the saved one"
  if (SECRET_FIELDS.some(([section, key]) => update[section]?.[key] === SECRET_MASK)) {
    const saved = await loadSettings();
    for (const [section, key] of SECRET_FIELDS) {
      if (update[section]?.[key] === SECRET_MASK) update[section][key] = saved[section]?.[key] || "";
    }
  }
  checkTogether(update);
  const doc = await Setting.findOneAndUpdate({ key: KEY }, { $set: update }, { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }).lean();
  const settings = merged(doc);
  events.emit("settings:updated", { settings, sections: Object.keys(update) });
  return { settings, updatedAt: doc.updatedAt };
}

// One section typed in the dashboard but not saved (e.g. for the test email): checked like
// a save, and "••••••" replaced by the saved secret
async function draftSection(section, body) {
  if (!SCHEMA[section]) throw httpError(400, "Unknown settings section");
  const draft = cleanSection(section, body);
  if (SECRET_FIELDS.some(([s, key]) => s === section && draft[key] === SECRET_MASK)) {
    const saved = await loadSettings();
    for (const [s, key] of SECRET_FIELDS) {
      if (s === section && draft[key] === SECRET_MASK) draft[key] = saved[section]?.[key] || "";
    }
  }
  return draft;
}

// The current settings, defaults filled in (plugins: api.siteSettings.get())
async function readSettings() {
  return merged(await loadSettings());
}

async function updateSettings(req, res) {
  const { settings, updatedAt } = await saveSettings(req.body);
  res.json({ ...withoutSecrets(settings, true), defaults: DEFAULTS, updatedAt });
}

// ----- plugins -----

const MASK = "••••••";

function maskedConfig(name, config = {}) {
  const secrets = new Set((plugins.manifestOf(name)?.settings || []).filter((f) => f.secret).map((f) => f.key));
  const out = {};
  for (const [key, value] of Object.entries(config)) out[key] = secrets.has(key) && value ? MASK : value;
  return out;
}

async function listPlugins(req, res) {
  const doc = await loadSettings();
  const state = doc.plugins || {};
  const backend = plugins.list().map((p) => ({ ...p, config: maskedConfig(p.name, { ...plugins.getConfig(p.name) }) }));
  // State saved for frontend-only plugins (the dashboard merges it with the frontend's own list)
  const saved = Object.fromEntries(Object.entries(state).map(([name, entry]) => [name, {
    enabled: entry?.enabled === true,
    config: maskedConfig(name, entry?.config || {}),
  }]));
  res.json({ backend, saved, events: events.EVENTS, hooks: events.HOOKS });
}

// Saves { enabled?, config? } for a plugin (dashboard, and api.setConfig in a plugin)
async function savePluginState(name, body) {
  if (!plugins.NAME_PATTERN.test(name)) throw httpError(400, "Invalid plugin name");
  if (!v.isPlainObject(body)) throw httpError(400, "Request body must be a JSON object");

  const doc = await loadSettings();
  const state = { ...(doc.plugins || {}) };
  const current = state[name] || { enabled: plugins.isEnabled(name), config: {} };
  const next = { enabled: current.enabled === true, config: { ...(current.config || {}) } };

  if (body.enabled !== undefined) next.enabled = v.boolean(body.enabled, "enabled");
  if (body.config !== undefined) {
    if (!v.isPlainObject(body.config)) throw httpError(400, "config must be an object");
    const entries = Object.entries(body.config);
    if (entries.length > 60) throw httpError(400, "Too many settings");
    for (const [key, value] of entries) {
      if (!/^[a-zA-Z][\w]{0,39}$/.test(key)) throw httpError(400, `Invalid setting name: ${key}`);
      if (value === MASK) continue; // secret left unchanged
      next.config[key] = cleanPluginValue(key, value);
    }
  }
  state[name] = next;
  await Setting.updateOne({ key: KEY }, { $set: { plugins: state } }, { upsert: true });
  plugins.setState(state);
  events.emit("settings:updated", { plugin: name });
  return next;
}

// text, number, true/false, text per language ({ en, ar, … }) or a list of those
function cleanPluginValue(key, value, depth = 0) {
  if (value === null || value === "") return "";
  if (typeof value === "string") {
    if (value.length > 20000) throw httpError(400, `${key} is too long`);
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value;
  if (depth < 3 && Array.isArray(value)) {
    if (value.length > 100) throw httpError(400, `${key}: at most 100 items`);
    return value.map((item) => cleanPluginValue(key, item, depth + 1));
  }
  if (depth < 3 && v.isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length > 40) throw httpError(400, `${key}: too many fields`);
    const out = {};
    for (const [k, item] of entries) {
      if (!/^[a-zA-Z][\w-]{0,39}$/.test(k)) throw httpError(400, `${key}: invalid field "${k}"`);
      out[k] = cleanPluginValue(key, item, depth + 1);
    }
    return out;
  }
  throw httpError(400, `${key} must be text, a number, true/false, a list or an object`);
}

async function updatePlugin(req, res) {
  const name = String(req.params.name || "");
  const next = await savePluginState(name, req.body);
  res.json({ name, enabled: next.enabled, config: maskedConfig(name, next.config) });
}

// Called at start-up so plugin on/off state is known before the first request
async function initPluginState() {
  const doc = await loadSettings();
  plugins.setState(doc.plugins || {});
}

module.exports = { getPublicSettings, getAdminSettings, updateSettings, listPlugins, updatePlugin, initPluginState, migrateSettings, saveSettings, readSettings, savePluginState, draftSection, DEFAULTS };
