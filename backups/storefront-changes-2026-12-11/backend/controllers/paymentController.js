// Payments (see utils/payments for how each provider works).
//
// GET  /api/payments/options                 public: what checkout offers (+ bank details)
// POST /api/payments/orders/:id/checkout     owner: { method? } -> { url } of the payment page
// POST /api/payments/orders/:id/verify       owner/admin: asks the provider again -> order
// POST /api/payments/webhooks/stripe         Stripe (signed when a signing secret is set)
// POST /api/payments/webhooks/paypal         PayPal
// POST /api/payments/webhooks/mollie         Mollie (id=tr_…)
// GET  /api/admin/payments                   admin: which providers work, URLs to paste
// POST /api/admin/payments/test              admin: { provider, …keys } -> checks the keys
const mongoose = require("mongoose");
const Order = require("../modules/order");
const baseHttpError = require("../utils/httpError");
const payments = require("../utils/payments");
const { storeUrl, apiUrl, isPublicUrl } = require("../utils/urls");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });
const MASK = "••••••";

async function findOrder(id) {
  if (!mongoose.isValidObjectId(id)) throw httpError(400, "Invalid order id");
  const order = await Order.findById(id);
  if (!order) throw httpError(404, "Order not found");
  return order;
}

// GET /api/payments/options
async function options(req, res) {
  const s = await payments.paymentSettings();
  const ready = payments.readyMethods(s);
  res.json({
    methods: ready.map((id) => ({
      id,
      // Currencies an online method takes (null = any); checkout hides it for others
      currencies: payments.PROVIDERS[id]?.currencies || null,
      ...(payments.PROVIDERS[id] ? { test: payments.PROVIDERS[id].mode(s) !== "live" } : {}),
      // PayPal's Client ID is public (the PayPal button loads PayPal's script with it); the
      // secret never leaves this server
      ...(id === "paypal" ? { clientId: s.paypalClientId } : {}),
    })),
    bankTransfer: ready.includes("bank_transfer")
      ? { holder: s.bankHolder, iban: s.bankIban, bic: s.bankBic, bank: s.bankName, days: s.bankDays }
      : null,
    holdMinutes: s.holdMinutes,
  });
}

// POST /api/payments/orders/:id/checkout   { method?: "stripe" | "paypal" | "mollie" }
async function checkout(req, res) {
  const order = await findOrder(req.params.id);
  if (!order.user.equals(req.user._id)) throw httpError(403, "Not allowed to access this order");
  const method = req.body?.method;
  if (method !== undefined && !payments.isOnline(method)) throw httpError(400, "Choose an online payment method");

  const settings = await payments.paymentSettings();
  const store = storeUrl(req);
  const orderPage = `${store}/orders/${order._id}`;
  const result = await payments.startCheckout(order, {
    method,
    settings,
    lang: req.lang,
    customer: { email: req.user.email, name: order.shippingAddress?.fullName },
    urls: {
      returnUrl: `${orderPage}?payment=return`,
      cancelUrl: `${orderPage}?payment=cancelled`,
      webhookUrl: `${apiUrl(req)}/api/payments/webhooks/${method || order.paymentMethod}`,
    },
  });
  res.json({ url: result.url, order: result.order });
}

// POST /api/payments/orders/:id/verify   (the order page, back from the payment page)
async function verify(req, res) {
  const order = await findOrder(req.params.id);
  if (req.user.role !== "admin" && !order.user.equals(req.user._id)) throw httpError(403, "Not allowed to access this order");
  if (!payments.isOnline(order.paymentMethod) || !order.payment?.reference) return res.json(order);
  try {
    res.json(await payments.refreshPayment(order));
  } catch (err) {
    // The provider can't be reached right now: the page shows the order as it is
    console.warn(`Payment check of ${order.orderNumber} failed:`, err.providerMessage || err.message);
    res.json(order);
  }
}

// ----- webhooks: answered 200 once handled (or unknown), 5xx to have the provider retry -----

// A payment the provider doesn't know (a made-up or mistyped id): nothing to do, and the
// answer is the same as for a real one. Other errors (provider unreachable) make it retry.
const ignoreUnknown = (err) => {
  if (err?.providerStatus === 404) return null;
  throw err;
};

async function stripeWebhook(req, res) {
  const settings = await payments.paymentSettings();
  if (!settings.stripeSecretKey) return res.status(200).json({ received: false });
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body || {}));
  if (settings.stripeWebhookSecret
    && !payments.PROVIDERS.stripe.verifySignature(raw, req.get("stripe-signature"), settings.stripeWebhookSecret)) {
    throw httpError(400, "Invalid Stripe signature");
  }
  let event;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    throw httpError(400, "Invalid JSON");
  }
  const object = event?.data?.object || {};
  if (typeof event?.type === "string" && event.type.startsWith("checkout.session.")) {
    await payments.syncReference("stripe", object.id, settings).catch(ignoreUnknown);
  } else if (event?.type === "charge.refunded" && typeof object.payment_intent === "string") {
    const order = await Order.findOne({ "payment.transactionId": object.payment_intent });
    if (order) await payments.refreshPayment(order, settings).catch(ignoreUnknown);
  }
  res.json({ received: true });
}

