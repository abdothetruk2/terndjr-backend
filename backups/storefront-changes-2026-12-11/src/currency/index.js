// Display currency. Product prices come from the API in the store's base currency
// (EUR) and are converted here for display only, with the exchange rates the
// backend fetches and caches (GET /api/currency). Orders are always priced by the
// server; checkout shows the server's converted amounts.
//
// Which currency a visitor sees (first match wins):
//   1. a currency they picked themselves (saved), while the store still offers it
//   2. the store's main currency, chosen in Admin > Currency & language (settings.localization),
//      for every visitor, whatever their country
//   3. EUR (the base currency) while there is no exchange rate for it
// Shoppers can pick among the currencies turned on there that have an exchange rate.
import { useSyncExternalStore } from 'react';
import { preloadSettings, storeLocalization } from '../settings/cache';
// Same backend address as services/api.js (not imported from there, to keep the
// api -> messages -> prices -> currency imports free of cycles)
const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/+$/, '').replace(/\/api$/, '');

export const BASE_CURRENCY = 'EUR';
// The main currency until the store's own choice is known (prices are still stored in BASE_CURRENCY)
export const DEFAULT_CURRENCY = String(import.meta.env.VITE_DEFAULT_CURRENCY || 'EUR').toUpperCase();
const PREF_KEY = 'trendjr_currency'; // { code, manual }
const RATES_KEY = 'trendjr_rates'; // { base, rates, currencies, default, updatedAt, savedAt }
const RATES_MAX_AGE = 6 * 60 * 60 * 1000;

let state = {
  code: DEFAULT_CURRENCY, // the visitor's own choice when `manual`
  manual: false,
  main: DEFAULT_CURRENCY, // the store's main currency
  offered: null, // codes the store offers (null: not known yet, then the API's list counts)
  rates: { [BASE_CURRENCY]: 1 },
  currencies: [{ code: BASE_CURRENCY, decimals: 2 }],
  updatedAt: null,
};
const listeners = new Set();

function set(patch) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

const readJson = (key) => {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
};
const writeJson = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
};

