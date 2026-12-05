// Checkout payment methods: cash on delivery, bank transfer, and online payments through
// Stripe, PayPal and Mollie (one file per provider in this folder, same functions in each).
//
// Keys: Admin > Payments (settings.payments); an empty field falls back to .env
// (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, PAYPAL_MODE, PAYPAL_SANDBOX_CLIENT_ID,
// PAYPAL_SANDBOX_CLIENT_SECRET, PAYPAL_LIVE_CLIENT_ID, PAYPAL_LIVE_CLIENT_SECRET, MOLLIE_API_KEY).
// PayPal keeps a key pair for Sandbox and one for Live; paypalMode picks the one checkout uses,
// and an order is always checked with the pair it was paid with (payment.mode).
//
// Rule: a browser never tells this server that an order is paid. The server always asks the
// provider itself — when the customer comes back to the order page, when a webhook arrives
// (a webhook only says "look again") and every few minutes in the background (reconcile).
const mongoose = require("mongoose");
const Order = require("../../modules/order");
const Setting = require("../../modules/setting");
const events = require("../events");
const cache = require("../cache");
const { DEFAULTS } = require("../../config/settingsSchema");
const { PaymentError, orderAmount, sameAmount } = require("./common");
const stripe = require("./stripe");
const paypal = require("./paypal");
const mollie = require("./mollie");

const PROVIDERS = { stripe, paypal, mollie };
const ONLINE_METHODS = Object.keys(PROVIDERS);
const METHODS = ["cash", "bank_transfer", ...ONLINE_METHODS];

const NOT_AVAILABLE = "This payment method is not available right now. Please choose another one.";
const WRONG_CURRENCY = "This payment method can't take payments in this currency. Please choose another payment method.";

const env = (name) => String(process.env[name] || "").trim();

// PayPal's two key pairs from the saved settings, else from .env. PAYPAL_CLIENT_ID and
// PAYPAL_CLIENT_SECRET (the older names) count for the environment in PAYPAL_MODE.
function paypalKeyPairs(saved) {
  const envMode = env("PAYPAL_MODE") === "live" ? "live" : "sandbox";
  const pair = (mode, Mode, MODE) => {
    const idKey = `paypal${Mode}ClientId`;
    const secretKey = `paypal${Mode}ClientSecret`;
    const fromEnv = (name) => env(`PAYPAL_${MODE}_${name}`) || (envMode === mode ? env(`PAYPAL_${name}`) : "");
    return {
      clientId: saved[idKey] || fromEnv("CLIENT_ID"),
      clientSecret: saved[secretKey] || fromEnv("CLIENT_SECRET"),
      sources: {
        [idKey]: saved[idKey] ? "settings" : fromEnv("CLIENT_ID") ? "env" : null,
        [secretKey]: saved[secretKey] ? "settings" : fromEnv("CLIENT_SECRET") ? "env" : null,
      },
    };
  };
  return { sandbox: pair("sandbox", "Sandbox", "SANDBOX"), live: pair("live", "Live", "LIVE") };
}

// Saved settings over the defaults; empty key fields filled from .env
async function paymentSettings() {
  const doc = await Setting.findOne({ key: "site" }, { payments: 1, branding: 1 }).lean();
  const saved = { ...DEFAULTS.payments, ...(doc?.payments || {}) };
  const from = (value, name) => (value ? "settings" : env(name) ? "env" : null);
  const paypalKeys = paypalKeyPairs(saved);
  // PAYPAL_MODE counts until the mode is saved in Admin > Payments
  const paypalMode = doc?.payments?.paypalMode || (env("PAYPAL_MODE") === "live" ? "live" : "sandbox");
  return {
    ...saved,
    stripeSecretKey: saved.stripeSecretKey || env("STRIPE_SECRET_KEY"),
    stripeWebhookSecret: saved.stripeWebhookSecret || env("STRIPE_WEBHOOK_SECRET"),
    paypalMode,
    paypalKeys: { sandbox: paypalKeys.sandbox, live: paypalKeys.live },
    // The pair checkout uses now (utils/payments/paypal.js reads these two)
    paypalClientId: paypalKeys[paypalMode].clientId,
    paypalClientSecret: paypalKeys[paypalMode].clientSecret,
    mollieApiKey: saved.mollieApiKey || env("MOLLIE_API_KEY"),
    storeName: doc?.branding?.siteName?.trim() || env("STORE_NAME") || "Trend Jr",
    // Where each key comes from (Admin > Payments shows it)
    sources: {
      stripeSecretKey: from(saved.stripeSecretKey, "STRIPE_SECRET_KEY"),
      stripeWebhookSecret: from(saved.stripeWebhookSecret, "STRIPE_WEBHOOK_SECRET"),
      ...paypalKeys.sandbox.sources,
      ...paypalKeys.live.sources,
      mollieApiKey: from(saved.mollieApiKey, "MOLLIE_API_KEY"),
    },
  };
}

