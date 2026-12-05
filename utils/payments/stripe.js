// Stripe Checkout (hosted payment page). No payment_method_types are sent, so Stripe shows
// every method turned on in the Stripe Dashboard (Settings > Payment methods) that fits the
// currency and the customer's country: cards, Apple Pay, Google Pay, Link, SEPA Direct
// Debit, Klarna, iDEAL, Bancontact, EPS, Przelewy24, PayPal… Only the secret key is needed.
//
// Webhook (optional but recommended, for slow methods like SEPA Direct Debit):
//   Stripe Dashboard > Developers > Webhooks > Add endpoint
//   URL: <PUBLIC_API_URL>/api/payments/webhooks/stripe
//   Events: checkout.session.completed, checkout.session.async_payment_succeeded,
//           checkout.session.async_payment_failed, checkout.session.expired, charge.refunded
//   Then paste its signing secret (whsec_…).
const crypto = require("crypto");
const { request, PaymentError, localeFor } = require("./common");

const API = "https://api.stripe.com/v1";
// Pinned, so a change of the account's default API version can't change these answers
const API_VERSION = "2024-06-20";

// Stripe takes amounts in the smallest unit; these currencies have no or three decimals
const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

function toMinor(value, currency) {
  const code = currency.toUpperCase();
  if (ZERO_DECIMAL.has(code)) return Math.round(value);
  if (THREE_DECIMAL.has(code)) return Math.round(value * 100) * 10; // the last digit must be 0
  return Math.round(value * 100);
}
function fromMinor(amount, currency) {
  if (amount === undefined || amount === null) return null;
  const code = String(currency || "").toUpperCase();
  if (ZERO_DECIMAL.has(code)) return amount;
  return amount / (THREE_DECIMAL.has(code) ? 1000 : 100);
}

// { a: { b: 1 }, list: [{ c: 2 }], expand: ["x"] } -> a[b]=1&list[0][c]=2&expand[]=x
function encode(params, prefix = "", out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === "") continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        if (item && typeof item === "object") encode(item, `${name}[${i}]`, out);
        else out.append(`${name}[]`, String(item));
      });
    } else if (typeof value === "object") encode(value, name, out);
    else out.append(name, String(value));
  }
  return out;
}

function call(settings, method, path, params, { idempotencyKey } = {}) {
  const headers = { Authorization: `Bearer ${settings.stripeSecretKey}`, "Stripe-Version": API_VERSION };
  let url = `${API}${path}`;
  let body;
  if (method === "GET") {
    const query = encode(params).toString();
    if (query) url += `?${query}`;
  } else {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    body = encode(params).toString();
  }
  return request("Stripe", url, { method, headers, body });
}

const configured = (s) => Boolean(s.stripeSecretKey);
const mode = (s) => (/_live_/.test(s.stripeSecretKey || "") ? "live" : "test");

async function createCheckout({ settings, order, amount, returnUrl, cancelUrl, customer, lang, storeName, expiresAt, attempt }) {
  const meta = { orderId: String(order._id), orderNumber: order.orderNumber };
  const session = await call(settings, "POST", "/checkout/sessions", {
    mode: "payment",
    client_reference_id: String(order._id),
    customer_email: customer?.email,
    success_url: returnUrl,
    cancel_url: cancelUrl,
    locale: localeFor("stripe", lang) || "auto",
    line_items: [{
      quantity: 1,
      price_data: {
        currency: amount.currency.toLowerCase(),
        unit_amount: toMinor(amount.value, amount.currency),
        product_data: { name: `${storeName} · ${order.orderNumber}` },
      },
    }],
    metadata: meta,
    payment_intent_data: { description: `${storeName} ${order.orderNumber}`, metadata: meta },
    // 30 minutes to 24 hours from now (Stripe's limits)
    expires_at: expiresAt ? Math.floor(expiresAt.getTime() / 1000) : undefined,
  }, { idempotencyKey: `checkout-${order._id}-${attempt}` });
  if (!session.url) throw new PaymentError(502, "Stripe did not return a payment page");
  return { id: session.id, url: session.url };
}

// open: not finished · processing: finished, money on its way (SEPA Direct Debit…) ·
// paid · failed · cancelled (expired) · refunded (fully)
async function fetchStatus(reference, settings) {
  const s = await call(settings, "GET", `/checkout/sessions/${encodeURIComponent(reference)}`, {
    expand: ["payment_intent.payment_method", "payment_intent.latest_charge"],
  });
  const intent = s.payment_intent && typeof s.payment_intent === "object" ? s.payment_intent : null;
  const charge = intent?.latest_charge && typeof intent.latest_charge === "object" ? intent.latest_charge : null;
  let state;
  if (s.status === "expired") state = "cancelled";
  else if (s.status === "open") state = "open";
  else if (s.payment_status === "paid" || s.payment_status === "no_payment_required") state = charge?.refunded ? "refunded" : "paid";
  else if (intent && ["requires_payment_method", "canceled"].includes(intent.status)) state = "failed";
  else state = "processing";
  return {
    provider: "stripe",
    state,
    reference: s.id,
    orderId: s.client_reference_id || s.metadata?.orderId || null,
    transactionId: intent?.id || (typeof s.payment_intent === "string" ? s.payment_intent : null),
    method: intent?.payment_method?.type || null,
    amount: fromMinor(s.amount_total, s.currency),
    currency: s.currency ? s.currency.toUpperCase() : null,
  };
}

// Closes an unfinished payment page, so it can't be paid any more (false when it is not open)
async function cancel(reference, settings) {
  try {
    await call(settings, "POST", `/checkout/sessions/${encodeURIComponent(reference)}/expire`, {});
    return true;
  } catch {
    return false;
  }
}

// Stripe-Signature: t=<time>,v1=<hex hmac>[,v1=…]. Signed text: "<t>.<raw body>".
function verifySignature(rawBody, header, secret, toleranceSeconds = 300) {
  const parts = String(header || "").split(",").map((part) => part.trim().split("="));
  const timestamp = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v || "");
  if (!timestamp || !signatures.length || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
  const match = signatures.some((sig) => sig.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
  return match && Math.abs(Date.now() / 1000 - Number(timestamp)) <= toleranceSeconds;
}

// Admin "Test": the key works; the account's name and the methods its checkout offers
async function test(settings) {
  await call(settings, "GET", "/checkout/sessions", { limit: 1 });
  const out = { ok: true, mode: mode(settings), account: null, methods: [] };
  try {
    const account = await call(settings, "GET", "/account");
    out.account = account.settings?.dashboard?.display_name || account.business_profile?.name || account.email || account.id;
  } catch { /* restricted keys may not read the account */ }
  try {
    const { data = [] } = await call(settings, "GET", "/payment_method_configurations", { limit: 20 });
    const config = data.find((c) => c.active && c.is_default) || data.find((c) => c.active && !c.parent) || data[0];
    if (config) {
      out.methods = Object.entries(config)
        .filter(([, value]) => value && typeof value === "object" && value.available === true)
        .map(([key]) => key);
    }
  } catch { /* older accounts: the list is optional */ }
  return out;
}

module.exports = {
  id: "stripe",
  label: "Stripe",
  currencies: null, // any currency Stripe supports (local methods only show for theirs)
  supportsCurrency: () => true,
  configured,
  mode,
  createCheckout,
  fetchStatus,
  cancel,
  verifySignature,
  test,
  toMinor,
  fromMinor,
};
