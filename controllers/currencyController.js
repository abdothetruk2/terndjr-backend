// Display currencies: country detection, supported currencies, exchange rates and conversion.
// Product prices stay in the base currency in the database; these endpoints only convert.
// Which currencies shoppers see, and the main one, are chosen in the dashboard
// (Admin > Currency & language, settings.localization).
const httpError = require("../utils/httpError");
const v = require("../utils/validate");
const events = require("../utils/events");
const {
  BASE_CURRENCY, SUPPORTED_CURRENCIES, COUNTRY_CURRENCY,
  currencyDecimals, currencyForCountry, isSupportedCurrency,
} = require("../config/currency");
const { getPublicRates, rateFor, convertAmount, refresh } = require("../utils/exchangeRates");
const { detectCountry } = require("../utils/geo");
const { readSettings } = require("./settingsController");

// The dashboard's choices, read at most every 30 s (and again right after a save)
let storeChoice = null; // { value: { defaultCurrency, currencies }, at }
events.on("settings:updated", () => { storeChoice = null; });
async function storeCurrencies() {
  if (!storeChoice || Date.now() - storeChoice.at > 30 * 1000) {
    const { localization } = await readSettings();
    storeChoice = { value: { defaultCurrency: localization.defaultCurrency, currencies: localization.currencies }, at: Date.now() };
  }
  return storeChoice.value;
}

// The currencies shoppers can pick: turned on in the dashboard and with a rate right now.
// main: the store's main currency, else the first one offered.
async function offeredCurrencies(rates) {
  const choice = await storeCurrencies();
  const currencies = SUPPORTED_CURRENCIES
    .filter((code) => rates[code] && choice.currencies.includes(code))
    .map((code) => ({ code, decimals: currencyDecimals(code) }));
  const main = currencies.some((c) => c.code === choice.defaultCurrency) ? choice.defaultCurrency : currencies[0]?.code || BASE_CURRENCY;
  return { currencies, main };
}

// GET /api/currency  - everything the store needs at start-up in one request
// -> { base, rates, …, default: the store's main currency, currencies: [{ code, decimals }] }
async function getCurrencyConfig(req, res) {
  const rates = await getPublicRates();
  const { currencies, main } = await offeredCurrencies(rates.rates);
  res.set("Cache-Control", "public, max-age=300");
  res.json({ ...rates, default: main, currencies });
}

// GET /api/currency/currencies
async function getCurrencies(req, res) {
  const rates = await getPublicRates();
  const { currencies, main } = await offeredCurrencies(rates.rates);
  res.json({ base: BASE_CURRENCY, default: main, currencies, countries: COUNTRY_CURRENCY });
}

// GET /api/currency/rates
async function getExchangeRates(req, res) {
  res.set("Cache-Control", "public, max-age=300");
  res.json(await getPublicRates());
}

// GET /api/currency/detect  -> { country, currency, source }
// The currency of the visitor's country when the store offers it, else the main currency
async function detectCurrency(req, res) {
  const { country, source } = await detectCountry(req);
  const { currencies, main } = await offeredCurrencies((await getPublicRates()).rates);
  const mapped = currencyForCountry(country);
  const offered = mapped && currencies.some((c) => c.code === mapped);
  res.set("Cache-Control", "private, no-store");
  res.json({
    country,
    currency: offered ? mapped : main,
    source: offered ? source : "default",
  });
}

// GET /api/currency/convert?amount=10&to=EGP[&from=USD]
async function convert(req, res) {
  const amount = v.number(req.query.amount, "amount", { required: true, min: 0, max: 1e9 });
  const to = String(req.query.to || "").toUpperCase();
  const from = String(req.query.from || BASE_CURRENCY).toUpperCase();
  if (!isSupportedCurrency(to)) throw httpError(400, `to must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`);
  if (!isSupportedCurrency(from)) throw httpError(400, `from must be one of: ${SUPPORTED_CURRENCIES.join(", ")}`);
  const [rateTo, rateFrom] = await Promise.all([rateFor(to), rateFor(from)]);
  if (!rateTo || !rateFrom) throw httpError(503, "Exchange rates are not available right now");
  const rate = rateTo / rateFrom;
  const rates = await getPublicRates();
  res.json({ amount, from, to, rate, converted: convertAmount(amount, rate, to), updatedAt: rates.updatedAt });
}

// POST /api/admin/currency/refresh  (admin) - fetch new rates now
async function refreshRates(req, res) {
  await refresh();
  res.json(await getPublicRates());
}

module.exports = { getCurrencyConfig, getCurrencies, getExchangeRates, detectCurrency, convert, refreshRates };