async function getJson(path, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${API_URL}${path}`, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function applyRates(data) {
  if (!data?.rates) return;
  // Rates from another base (a saved set from before the switch to EUR, or a server
  // not updated yet): applying them would misprice every currency, so ignore them
  if (data.base && String(data.base).toUpperCase() !== BASE_CURRENCY) return;
  const currencies = Array.isArray(data.currencies) && data.currencies.length
    ? data.currencies
    : Object.keys(data.rates).map((code) => ({ code, decimals: 2 }));
  const patch = { rates: { ...data.rates, [BASE_CURRENCY]: 1 }, currencies, updatedAt: data.updatedAt || null };
  // The API knows the store's main currency too (used until the settings are loaded)
  if (data.default && !state.offered) patch.main = String(data.default).toUpperCase();
  set(patch);
}

// The rates request index.html starts on a first visit, while the app's code downloads
// (a response can be read once, so only the first caller gets it)
function earlyRates(timeout) {
  const early = typeof window !== 'undefined' ? window.__trendjrRates : null;
  if (!early) return null;
  window.__trendjrRates = null;
  let timer;
  return Promise.race([
    early.then((res) => {
      if (!res?.ok) throw new Error(`HTTP ${res?.status}`);
      return res.json();
    }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeout); }),
  ]).finally(() => clearTimeout(timer));
}

async function loadRates(timeout) {
  try {
    const data = await (earlyRates(timeout) || getJson('/api/currency', timeout));
    applyRates(data);
    writeJson(RATES_KEY, { base: data.base, rates: data.rates, currencies: data.currencies, default: data.default, updatedAt: data.updatedAt, savedAt: Date.now() });
  } catch {
    // keep the cached (or base-only) rates
  }
}

// The store's main currency and the ones shoppers can pick (settings.localization, from
// settings/cache.js storeLocalization()). SiteSettingsProvider calls it again whenever the
// settings change, so a change in the dashboard shows on the next page load.
export function setStoreCurrencies(store) {
  if (!store) return;
  const offered = store.currencies?.length ? store.currencies : null;
  const main = store.defaultCurrency || offered?.[0] || state.main;
  if (main === state.main && JSON.stringify(offered) === JSON.stringify(state.offered)) return;
  set({ main, offered });
}

// Called once before the first render. Waits only when nothing is cached yet,
// and never longer than a couple of seconds (prices then show in EUR first).
export async function initCurrency() {
  let cached = readJson(RATES_KEY);
  // Saved rates from before the switch to EUR are for another base: forget them and
  // fetch fresh ones instead of showing other currencies with wrong rates
  if (cached?.base && String(cached.base).toUpperCase() !== BASE_CURRENCY) cached = null;
  if (cached?.rates) applyRates(cached);
  const pref = readJson(PREF_KEY);
  if (pref?.code && pref.manual) {
    set({ code: String(pref.code).toUpperCase(), manual: true });
  } else {
    // No own choice: the store's main currency (also replaces a currency that was
    // detected from the country on an earlier visit)
    writeJson(PREF_KEY, { code: null, manual: false });
  }

  // The store's choice: from the last visit at once, else from the first settings load
  const waits = [preloadSettings().then(() => setStoreCurrencies(storeLocalization()))];
  const ratesFresh = cached?.savedAt && Date.now() - cached.savedAt < RATES_MAX_AGE;
  // No saved rates: wait for them. Saved ones: use them now, refresh in the background.
  if (!cached?.rates) waits.push(loadRates(2500));
  else if (!ratesFresh) loadRates(8000);

  await Promise.allSettled(waits);
}

// New rates fetched on request (Admin > Currency & language, POST /api/admin/currency/refresh)
export function updateRates(data) {
  if (!data?.rates) return;
  if (data.base && String(data.base).toUpperCase() !== BASE_CURRENCY) return;
  set({ rates: { ...data.rates, [BASE_CURRENCY]: 1 }, updatedAt: data.updatedAt || state.updatedAt });
  const cached = readJson(RATES_KEY);
  if (cached?.rates) writeJson(RATES_KEY, { ...cached, rates: data.rates, updatedAt: data.updatedAt, savedAt: Date.now() });
}

// A visitor's own choice: saved and never replaced by detection
export function setCurrency(code) {
  const upper = String(code).toUpperCase();
  writeJson(PREF_KEY, { code: upper, manual: true });
  set({ code: upper, manual: true });
}

// The admin dashboard works in the store's own (base) currency: revenue, product
// prices and coupons are all stored in it
const inAdmin = () => typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');

export const getCurrencyState = () => state;

// The currencies shoppers can pick right now: offered by the store and with a rate
export function offeredCurrencies(s = state) {
  if (!s.offered) return s.currencies.filter((c) => s.rates[c.code]);
  return s.offered.filter((code) => s.rates[code]).map((code) => ({ code, decimals: currencyDecimals(code) }));
}

// The currency prices are shown in right now: the visitor's own choice while the store
// offers it, else the store's main currency (EUR without a rate)
export function displayCurrency() {
  if (inAdmin()) return BASE_CURRENCY;
  const offered = (code) => Boolean(state.rates[code]) && (!state.offered || state.offered.includes(code));
  if (state.manual && offered(state.code)) return state.code;
  return state.rates[state.main] ? state.main : BASE_CURRENCY;
}

export function currencyDecimals(code) {
  const known = state.currencies.find((c) => c.code === code)?.decimals;
  if (Number.isInteger(known)) return known;
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits;
  } catch {
    return 2;
  }
}

// Base amount -> display currency, rounded like the server does (unit prices first)
export function convertPrice(value, code = displayCurrency()) {
  const amount = Number(value) || 0;
  const rate = code === BASE_CURRENCY ? 1 : state.rates[code];
  if (!rate) return amount;
  const factor = 10 ** currencyDecimals(code);
  return Math.round(amount * rate * factor) / factor;
}

// Sum of cart lines in the display currency: each unit price converted, then multiplied
export function convertLines(lines) {
  const code = displayCurrency();
  return lines.reduce((sum, line) => sum + convertPrice(line.price, code) * line.quantity, 0);
}

export function useCurrency() {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    () => state,
  );
}
