// Mollie (Payments API v2). One API key (live_… or test_…) from my.mollie.com >
// Developers > API keys. The customer picks a method on Mollie's page: every method active
// in the Mollie dashboard for the amount and currency — cards, PayPal, SEPA Direct Debit,
// bank transfer, Klarna, iDEAL, Bancontact, EPS, Przelewy24, Trustly, Twint…
//
// No webhook setup needed: each payment carries its webhook URL
// (<PUBLIC_API_URL>/api/payments/webhooks/mollie), when that address is public.
const { request, PaymentError, decimalString, localeFor } = require("./common");
const { isPublicUrl } = require("../urls");

const API = "https://api.mollie.com/v2";
// Currencies Mollie takes (EUR for every method; the others for cards, PayPal and a few more)
const CURRENCIES = ["AED", "AUD", "BGN", "BRL", "CAD", "CHF", "CZK", "DKK", "EUR", "GBP", "HKD", "HUF", "ILS", "ISK", "JPY", "MXN", "MYR", "NOK", "NZD", "PHP", "PLN", "RON", "SEK", "SGD", "THB", "TWD", "USD", "ZAR"];

const configured = (s) => Boolean(s.mollieApiKey);
const mode = (s) => (String(s.mollieApiKey || "").startsWith("live_") ? "live" : "test");

function call(settings, method, path, body, extraHeaders = {}) {
  return request("Mollie", `${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${settings.mollieApiKey}`, ...(body ? { "Content-Type": "application/json" } : {}), ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function createCheckout({ settings, order, amount, returnUrl, cancelUrl, webhookUrl, lang, storeName, attempt }) {
  const locale = localeFor("mollie", lang);
  const payment = await call(settings, "POST", "/payments", {
    amount: { currency: amount.currency, value: decimalString(amount.value, amount.currency) },
    description: `${storeName} ${order.orderNumber}`.slice(0, 255),
    redirectUrl: returnUrl,
    cancelUrl,
    // Mollie refuses addresses it can't reach (localhost while testing): then the order page
    // and the background check confirm the payment instead
    ...(isPublicUrl(webhookUrl) ? { webhookUrl } : {}),
    ...(locale ? { locale } : {}),
    metadata: { orderId: String(order._id), orderNumber: order.orderNumber },
  }, { "Idempotency-Key": `payment-${order._id}-${attempt}` });
  const url = payment._links?.checkout?.href;
  if (!url) throw new PaymentError(502, "Mollie did not return a payment page");
  return { id: payment.id, url };
}

async function fetchStatus(reference, settings) {
  const p = await call(settings, "GET", `/payments/${encodeURIComponent(reference)}`);
  let state;
  switch (p.status) {
    case "paid":
      state = p.amountRefunded && Number(p.amountRefunded.value) >= Number(p.amount?.value) ? "refunded" : "paid";
      break;
    case "authorized":
    case "pending":
      state = "processing";
      break;
    // A bank transfer stays "open" until the money arrives (days)
    case "open":
      state = p.method === "banktransfer" ? "processing" : "open";
      break;
    case "failed":
      state = "failed";
      break;
    default: // canceled, expired
      state = "cancelled";
  }
  return {
    provider: "mollie",
    state,
    reference: p.id,
    orderId: p.metadata?.orderId || null,
    transactionId: p.id,
    method: p.method || null,
    amount: p.amount ? Number(p.amount.value) : null,
    currency: p.amount?.currency || null,
  };
}

async function cancel(reference, settings) {
  try {
    await call(settings, "DELETE", `/payments/${encodeURIComponent(reference)}`);
    return true;
  } catch {
    return false; // most methods can't be cancelled once started: Mollie lets them expire
  }
}

async function test(settings) {
  const data = await call(settings, "GET", "/methods");
  const methods = (data._embedded?.methods || []).map((m) => m.id);
  return { ok: true, mode: mode(settings), account: null, methods };
}

module.exports = {
  id: "mollie",
  label: "Mollie",
  currencies: CURRENCIES,
  supportsCurrency: (code) => CURRENCIES.includes(String(code || "").toUpperCase()),
  configured,
  mode,
  createCheckout,
  fetchStatus,
  cancel,
  test,
};
