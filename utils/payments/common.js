// Shared by the payment providers (stripe.js, paypal.js, mollie.js): HTTP calls with a
// time limit and readable errors, and amounts in the form each provider wants.
const { BASE_CURRENCY, currencyDecimals } = require("../../config/currency");

// An error the API can show: the customer sees `message`; the provider's own words stay in
// `providerMessage` (logged, and shown to admins when they test their keys).
class PaymentError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.expose = true;
    Object.assign(this, extra);
  }
}

const START_FAILED = "The payment could not be started. Please try again or choose another payment method.";

// The provider's explanation from an error answer (Stripe, PayPal and Mollie shapes)
function providerMessage(data) {
  return data?.error?.message // Stripe
    || data?.details?.[0]?.description || data?.message // PayPal
    || data?.error_description // PayPal OAuth
    || data?.detail || data?.title // Mollie
    || (typeof data?.error === "string" ? data.error : "")
    || "";
}

// fetch() a provider's JSON API. Throws PaymentError (502 when the provider can't be
// reached or fails, 400 when it refused the request).
async function request(provider, url, { method = "GET", headers = {}, body, timeout = 20000 } = {}) {
  let res;
  try {
    res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout) });
  } catch (err) {
    throw new PaymentError(502, `Could not reach ${provider}. Please try again.`, { providerMessage: err.message });
  }
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 200) };
  }
  if (!res.ok) {
    const detail = providerMessage(data) || `HTTP ${res.status}`;
    throw new PaymentError(res.status >= 500 ? 502 : 400, START_FAILED, {
      provider,
      providerStatus: res.status,
      providerMessage: detail,
      issue: data?.details?.[0]?.issue || data?.error?.code || null,
      data,
    });
  }
  return data;
}

// What the customer pays: the amount and currency they saw at checkout (order.currency),
// else the order total in the store's base currency
function orderAmount(order) {
  const shown = order.currency;
  if (shown?.code && shown.code !== BASE_CURRENCY && typeof shown.total === "number") {
    return { currency: shown.code, value: shown.total };
  }
  return { currency: BASE_CURRENCY, value: Number(order.totalPrice) || 0 };
}

// "12.30" with the currency's decimals (PayPal, Mollie)
function decimalString(value, currency, decimals = currencyDecimals(currency)) {
  return (Math.round(Number(value) * 10 ** decimals) / 10 ** decimals).toFixed(decimals);
}

const sameAmount = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

// Store language -> provider locale, for the providers' own pages
const LOCALES = {
  en: { stripe: "en", paypal: "en-US", mollie: "en_US" },
  de: { stripe: "de", paypal: "de-DE", mollie: "de_DE" },
  fr: { stripe: "fr", paypal: "fr-FR", mollie: "fr_FR" },
  es: { stripe: "es", paypal: "es-ES", mollie: "es_ES" },
  // Arabic: none of the three pages has it; they pick the customer's browser language
  ar: { stripe: "auto" },
};
const localeFor = (provider, lang) => LOCALES[lang]?.[provider];

module.exports = { PaymentError, START_FAILED, request, providerMessage, orderAmount, decimalString, sameAmount, localeFor };
