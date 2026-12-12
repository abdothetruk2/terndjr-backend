// The store settings (GET /api/settings) kept from the last visit, and loaded once before
// the first render on a first visit (main.jsx), so the store's main language and currency
// (Admin > Currency & language) apply from the very first paint.
//
// Kept free of React and of services/api.js: the i18n and currency modules read it while
// the app starts.
const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/+$/, '').replace(/\/api$/, '');
const CACHE_KEY = 'trendjr_site_settings';

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

let latest = readCache(); // the newest settings answer this page has seen
let fetchedAt = 0; // when the preload got them from the server (0: from the cache)

export const getCachedSettings = () => latest;

// A new answer from the server: remembered for this page and the next visit
export function rememberSettings(data) {
  if (!data || typeof data !== 'object') return;
  latest = data;
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch { /* private mode, storage full */ }
}

let preload = null;
// Before the first render: the cached settings at once, else GET /api/settings, waiting at
// most `timeout` ms (the store then starts with the defaults and corrects itself when
// SiteSettingsProvider has loaded them).
export function preloadSettings(timeout = 2500) {
  if (!preload) {
    preload = latest ? Promise.resolve(latest) : (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        // index.html starts this request while the app's code is still downloading
        const early = typeof window !== 'undefined' ? window.__trendjrSettings : null;
        const res = await (early
          ? Promise.race([early, new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(new Error('timeout'))))])
          : fetch(`${API_URL}/api/settings`, { signal: controller.signal }));
        if (!res || !res.ok) return null;
        const data = await res.json();
        rememberSettings(data);
        fetchedAt = Date.now();
        return data;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    })();
  }
  return preload;
}

// True right after the preload fetched fresh settings (no need to ask again so soon)
export const preloadIsFresh = () => fetchedAt > 0 && Date.now() - fetchedAt < 15000;

// The store's languages and currencies: { defaultLanguage, languages, detectLanguage,
// defaultCurrency, currencies }, or null while nothing is known. Settings saved by an older
// server kept the languages in `advanced`.
export function storeLocalization(settings = latest) {
  if (!settings || typeof settings !== 'object') return null;
  const loc = settings.localization && typeof settings.localization === 'object' ? settings.localization : {};
  const adv = settings.advanced && typeof settings.advanced === 'object' ? settings.advanced : {};
  const list = (value) => (Array.isArray(value) && value.length ? value.map(String) : null);
  return {
    defaultLanguage: String(loc.defaultLanguage || adv.defaultLanguage || ''),
    languages: list(loc.languages) || list(adv.languages),
    detectLanguage: loc.detectLanguage !== false,
    defaultCurrency: String(loc.defaultCurrency || '').toUpperCase(),
    currencies: list(loc.currencies)?.map((code) => code.toUpperCase()) || null,
  };
}
