// Keeps open store pages up to date with the catalog. A store page shows the products the API
// gave when it loaded; without this, a product hidden in the dashboard stayed on a homepage
// that was already open (another tab, a phone that resumed the browser, the back button).
//
// - The dashboard announces every saved change of products, categories, photos and settings
//   to the store's other tabs in this browser (BroadcastChannel; a localStorage event where
//   that is missing) and to its own tab: their lists ask the API again at once.
// - A page that comes back after a while (tab shown again after 30 s, restored by the
//   back/forward cache) asks again too, which covers changes made on another device.
//
//   onCatalogChange(callback) -> unsubscribe     (useApi(path, { live: true }) uses it)
//   announceCatalogChange()                      (api.js calls it after a saved change)

const CHANNEL = 'trendjr-catalog';
const STORAGE_KEY = 'trendjr_catalog_changed';
const LOCAL_EVENT = 'trendjr:catalog-changed'; // the tab that saved the change
const STALE_AFTER_MS = 30 * 1000; // hidden at least this long: ask again when shown
const SETTLE_MS = 400; // the API drops its cached answers right after it has answered the change

let channel; // undefined: not made yet, null: not available
function getChannel() {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;
  } catch {
    channel = null;
  }
  return channel;
}

export function announceCatalogChange() {
  const ch = getChannel();
  try {
    if (ch) ch.postMessage({ at: Date.now() });
    else localStorage.setItem(STORAGE_KEY, String(Date.now()));
  } catch { /* nothing to tell: the other pages refresh when they are shown again */ }
  try {
    window.dispatchEvent(new Event(LOCAL_EVENT));
  } catch { /* no window */ }
}

export function onCatalogChange(callback) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : 0;
  let timer = null;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(callback, SETTLE_MS);
  };
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    if (hiddenAt && Date.now() - hiddenAt >= STALE_AFTER_MS) callback();
    hiddenAt = 0;
  };
  const onPageShow = (e) => { if (e.persisted) callback(); };
  const onStorage = (e) => { if (e.key === STORAGE_KEY) soon(); };
  const ch = getChannel();

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('storage', onStorage);
  window.addEventListener(LOCAL_EVENT, soon);
  ch?.addEventListener('message', soon);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pageshow', onPageShow);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(LOCAL_EVENT, soon);
    ch?.removeEventListener('message', soon);
  };
}

// Saved changes that can change what the store shows
const CATALOG_WRITES = /^\/api\/(products|categories)(\/|\?|$)|^\/api\/admin\/(products\/bulk|import\/commit|media|settings|plugins|cache)(\/|\?|$)/;

export function isCatalogWrite(method, url) {
  if (!method || method.toLowerCase() === 'get') return false;
  const path = String(url || '').replace(/^https?:\/\/[^/]+/i, '');
  return CATALOG_WRITES.test(path);
}