// The settings to check one of the order's payments with: for PayPal the key pair of the
// environment it was paid in (an order paid in Sandbox stays checkable after going Live)
function settingsForPayment(payment, settings) {
  const provider = PROVIDERS[payment?.provider];
  if (!provider?.forMode || !payment?.mode) return settings;
  return provider.forMode(settings, payment.mode) || settings;
}

// What checkout offers now: turned on, and (for providers) with keys
function readyMethods(s) {
  return [
    s.cod && "cash",
    s.bankTransfer && s.bankIban && s.bankHolder && "bank_transfer",
    ...ONLINE_METHODS.filter((id) => s[id] && PROVIDERS[id].configured(s)),
  ].filter(Boolean);
}

const isOnline = (method) => ONLINE_METHODS.includes(method);

// Before an order is saved (orderController.createOrder): the method can be used now
function assertMethodReady(method, settings) {
  if (!METHODS.includes(method) || !readyMethods(settings).includes(method)) throw new PaymentError(400, NOT_AVAILABLE);
}
function assertCurrency(method, currency) {
  if (isOnline(method) && !PROVIDERS[method].supportsCurrency(currency)) throw new PaymentError(400, WRONG_CURRENCY);
}

const PAYMENT_STATUS = { paid: "paid", refunded: "refunded", failed: "failed", cancelled: "failed" };

// Saves what a provider said about one of the order's payments and returns the order.
// The current attempt updates everything; an earlier attempt only counts when it was paid
// (the customer paid in a tab opened before) — then that payment is what's on the order.
// Never turns a paid order back into unpaid; only "refunded" follows "paid".
async function applyResult(order, result) {
  if (!result) return order;
  const current = result.reference === order.payment?.reference;
  if (!current && result.state !== "paid") return order;

  const now = new Date();
  const set = { "payment.checkedAt": now };
  if (current) set["payment.state"] = result.state;
  if (result.method) set["payment.method"] = result.method;
  if (result.transactionId) set["payment.transactionId"] = result.transactionId;
  const filter = { _id: order._id };

  const target = PAYMENT_STATUS[result.state];
  if (target) {
    filter.paymentStatus = target === "refunded" ? "paid" : { $in: ["pending", "failed"] };
    set.paymentStatus = target;
    if (target === "paid") {
      set["payment.paidAt"] = now;
      if (!current) {
        Object.assign(set, {
          paymentMethod: result.provider,
          "payment.provider": result.provider,
          "payment.reference": result.reference,
          "payment.state": "paid",
          "payment.amount": result.amount,
          "payment.currency": result.currency,
        });
      }
    }
  }

  const before = await Order.findOneAndUpdate(filter, { $set: set }, { returnDocument: "before" });
  if (!before) {
    // Nothing to change (already paid, or status moved on): only note the check
    await Order.updateOne({ _id: order._id }, { $set: { "payment.checkedAt": now, ...(current ? { "payment.state": result.state } : {}) } });
    if (result.state === "paid" && order.paymentStatus === "paid" && !current) {
      console.warn(`Order ${order.orderNumber} was paid twice (${result.provider} ${result.reference}): refund one payment in the ${result.provider} dashboard.`);
    }
    return Order.findById(order._id);
  }
  const after = await Order.findById(order._id);
  if (target && before.paymentStatus !== target) {
    if (target === "paid" && current && result.amount != null && order.payment?.amount != null
      && (!sameAmount(result.amount, order.payment.amount) || result.currency !== order.payment.currency)) {
      console.warn(`Order ${order.orderNumber}: ${result.provider} reports ${result.amount} ${result.currency}, expected ${order.payment.amount} ${order.payment.currency}`);
    }
    if (target === "paid" && after.status === "cancelled") {
      console.warn(`Order ${after.orderNumber} was paid after it was cancelled: refund it in the ${result.provider} dashboard or reopen the order.`);
    }
    events.emit("order:paymentChanged", { order: after.toJSON(), from: before.paymentStatus, to: target, by: result.provider });
  }
  return after;
}