async function paypalWebhook(req, res) {
  const settings = await payments.paymentSettings();
  const type = String(req.body?.event_type || "");
  const resource = req.body?.resource || {};
  if (type.startsWith("CHECKOUT.ORDER.")) {
    await payments.syncReference("paypal", resource.id, settings).catch(ignoreUnknown);
  } else if (type.startsWith("PAYMENT.CAPTURE.")) {
    let reference = resource.supplementary_data?.related_ids?.order_id;
    if (!reference) {
      // A refund names its capture ("up" link): find the order by the capture id
      const captureId = (resource.links || []).map((l) => /\/captures\/([A-Z0-9]+)/i.exec(l.href || "")?.[1]).find(Boolean);
      const order = captureId && (await Order.findOne({ "payment.transactionId": captureId }));
      reference = order?.payment?.reference;
    }
    if (reference) await payments.syncReference("paypal", reference, settings).catch(ignoreUnknown);
  }
  res.json({ received: true });
}

async function mollieWebhook(req, res) {
  const id = req.body?.id;
  if (typeof id === "string" && /^tr_\w{4,40}$/.test(id)) {
    await payments.syncReference("mollie", id, await payments.paymentSettings()).catch(ignoreUnknown);
  }
  res.status(200).end(); // also for unknown ids, so nothing can be learned from the answer
}

// ----- admin -----

// GET /api/admin/payments
async function adminStatus(req, res) {
  const s = await payments.paymentSettings();
  const ready = payments.readyMethods(s);
  const api = apiUrl(req);
  const providers = {};
  for (const [id, provider] of Object.entries(payments.PROVIDERS)) {
    providers[id] = {
      enabled: Boolean(s[id]),
      configured: provider.configured(s),
      ready: ready.includes(id),
      mode: provider.configured(s) ? provider.mode(s) : null,
      currencies: provider.currencies,
      webhookUrl: `${api}/api/payments/webhooks/${id}`,
    };
  }
  providers.stripe.webhookSecret = Boolean(s.stripeWebhookSecret);
  // PayPal: which environments have a full key pair (the mode picks the one checkout uses)
  providers.paypal.keys = {
    sandbox: Boolean(s.paypalKeys?.sandbox?.clientId && s.paypalKeys?.sandbox?.clientSecret),
    live: Boolean(s.paypalKeys?.live?.clientId && s.paypalKeys?.live?.clientSecret),
  };
  providers.paypal.selectedMode = s.paypalMode;
  res.json({
    providers,
    ready,
    sources: s.sources,
    storeUrl: storeUrl(req),
    apiUrl: api,
    // Providers can't reach a local address: webhooks only work once the API is online
    apiPublic: isPublicUrl(api),
  });
}

// POST /api/admin/payments/test   { provider, stripeSecretKey? | paypalMode?, paypalClientId?, paypalClientSecret? | mollieApiKey? }
// Keys typed in the form are tested before saving; "••••••" (or nothing) means the saved one.
// PayPal: paypalMode (sandbox | live, default the saved mode) says which pair is tested; the
// typed Client ID / Secret belong to that environment.
async function adminTest(req, res) {
  const id = req.body?.provider;
  const provider = payments.PROVIDERS[id];
  if (!provider) throw httpError(400, "Unknown payment provider");
  const saved = await payments.paymentSettings();
  const typed = (key) => {
    const value = req.body?.[key];
    return typeof value === "string" && value.trim() && value !== MASK ? value.trim() : saved[key];
  };
  const paypalMode = req.body?.paypalMode === "live" ? "live" : req.body?.paypalMode === "sandbox" ? "sandbox" : saved.paypalMode;
  const paypalSaved = saved.paypalKeys?.[paypalMode] || {};
  const typedPayPal = (key, fallback) => {
    const value = req.body?.[key];
    return typeof value === "string" && value.trim() && value !== MASK ? value.trim() : fallback || "";
  };
  const settings = {
    ...saved,
    stripeSecretKey: typed("stripeSecretKey"),
    paypalMode,
    paypalClientId: typedPayPal("paypalClientId", paypalSaved.clientId),
    paypalClientSecret: typedPayPal("paypalClientSecret", paypalSaved.clientSecret),
    mollieApiKey: typed("mollieApiKey"),
  };
  if (!provider.configured(settings)) throw httpError(400, "Enter the keys first");
  try {
    res.json(await provider.test(settings));
  } catch (err) {
    // The admin sees the provider's own words (e.g. "Invalid API Key provided")
    res.json({ ok: false, mode: provider.mode(settings), error: err.providerMessage || err.message });
  }
}

module.exports = { options, checkout, verify, stripeWebhook, paypalWebhook, mollieWebhook, adminStatus, adminTest };
