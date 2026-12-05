// PayPal Checkout (Orders API v2). Needs a REST app from developer.paypal.com > Apps &
// Credentials. Sandbox and Live are separate apps with their own Client ID and Secret: both
// pairs can be saved (Admin > Payments), and paypalMode says which one checkout uses
// (utils/payments/index.js puts that pair in settings.paypalClientId / paypalClientSecret).
// The customer approves on PayPal's page; this server then captures the payment (on return
// to the order page, or from the webhook if the customer closes the window first).
//
// Webhook (recommended): in the same app > Webhooks > Add webhook
//   URL: <PUBLIC_API_URL>/api/payments/webhooks/paypal
//   Events: Checkout order approved, Payment capture completed / denied / pending / refunded
// A webhook only makes this server ask PayPal again, so its content is never trusted.
const crypto = require("crypto");
const { request, PaymentError, decimalString, localeFor } = require("./common");

const BASE = { live: "https://api-m.paypal.com", sandbox: "https://api-m.sandbox.paypal.com" };
// Currencies PayPal takes (CNY and MYR only inside China / Malaysia, left out)
const CURRENCIES = ["AUD", "BRL", "CAD", "CZK", "DKK", "EUR", "HKD", "HUF", "ILS", "JPY", "MXN", "TWD", "NZD", "NOK", "PHP", "PLN", "GBP", "SGD", "SEK", "CHF", "THB", "USD"];
const NO_DECIMALS = new Set(["HUF", "JPY", "TWD"]);

const base = (s) => BASE[s.paypalMode === "live" ? "live" : "sandbox"];
const configured = (s) => Boolean(s.paypalClientId && s.paypalClientSecret);
const mode = (s) => (s.paypalMode === "live" ? "live" : "sandbox");

// The settings with the key pair of another environment (a payment made in Sandbox is checked
// with the Sandbox keys after the shop went Live). null when that pair isn't saved.
function forMode(settings, wanted) {
  const m = wanted === "live" ? "live" : "sandbox";
  const pair = settings.paypalKeys?.[m];
  if (!pair?.clientId || !pair?.clientSecret) return m === mode(settings) && configured(settings) ? settings : null;
  return { ...settings, paypalMode: m, paypalClientId: pair.clientId, paypalClientSecret: pair.clientSecret };
}