// Sends the customer to the provider. Returns { order, url } (url null when nothing is left
// to pay: an earlier attempt went through, or the total is 0).
// urls: { returnUrl, cancelUrl, webhookUrl }
async function startCheckout(order, { method, settings, urls, customer, lang }) {
  if (order.status === "cancelled") throw new PaymentError(400, "This order was cancelled. Please place a new order.");
  if (order.paymentStatus === "paid" || order.paymentStatus === "refunded") throw new PaymentError(400, "This order is already paid");
  const chosen = method || order.paymentMethod;
  if (!isOnline(chosen)) throw new PaymentError(400, NOT_AVAILABLE);
  assertMethodReady(chosen, settings);
  const amount = orderAmount(order);
  assertCurrency(chosen, amount.currency);

  // An earlier attempt may have been paid meanwhile (another tab), or still be open:
  // then it is closed first, so the order can't be paid twice
  const earlier = order.payment?.reference && PROVIDERS[order.payment.provider];
  const earlierSettings = settingsForPayment(order.payment, settings);
  if (earlier && earlier.configured(earlierSettings)) {
    const result = await earlier.fetchStatus(order.payment.reference, earlierSettings, { capture: true }).catch(() => null);
    if (result && (result.state === "paid" || result.state === "processing")) {
      return { order: await applyResult(order, result), url: null };
    }
    if (result?.state === "open") await earlier.cancel(order.payment.reference, earlierSettings);
  }

  if (!(amount.value > 0)) {
    const paid = await Order.findOneAndUpdate(
      { _id: order._id, paymentStatus: { $in: ["pending", "failed"] } },
      { $set: { paymentMethod: chosen, paymentStatus: "paid", "payment.state": "paid", "payment.paidAt": new Date() } },
      { returnDocument: "after" },
    );
    return { order: paid || order, url: null };
  }

  const provider = PROVIDERS[chosen];
  const attempt = (order.payment?.attempts || 0) + 1;
  // Stripe's page closes itself when the hold time ends (between 31 minutes and 24 hours)
  const minutes = settings.holdMinutes > 0 ? Math.min(1440, Math.max(31, settings.holdMinutes)) : null;
  let session;
  try {
    session = await provider.createCheckout({
      settings, order, amount, customer, lang, attempt,
      storeName: settings.storeName,
      expiresAt: minutes ? new Date(Date.now() + minutes * 60000) : null,
      ...urls,
    });
  } catch (err) {
    console.error(`${provider.label}: the payment for ${order.orderNumber} could not start:`, err.providerMessage || err.message);
    throw err;
  }

  const updated = await Order.findOneAndUpdate(
    { _id: order._id, paymentStatus: { $in: ["pending", "failed"] }, status: { $ne: "cancelled" } },
    {
      $set: {
        paymentMethod: chosen,
        paymentStatus: "pending",
        payment: {
          provider: chosen,
          mode: provider.mode(settings), // sandbox/test or live: the keys to check it with later
          reference: session.id,
          state: "open",
          amount: amount.value,
          currency: amount.currency,
          attempts: attempt,
          startedAt: new Date(),
        },
      },
    },
    { returnDocument: "after" },
  );
  if (!updated) {
    await provider.cancel(session.id, settings);
    throw new PaymentError(409, "This order changed meanwhile. Please reload it.");
  }
  return { order: updated, url: session.url };
}

// Asks the provider about the order's current payment and saves the answer
async function refreshPayment(order, settings = null) {
  const provider = PROVIDERS[order.payment?.provider];
  if (!provider || !order.payment?.reference) return order;
  const s = settingsForPayment(order.payment, settings || (await paymentSettings()));
  if (!provider.configured(s)) return order;
  const result = await provider.fetchStatus(order.payment.reference, s, { capture: order.status !== "cancelled" });
  return applyResult(order, result);
}

