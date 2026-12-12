// The gift card's settings and rules (Admin > Gift card), in one place: their defaults, and the
// checks the popup (index.jsx) makes before it opens. The admin page uses the same helpers,
// so what it promises ("shown to new visitors, on product pages, phones only…") is exactly
// what the store does.
import { FREQUENCIES } from './storage';
import { DEFAULTS } from './texts';

export { FREQUENCIES };
export const AUDIENCES = ['everyone', 'new', 'guests', 'customers'];
export const PAGE_TYPES = ['home', 'shop', 'category', 'product', 'offers', 'search', 'other'];
export const DEVICES = ['all', 'mobile', 'desktop'];
// button: it never opens by itself, only with the gift button (bottom left)
export const TRIGGERS = ['delay', 'scroll', 'exit', 'button'];
export const MAX_DEALS = 6;

// Pages where the gift never shows, whatever the rules say: forms, the customer's account and
// orders (an order confirmation is no place for a welcome offer), legal texts, the dashboard
export const QUIET_PAGES = /^\/(admin|checkout|cart|login|register|orders|profile|privacy|terms|imprint|withdrawal)(\/|$)/;

// Below this width the store has its phone/tablet layout (Tailwind's lg breakpoint)
export const MOBILE_QUERY = '(max-width: 1023px)';

const number = (value, fallback, min, max) => {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const listOf = (value) => (Array.isArray(value) ? value : String(value ?? '').split(/[\n,]/))
  .map((item) => String(item ?? '').trim())
  .filter(Boolean);
const dateOf = (value) => (typeof value === 'string' && value && Number.isFinite(Date.parse(value)) ? value : '');
const localized = (value, fallback) => (value && (typeof value === 'string' || Object.values(value).some(Boolean)) ? value : fallback);

// Saved settings (anything, even from an older version) -> every setting with its default.
// Older settings: "newVisitorsOnly: true" is the audience "new".
export function normalizeConfig(config) {
  const c = config && typeof config === 'object' ? config : {};
  const pages = listOf(c.pages).filter((page) => PAGE_TYPES.includes(page));
  return {
    coupons: [...new Set(listOf(c.coupons).map((code) => code.toUpperCase()))],
    products: [...new Set(listOf(c.products).filter((id) => /^\d{1,12}$/.test(id)))].slice(0, MAX_DEALS),
    audience: AUDIENCES.includes(c.audience) ? c.audience : c.newVisitorsOnly === true ? 'new' : 'everyone',
    // None ticked means "everywhere" (the admin page doesn't allow saving none)
    pages: pages.length ? pages : [...PAGE_TYPES],
    devices: DEVICES.includes(c.devices) ? c.devices : 'all',
    languages: listOf(c.languages), // empty: every language
    trigger: TRIGGERS.includes(c.trigger) ? c.trigger : 'delay',
    delaySeconds: number(c.delaySeconds, 2, 0, 120),
    scrollPercent: number(c.scrollPercent, 40, 5, 100),
    frequency: FREQUENCIES.includes(c.frequency) ? c.frequency : 'day',
    countdownHours: number(c.countdownHours, 24, 0, 720),
    startsAt: dateOf(c.startsAt),
    endsAt: dateOf(c.endsAt),
    hideWhenCollected: c.hideWhenCollected !== false,
    title: localized(c.title, DEFAULTS.title),
    subtitle: localized(c.subtitle, DEFAULTS.subtitle),
    buttonText: localized(c.buttonText, DEFAULTS.buttonText),
    buttonLink: typeof c.buttonLink === 'string' && c.buttonLink.trim() ? c.buttonLink.trim() : '/offers',
    image: typeof c.image === 'string' ? c.image : '',
    accentColor: typeof c.accentColor === 'string' ? c.accentColor : '',
  };
}

// Which kind of store page a path is (for the "pages" rule)
export function pageTypeOf(pathname = '/') {
  if (pathname === '/' || pathname === '') return 'home';
  if (/^\/shop(\/|$)/.test(pathname)) return 'shop';
  if (/^\/category\//.test(pathname)) return 'category';
  if (/^\/product\//.test(pathname)) return 'product';
  if (/^\/offers(\/|$)/.test(pathname)) return 'offers';
  if (/^\/search(\/|$)/.test(pathname)) return 'search';
  return 'other';
}

// "before" the campaign's start, "after" its end, or "running"
export function scheduleState(rules, now = Date.now()) {
  if (rules.startsAt && Date.parse(rules.startsAt) > now) return 'before';
  if (rules.endsAt && Date.parse(rules.endsAt) <= now) return 'after';
  return 'running';
}

// May this visitor see the gift? (who they are: the "audience" rule)
// newcomer: not signed in, never signed in on this device, nothing collected yet
export function audienceAllows(audience, { user, newcomer }) {
  if (audience === 'new') return newcomer;
  if (audience === 'guests') return !user;
  if (audience === 'customers') return Boolean(user);
  return true;
}

export const deviceAllows = (devices, isMobile) => devices === 'all' || (devices === 'mobile') === isMobile;
export const languageAllows = (languages, lang) => !languages.length || languages.includes(lang);