// Access tokens are kept until shortly before they expire (per app and secret)
const tokens = new Map();
async function accessToken(settings) {
  const key = crypto.createHash("sha256").update(`${mode(settings)}|${settings.paypalClientId}|${settings.paypalClientSecret}`).digest("hex");
  const cached = tokens.get(key);
  if (cached && cached.expiresAt > Date.now() + 60000) return cached;
  const basic = Buffer.from(`${settings.paypalClientId}:${settings.paypalClientSecret}`).toString("base64");
  const data = await request("PayPal", `${base(settings)}/v1/oauth2/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  const entry = { token: data.access_token, appId: data.app_id || null, expiresAt: Date.now() + (Number(data.expires_in) || 300) * 1000 };
  tokens.set(key, entry);
  return entry;
}

async function call(settings, method, path, body, extraHeaders = {}) {
  const { token } = await accessToken(settings);
  return request("PayPal", `${base(settings)}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=representation", ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// "Germany", "Deutschland", "Allemagne", "ألمانيا", "DE" -> "DE" (null when unknown)
let countryNames = null;
function countryCode(text) {
  const value = String(text || "").trim();
  if (/^[A-Za-z]{2}$/.test(value)) return value.toUpperCase();
  if (!countryNames) {
    countryNames = new Map();
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const lang of ["en", "de", "fr", "es", "ar"]) {
      let names;
      try { names = new Intl.DisplayNames([lang], { type: "region", fallback: "none" }); } catch { continue; }
      for (const a of letters) {
        for (const b of letters) {
          const name = names.of(a + b);
          if (name) countryNames.set(name.toLocaleLowerCase(), a + b);
        }
      }
    }
  }
  return countryNames.get(value.toLocaleLowerCase()) || null;
}

// The order's delivery address for PayPal (Seller Protection needs it), when its country is known
function shippingFor(order) {
  const a = order.shippingAddress || {};
  const country = countryCode(a.country);
  if (!country || !a.address || !a.city) return null;
  return {
    name: { full_name: String(a.fullName || "").slice(0, 300) },
    address: {
      address_line_1: String(a.address).slice(0, 300),
      admin_area_2: String(a.city).slice(0, 120),
      ...(a.postalCode ? { postal_code: String(a.postalCode).slice(0, 60) } : {}),
      country_code: country,
    },
  };
}

// PayPal refused the delivery address (e.g. a postal code it doesn't accept for the country)
const ADDRESS_ISSUES = /SHIPPING|ADDRESS|POSTAL_CODE|CITY_REQUIRED|INVALID_COUNTRY_CODE/i;
function addressRefused(err) {
  if (err?.providerStatus !== 422 && err?.providerStatus !== 400) return false;
  return (err.data?.details || []).some((d) => ADDRESS_ISSUES.test(d.issue || "") || /\/shipping\//i.test(d.field || ""));
}

async function createCheckout(args) {
  const shipping = shippingFor(args.order);
  try {
    return await createPayPalOrder(args, shipping);
  } catch (err) {
    if (!shipping || !addressRefused(err)) throw err;
    // The payment matters more than PayPal's copy of the address: the order keeps it anyway
    console.warn(`PayPal refused the delivery address of ${args.order.orderNumber} (${err.issue || err.providerMessage}): paying without it`);
    return createPayPalOrder(args, null);
  }
}

async function createPayPalOrder({ settings, order, amount, returnUrl, cancelUrl, lang, storeName, attempt }, shipping) {
  const locale = localeFor("paypal", lang);
  const data = await call(settings, "POST", "/v2/checkout/orders", {
    intent: "CAPTURE",
    purchase_units: [{
      reference_id: order.orderNumber,
      custom_id: String(order._id),
      invoice_id: order.orderNumber, // PayPal refuses a second payment of the same invoice
      description: `${storeName} ${order.orderNumber}`.slice(0, 127),
      amount: { currency_code: amount.currency, value: decimalString(amount.value, amount.currency, NO_DECIMALS.has(amount.currency) ? 0 : 2) },
      ...(shipping ? { shipping } : {}),
    }],
    payment_source: {
      paypal: {
        experience_context: {
          brand_name: String(storeName).slice(0, 127),
          ...(locale ? { locale } : {}),
          shipping_preference: shipping ? "SET_PROVIDED_ADDRESS" : "NO_SHIPPING",
          user_action: "PAY_NOW",
          return_url: returnUrl,
          cancel_url: cancelUrl,
        },
      },
    },
  }, { "PayPal-Request-Id": `order-${order._id}-${attempt}${shipping ? "" : "-noaddress"}` });
  const link = (data.links || []).find((l) => l.rel === "payer-action" || l.rel === "approve");
  if (!link?.href) throw new PaymentError(502, "PayPal did not return a payment page");
  return { id: data.id, url: link.href };
}

const CAPTURE_STATE = { COMPLETED: "paid", PARTIALLY_REFUNDED: "paid", PENDING: "processing", DECLINED: "failed", FAILED: "failed", REFUNDED: "refunded" };

function resultOf(data) {
  const unit = data.purchase_units?.[0] || {};
  const capture = unit.payments?.captures?.[0];
  let state = "open"; // CREATED, SAVED, PAYER_ACTION_REQUIRED, APPROVED (not captured yet)
  if (data.status === "COMPLETED") state = CAPTURE_STATE[capture?.status] || "processing";
  else if (data.status === "VOIDED") state = "cancelled";
  return {
    provider: "paypal",
    state,
    approved: data.status === "APPROVED",
    reference: data.id,
    orderId: unit.custom_id || capture?.custom_id || null,
    transactionId: capture?.id || null,
    method: data.payment_source ? Object.keys(data.payment_source)[0] : "paypal",
    amount: Number(capture?.amount?.value ?? unit.amount?.value) || null,
    currency: capture?.amount?.currency_code || unit.amount?.currency_code || null,
  };
}

// capture: take the money when the customer approved (not for cancelled orders)
async function fetchStatus(reference, settings, { capture = false } = {}) {
  const id = encodeURIComponent(reference);
  let data = await call(settings, "GET", `/v2/checkout/orders/${id}`);
  if (data.status === "APPROVED" && capture) {
    try {
      data = await call(settings, "POST", `/v2/checkout/orders/${id}/capture`, {}, { "PayPal-Request-Id": `capture-${reference}` });
    } catch (err) {
      if (err.issue === "ORDER_ALREADY_CAPTURED") data = await call(settings, "GET", `/v2/checkout/orders/${id}`);
      // The customer's card or bank refused: they can pay again (a new PayPal order)
      else if (err.issue === "INSTRUMENT_DECLINED" || err.issue === "PAYER_ACTION_REQUIRED" || err.providerStatus === 422) {
        return { ...resultOf(data), state: "failed", approved: false };
      } else throw err;
    }
  }
  return resultOf(data);
}

// An unfinished PayPal order can't be paid without this server capturing it: nothing to close
const cancel = async () => true;

// "Test the keys" (Admin > Payments). Keys of the other environment are the usual mistake:
// then the answer says so, instead of PayPal's "Client Authentication failed".
async function test(settings) {
  try {
    const { appId } = await accessToken(settings);
    return { ok: true, mode: mode(settings), account: appId, methods: [] };
  } catch (err) {
    if (err.providerStatus !== 401 && err.issue !== "invalid_client" && !/invalid_client|authentication failed/i.test(err.providerMessage || "")) throw err;
    const other = mode(settings) === "live" ? "sandbox" : "live";
    const works = await accessToken({ ...settings, paypalMode: other }).then(() => true, () => false);
    if (works) {
      err.providerMessage = other === "live"
        ? "These are Live keys, not Sandbox keys. Paste them into the Live fields (or create a Sandbox app for testing)."
        : "These are Sandbox keys, not Live keys. Paste them into the Sandbox fields, or copy the keys of your Live app (developer.paypal.com > Apps & Credentials > Live).";
    } else {
      err.providerMessage = `PayPal does not accept this Client ID and Secret (${err.providerMessage || "Client Authentication failed"}). Copy both again from the same app in developer.paypal.com > Apps & Credentials > ${mode(settings) === "live" ? "Live" : "Sandbox"}.`;
    }
    throw err;
  }
}

module.exports = {
  id: "paypal",
  label: "PayPal",
  currencies: CURRENCIES,
  supportsCurrency: (code) => CURRENCIES.includes(String(code || "").toUpperCase()),
  configured,
  mode,
  forMode,
  createCheckout,
  fetchStatus,
  cancel,
  test,
  countryCode,
};
