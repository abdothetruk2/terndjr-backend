// The store's languages. English is the fallback for any missing translation (UI text and
// product content alike). Which of them shoppers can pick, and the store's main language,
// are chosen in Admin > Currency & language.
export const LANGUAGES = [
  { code: 'en', name: 'English', short: 'EN', dir: 'ltr', locale: 'en-US', hreflang: 'en' },
  { code: 'de', name: 'Deutsch', short: 'DE', dir: 'ltr', locale: 'de-DE', hreflang: 'de' },
  // Latin digits ("nu-latn") keep prices, phone numbers and order numbers easy to read
  { code: 'ar', name: 'العربية', short: 'AR', dir: 'rtl', locale: 'ar-u-nu-latn', hreflang: 'ar' },
  { code: 'fr', name: 'Français', short: 'FR', dir: 'ltr', locale: 'fr-FR', hreflang: 'fr' },
  { code: 'es', name: 'Español', short: 'ES', dir: 'ltr', locale: 'es-ES', hreflang: 'es' },
];

export const DEFAULT_LANGUAGE = 'en';
export const LANGUAGE_CODES = LANGUAGES.map((l) => l.code);
export const STORAGE_KEY = 'trendjr_lang'; // { code, manual: true }: the visitor's own choice

export const isSupported = (code) => LANGUAGE_CODES.includes(code);
export const languageInfo = (code) => LANGUAGES.find((l) => l.code === code) || LANGUAGES[0];

const browserLanguage = () => {
  if (typeof window === 'undefined') return '';
  return String(window.navigator?.language || window.navigator?.languages?.[0] || '').toLowerCase().slice(0, 2);
};

// The languages shoppers can pick and the main one, from the store settings
// (settings/cache.js storeLocalization()); every language while they are not known
export function storeLanguages(store) {
  const offered = store?.languages?.filter(isSupported);
  const languages = offered?.length ? offered : LANGUAGE_CODES;
  const main = languages.includes(store?.defaultLanguage) ? store.defaultLanguage : languages[0];
  return { languages, main, detect: store ? store.detectLanguage !== false : true };
}

// A language the visitor picked themselves (null: none). Older versions saved every
// language as a plain code, also the automatic one: only a language other than the one
// they would have been given automatically counts as picked.
export function savedLanguage() {
  let raw = null;
  try { raw = window.localStorage.getItem(STORAGE_KEY); } catch { return null; }
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw);
    if (saved && typeof saved === 'object') return saved.manual && isSupported(saved.code) ? saved.code : null;
  } catch { /* the older plain format */ }
  const automatic = isSupported(browserLanguage()) ? browserLanguage() : DEFAULT_LANGUAGE;
  return isSupported(raw) && raw !== automatic ? raw : null;
}

// Which language a visitor sees (first match wins):
//   1. a ?lang= link (the hreflang alternates, shared links)
//   2. a language they picked themselves
//   3. their browser's language, when "detect" is on
//   4. the store's main language
// Shoppers only get the languages the store offers; the dashboard has all of them.
// store: storeLocalization() from settings/cache.js (null: not known yet)
export function detectLanguage(store = null) {
  if (typeof window === 'undefined') return DEFAULT_LANGUAGE;
  const { languages, main, detect } = storeLanguages(store);
  const inAdmin = window.location.pathname.startsWith('/admin');
  const allowed = (code) => isSupported(code) && (inAdmin || languages.includes(code));
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('lang');
    if (allowed(fromUrl)) return fromUrl;
  } catch { /* ignore */ }
  const saved = savedLanguage();
  if (allowed(saved)) return saved;
  if (detect && allowed(browserLanguage())) return browserLanguage();
  return main;
}

// The visitor's own choice (the language pickers, a ?lang= link): kept for the next visits
export function saveLanguage(code) {
  if (!isSupported(code)) return;
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ code, manual: true })); } catch { /* private mode */ }
}