// A webhook named one of the provider's payments: look it up again and save the answer
async function syncReference(providerId, reference, settings) {
  const provider = PROVIDERS[providerId];
  if (!provider?.configured(settings) || typeof reference !== "string" || !reference || reference.length > 200) return null;
  let order = await Order.findOne({ "payment.reference": reference });
  let result = null;
  if (!order) {
    result = await provider.fetchStatus(reference, settings);
    if (!result.orderId || !mongoose.isValidObjectId(result.orderId)) return null;
    order = await Order.findById(result.orderId);
    if (!order) return null;
  }
  const current = reference === order.payment?.reference;
  const s = current ? settingsForPayment(order.payment, settings) : settings;
  if (!result || (result.approved && current && order.status !== "cancelled")) {
    result = await provider.fetchStatus(reference, s, { capture: current && order.status !== "cancelled" });
  }
  return applyResult(order, result);
}

// ---------------------------------------------------------------------------
// Background check (server.js runs it every few minutes):
//   - online orders still unpaid 10+ minutes after ordering are looked up at the provider
//     (catches payments whose webhook never came, e.g. when no webhook is set up);
//   - after the hold time (Admin > Payments), an order whose payment was not made — the page
//     was left, the payment failed or expired — is cancelled: its stock and coupon go back.
//     A payment that is on its way (SEPA Direct Debit, a bank transfer through Mollie) is
//     never cancelled.
// ---------------------------------------------------------------------------
const CHECK_AFTER_MS = 10 * 60 * 1000;
const RECHECK_MS = 10 * 60 * 1000;
let running = false;

async function reconcileOrder(order, settings, holdMs, now) {
  const provider = PROVIDERS[order.payment?.provider || order.paymentMethod];
  let current = order;
  let state = "none"; // the payment page was never opened
  if (order.payment?.reference) {
    if (!provider?.configured(settingsForPayment(order.payment, settings))) return; // keys removed: the admin decides
    current = await refreshPayment(order, settings);
    state = current.payment?.state;
    if (current.paymentStatus === "paid" || current.paymentStatus === "refunded" || state === "processing") return;
  }
  const since = Math.max(new Date(order.createdAt).getTime(), new Date(order.payment?.startedAt || 0).getTime());
  if (!holdMs || now - since < holdMs) {
    if (state === "none") await Order.updateOne({ _id: order._id }, { $set: { "payment.checkedAt": new Date() } });
    return;
  }
  if (state === "open") {
    await provider.cancel(order.payment.reference, settingsForPayment(order.payment, settings));
    current = await refreshPayment(current, settings); // paid at the very last moment?
    if (current.paymentStatus === "paid" || current.payment?.state === "processing") return;
  }
  // eslint-disable-next-line global-require -- loaded here: orderController loads this file
  const { cancelAndRestock } = require("../../controllers/orderController");
  const cancelled = await cancelAndRestock(current, ["pending"]);
  if (!cancelled) return;
  await cache.bump(); // stock changed: cached product answers are outdated
  await Order.updateOne({ _id: cancelled._id, paymentStatus: "pending" }, { $set: { paymentStatus: "failed" } });
  console.log(`Order ${cancelled.orderNumber} cancelled: not paid within ${Math.round(holdMs / 60000)} minutes`);
  events.emit("order:statusChanged", { order: cancelled.toJSON(), from: "pending", to: "cancelled", by: "system" });
}

async function reconcile(now = Date.now()) {
  if (running) return;
  running = true;
  try {
    const settings = await paymentSettings();
    const holdMs = settings.holdMinutes > 0 ? settings.holdMinutes * 60000 : 0;
    const orders = await Order.find({
      paymentMethod: { $in: ONLINE_METHODS },
      paymentStatus: { $in: ["pending", "failed"] },
      status: "pending",
      createdAt: { $lt: new Date(now - CHECK_AFTER_MS) },
      $or: [{ "payment.checkedAt": null }, { "payment.checkedAt": { $lt: new Date(now - RECHECK_MS) } }],
    }).sort({ createdAt: 1 }).limit(25);
    for (const order of orders) {
      try {
        await reconcileOrder(order, settings, holdMs, now);
      } catch (err) {
        console.warn(`Payment check of order ${order.orderNumber} failed:`, err.providerMessage || err.message);
        await Order.updateOne({ _id: order._id }, { $set: { "payment.checkedAt": new Date() } }).catch(() => {});
      }
    }
  } finally {
    running = false;
  }
}

module.exports = {
  PROVIDERS,
  ONLINE_METHODS,
  METHODS,
  paymentSettings,
  settingsForPayment,
  readyMethods,
  isOnline,
  assertMethodReady,
  assertCurrency,
  applyResult,
  startCheckout,
  refreshPayment,
  syncReference,
  reconcile,
  orderAmount,
};
