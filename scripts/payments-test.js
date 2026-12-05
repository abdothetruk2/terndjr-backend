// End-to-end checks of the checkout payments (Stripe, PayPal, Mollie, bank transfer), the
// withdrawal function (§ 356a BGB), the order emails and Meta's data deletion callback,
// without real accounts at any of the providers.
//
//   npm run test:payments
//
// It starts its own API server on a free port. That server's calls to api.stripe.com,
// api-m.(sandbox.)paypal.com and api.mollie.com go to a fake of those APIs that runs inside
// this script (scripts/test/mockProviders.js): no money moves and no real keys are needed.
// Emails go to a fake mail server (scripts/test/mockSmtp.js) and to fakes of the email
// services' APIs inside this script: nothing is sent. The STARTTLS check needs openssl.
// The database is the one in .env (MONGO_URI) and must be local. Test accounts, products and
// orders are named "zz…" and removed at the end, and the store settings are put back exactly
// as they were, even when a check fails.
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });

process.env.CACHE_DISABLED = "true"; // this script's own modules: no Redis

const crypto = require("crypto");
const http = require("http");
const net = require("net");
const fs = require("fs");
const os = require("os");
const tls = require("tls");
const { spawn, execFileSync } = require("child_process");
const mongoose = require("mongoose");

const ROOT = path.join(__dirname, "..");
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/trendjr";
if (!/^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(MONGO_URI) && process.env.ALLOW_REMOTE !== "1") {
  console.error("Refusing to run: MONGO_URI is not a local database, and this test writes data. Set ALLOW_REMOTE=1 to override.");
  process.exit(1);
}

const User = require("../modules/user");
const Order = require("../modules/order");
const Product = require("../modules/product");
const Category = require("../modules/category");
const Setting = require("../modules/setting");
const { BASE_CURRENCY } = require("../config/currency");
const { startMockSmtp, readMessage } = require("./test/mockSmtp");

const STORE = "https://shop.example.test"; // the test server's STORE_URL
const API_PUBLIC = "https://api.example.test"; // the test server's PUBLIC_API_URL
const MASK = "••••••";
const hex = (bytes) => crypto.randomBytes(bytes).toString("hex");
const rand = hex(3);
const password = `Zz-${crypto.randomBytes(9).toString("base64url")}`;
// Made-up keys in the formats the settings accept (the fake providers accept only these)
const KEYS = {
  stripeSecretKey: `sk_test_zz${hex(12)}`,
  stripeWebhookSecret: `whsec_zz${hex(12)}`,
  paypalSandboxClientId: `zz-client-${hex(12)}`,
  paypalSandboxClientSecret: `zz-secret-${hex(12)}`,
  paypalLiveClientId: `zz-live-client-${hex(12)}`,
  paypalLiveClientSecret: `zz-live-secret-${hex(12)}`,
  mollieApiKey: `test_zz${hex(12)}`,
  facebookAppSecret: hex(16),
  smtpPass: `zz-smtp-${hex(8)}`,
  mailApiKey: `zz-mail-key-${hex(12)}`,
};
const MAIL_BAD_KEY = `zz-bad-key-${hex(12)}`; // the fake email services refuse this one
const PAYPAL_TOKEN = `A21AAzz${hex(16)}`;
const PAYPAL_APP = "APP-ZZ0000TEST";

const created = { users: [], products: [], categories: [] };
let original; // the store settings before the test (put back at the end)
let BASE = "";
let server = null;
const serverLog = [];

let passed = 0;
let skipped = 0;
const failures = [];
function check(name, condition, detail = "") {
  if (condition) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail ? `  -> ${detail}` : ""}`);
  }
}
function skip(name, reason) {
  skipped++;
  console.log(`  skip ${name} (${reason})`);
}
const section = (title) => console.log(`\n== ${title}`);
// Waits until condition() is truthy (things the server does after answering, like emails)
async function waitFor(condition, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await condition();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

async function req(method, url, { token, body, raw, type, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (raw !== undefined) {
    payload = raw;
    h["Content-Type"] = type;
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    h["Content-Type"] = "application/json";
  }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

// ---------------------------------------------------------------------------
// Fake Stripe, PayPal and Mollie: just enough of each API for these checks. Every call is
// recorded in mock.calls, so the checks can look at what the server sent.
// ---------------------------------------------------------------------------
const mock = {
  calls: [],
  stripe: new Map(), // checkout session id -> session
  paypal: new Map(), // PayPal order id -> order
  mollie: new Map(), // payment id -> payment
  seen: new Map(), // idempotency keys -> id
  emails: [], // what the fake email services were given
};
const send = (res, status, data) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(data === undefined ? "" : JSON.stringify(data));
};

function stripeView(session, expand) {
  const { request, ...out } = session;
  out.payment_intent = session.payment_intent && !expand ? session.payment_intent.id : session.payment_intent;
  return out;
}

function stripeApi(req, res, route, body, query) {
  if (req.headers.authorization !== `Bearer ${KEYS.stripeSecretKey}`) {
    return send(res, 401, { error: { type: "invalid_request_error", message: "Invalid API Key provided: sk_test_****" } });
  }
  const expand = query.getAll("expand[]").some((e) => e.startsWith("payment_intent"));
  const missing = (id) => send(res, 404, { error: { type: "invalid_request_error", code: "resource_missing", message: `No such checkout.session: '${id}'` } });
  let m;
  if (req.method === "POST" && route === "/v1/checkout/sessions") {
    const key = `stripe|${req.headers["idempotency-key"]}`;
    if (mock.seen.has(key)) return send(res, 200, stripeView(mock.stripe.get(mock.seen.get(key)), expand));
    const form = new URLSearchParams(body);
    const id = `cs_test_${hex(12)}`;
    const session = {
      id,
      object: "checkout.session",
      url: `https://checkout.stripe.test/c/pay/${id}`,
      status: "open",
      payment_status: "unpaid",
      amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
      currency: form.get("line_items[0][price_data][currency]"),
      client_reference_id: form.get("client_reference_id"),
      metadata: { orderId: form.get("metadata[orderId]"), orderNumber: form.get("metadata[orderNumber]") },
      payment_intent: null,
      request: form,
    };
    mock.stripe.set(id, session);
    mock.seen.set(key, id);
    return send(res, 200, stripeView(session, expand));
  }
  if (req.method === "GET" && route === "/v1/checkout/sessions") return send(res, 200, { object: "list", data: [], has_more: false });
  if ((m = /^\/v1\/checkout\/sessions\/([^/]+)$/.exec(route)) && req.method === "GET") {
    const session = mock.stripe.get(m[1]);
    return session ? send(res, 200, stripeView(session, expand)) : missing(m[1]);
  }
  if ((m = /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/.exec(route)) && req.method === "POST") {
    const session = mock.stripe.get(m[1]);
    if (!session) return missing(m[1]);
    if (session.status !== "open") {
      return send(res, 400, { error: { type: "invalid_request_error", message: 'Only Checkout Sessions with a status in ["open"] can be expired.' } });
    }
    session.status = "expired";
    return send(res, 200, stripeView(session, false));
  }
  if (req.method === "GET" && route === "/v1/account") {
    return send(res, 200, { id: "acct_zz", settings: { dashboard: { display_name: "ZZ Mock Store" } } });
  }
  if (req.method === "GET" && route === "/v1/payment_method_configurations") {
    return send(res, 200, {
      object: "list",
      data: [{
        id: "pmc_zz", active: true, is_default: true, parent: null,
        card: { available: true }, sepa_debit: { available: true }, klarna: { available: true }, paypal: { available: true }, ideal: { available: false },
      }],
    });
  }
  return send(res, 404, { error: { type: "invalid_request_error", message: `Unrecognized request URL (${req.method}: ${route})` } });
}

const stripeMock = {
  pay(id, type = "card") {
    const session = mock.stripe.get(id);
    Object.assign(session, { status: "complete", payment_status: "paid" });
    session.payment_intent = {
      id: session.payment_intent?.id || `pi_zz${hex(10)}`,
      object: "payment_intent",
      status: "succeeded",
      payment_method: { type: session.payment_intent?.payment_method?.type || type },
      latest_charge: { id: `ch_zz${hex(10)}`, refunded: false },
    };
  },
  // Finished, money on its way (SEPA Direct Debit…)
  processing(id, type = "sepa_debit") {
    const session = mock.stripe.get(id);
    Object.assign(session, { status: "complete", payment_status: "unpaid" });
    session.payment_intent = { id: `pi_zz${hex(10)}`, object: "payment_intent", status: "processing", payment_method: { type }, latest_charge: null };
  },
  // A slow payment that failed in the end (the bank refused the direct debit)
  fail(id) {
    const session = mock.stripe.get(id);
    Object.assign(session, { status: "complete", payment_status: "unpaid" });
    session.payment_intent = { id: `pi_zz${hex(10)}`, object: "payment_intent", status: "requires_payment_method", payment_method: { type: "sepa_debit" }, latest_charge: null };
  },
  refund(id) {
    mock.stripe.get(id).payment_intent.latest_charge.refunded = true;
  },
};

function paypalView(order) {
  const { request, decline, captures, ...out } = order;
  return JSON.parse(JSON.stringify(out));
}

// env: "sandbox" (api-m.sandbox.paypal.com) or "live" (api-m.paypal.com): each takes only its own app's keys
function paypalApi(req, res, route, body, env = "sandbox") {
  if (req.method === "POST" && route === "/v1/oauth2/token") {
    const pair = env === "live" ? [KEYS.paypalLiveClientId, KEYS.paypalLiveClientSecret] : [KEYS.paypalSandboxClientId, KEYS.paypalSandboxClientSecret];
    const basic = `Basic ${Buffer.from(`${pair[0]}:${pair[1]}`).toString("base64")}`;
    if (req.headers.authorization !== basic || body !== "grant_type=client_credentials") {
      return send(res, 401, { error: "invalid_client", error_description: "Client Authentication failed" });
    }
    return send(res, 200, { scope: "https://uri.paypal.com/services/payments/payment", access_token: PAYPAL_TOKEN, token_type: "Bearer", app_id: PAYPAL_APP, expires_in: 32400, nonce: "zz" });
  }
  if (req.headers.authorization !== `Bearer ${PAYPAL_TOKEN}`) {
    return send(res, 401, { name: "AUTHENTICATION_FAILURE", message: "Authentication failed due to invalid authentication credentials or a missing Authorization header." });
  }
  const unprocessable = (issue, description) => send(res, 422, {
    name: "UNPROCESSABLE_ENTITY",
    message: "The requested action could not be performed, semantically incorrect, or failed business validation.",
    details: [{ issue, description }],
  });
  const missing = () => send(res, 404, {
    name: "RESOURCE_NOT_FOUND",
    message: "The specified resource does not exist.",
    details: [{ issue: "INVALID_RESOURCE_ID", description: "Specified resource ID does not exist. Please check the resource ID and try again." }],
  });
  let m;
  if (req.method === "POST" && route === "/v2/checkout/orders") {
    const key = `paypal|${req.headers["paypal-request-id"]}`;
    if (mock.seen.has(key)) return send(res, 200, paypalView(mock.paypal.get(mock.seen.get(key))));
    const data = JSON.parse(body);
    const unit = data.purchase_units[0];
    const id = hex(9).toUpperCase().slice(0, 17);
    const order = {
      id,
      intent: data.intent,
      status: "PAYER_ACTION_REQUIRED",
      payment_source: { paypal: {} },
      purchase_units: [{ reference_id: unit.reference_id, custom_id: unit.custom_id, invoice_id: unit.invoice_id, amount: unit.amount }],
      links: [
        { href: `https://api.sandbox.paypal.com/v2/checkout/orders/${id}`, rel: "self", method: "GET" },
        { href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}`, rel: "payer-action", method: "GET" },
      ],
      request: data,
    };
    mock.paypal.set(id, order);
    mock.seen.set(key, id);
    return send(res, 200, paypalView(order));
  }
  if ((m = /^\/v2\/checkout\/orders\/([^/]+)$/.exec(route)) && req.method === "GET") {
    const order = mock.paypal.get(m[1]);
    return order ? send(res, 200, paypalView(order)) : missing();
  }
  if ((m = /^\/v2\/checkout\/orders\/([^/]+)\/capture$/.exec(route)) && req.method === "POST") {
    const order = mock.paypal.get(m[1]);
    if (!order) return missing();
    const key = `paypal-capture|${req.headers["paypal-request-id"]}`;
    if (mock.seen.has(key)) return send(res, 201, paypalView(order)); // same request id: same answer
    if (order.decline) return unprocessable("INSTRUMENT_DECLINED", "The instrument presented was either declined by the processor or bank, or it can't be used for this payment.");
    if (order.status === "COMPLETED") return unprocessable("ORDER_ALREADY_CAPTURED", "Order already captured. If 'intent=CAPTURE' only one capture per order is allowed.");
    if (order.status !== "APPROVED") return unprocessable("ORDER_NOT_APPROVED", "Payer has not yet approved the Order for payment.");
    order.status = "COMPLETED";
    order.captures = (order.captures || 0) + 1;
    const unit = order.purchase_units[0];
    unit.payments = { captures: [{ id: `CAP${hex(7).toUpperCase()}`, status: "COMPLETED", amount: unit.amount, custom_id: unit.custom_id, final_capture: true }] };
    mock.seen.set(key, order.id);
    return send(res, 201, paypalView(order));
  }
  return send(res, 404, { name: "RESOURCE_NOT_FOUND", message: `No route ${req.method} ${route}` });
}

const paypalMock = {
  approve(id, { decline = false } = {}) {
    Object.assign(mock.paypal.get(id), { status: "APPROVED", decline });
  },
  captureId: (id) => mock.paypal.get(id).purchase_units[0].payments.captures[0].id,
  refund(id) {
    mock.paypal.get(id).purchase_units[0].payments.captures[0].status = "REFUNDED";
  },
};

function mollieApi(req, res, route, body) {
  if (req.headers.authorization !== `Bearer ${KEYS.mollieApiKey}`) {
    return send(res, 401, { status: 401, title: "Unauthorized Request", detail: "Missing authentication, or failed to authenticate" });
  }
  const missing = (id) => send(res, 404, { status: 404, title: "Not Found", detail: `No payment exists with token ${id}.` });
  let m;
  if (req.method === "POST" && route === "/v2/payments") {
    const key = `mollie|${req.headers["idempotency-key"]}`;
    if (mock.seen.has(key)) return send(res, 201, mock.mollie.get(mock.seen.get(key)));
    const data = JSON.parse(body);
    const id = `tr_${hex(5)}`;
    const payment = {
      resource: "payment",
      id,
      mode: "test",
      status: "open",
      isCancelable: true,
      amount: data.amount,
      description: data.description,
      method: null,
      metadata: data.metadata,
      locale: data.locale,
      redirectUrl: data.redirectUrl,
      cancelUrl: data.cancelUrl,
      webhookUrl: data.webhookUrl,
      _links: { checkout: { href: `https://www.mollie.com/checkout/select-method/${id}`, type: "text/html" } },
    };
    mock.mollie.set(id, payment);
    mock.seen.set(key, id);
    return send(res, 201, payment);
  }
  if ((m = /^\/v2\/payments\/([^/]+)$/.exec(route)) && req.method === "GET") {
    const payment = mock.mollie.get(m[1]);
    return payment ? send(res, 200, payment) : missing(m[1]);
  }
  if ((m = /^\/v2\/payments\/([^/]+)$/.exec(route)) && req.method === "DELETE") {
    const payment = mock.mollie.get(m[1]);
    if (!payment) return missing(m[1]);
    if (payment.status !== "open" || !payment.isCancelable) {
      return send(res, 422, { status: 422, title: "Unprocessable Entity", detail: "The payment cannot be canceled." });
    }
    payment.status = "canceled";
    return send(res, 200, payment);
  }
  if (req.method === "GET" && route === "/v2/methods") {
    const ids = ["creditcard", "paypal", "banktransfer", "directdebit", "klarna", "ideal", "bancontact", "eps", "przelewy24"];
    return send(res, 200, { count: ids.length, _embedded: { methods: ids.map((id) => ({ resource: "method", id })) } });
  }
  return send(res, 404, { status: 404, title: "Not Found", detail: `No route ${req.method} ${route}` });
}

const mollieMock = {
  set: (id, fields) => Object.assign(mock.mollie.get(id), fields),
};

// ----- email services (Brevo, Resend, Postmark, Mailgun EU/US, SendGrid) -----
// Each takes KEYS.mailApiKey and answers a wrong key the way the real one does.
function mailApi(service, req, res, route, body) {
  const json = () => { try { return JSON.parse(body); } catch { return {}; } };
  const bearer = String(req.headers.authorization || "").replace(/^Bearer /, "");
  const basic = Buffer.from(String(req.headers.authorization || "").replace(/^Basic /, ""), "base64").toString("utf8").replace(/^api:/, "");
  const record = (key, email) => {
    if (key !== KEYS.mailApiKey) return false;
    mock.emails.push({ service, key, ...email });
    return true;
  };
  if (service === "brevo" && route === "/v3/smtp/email") {
    const d = json();
    return record(req.headers["api-key"], { to: (d.to || []).map((x) => x.email), from: d.sender?.email || "", fromName: d.sender?.name || "", replyTo: d.replyTo?.email || "", subject: d.subject, html: d.htmlContent || "", text: d.textContent || "" })
      ? send(res, 201, { messageId: `<zz${hex(6)}@smtp-relay.mailin.fr>` })
      : send(res, 401, { code: "unauthorized", message: "Key not found" });
  }
  if (service === "resend" && route === "/emails") {
    const d = json();
    return record(bearer, { to: [].concat(d.to || []), from: d.from || "", replyTo: [].concat(d.reply_to || [])[0] || "", subject: d.subject, html: d.html || "", text: d.text || "" })
      ? send(res, 200, { id: crypto.randomUUID() })
      : send(res, 401, { statusCode: 401, name: "validation_error", message: "API key is invalid" });
  }
  if (service === "postmark" && route === "/email") {
    const d = json();
    return record(req.headers["x-postmark-server-token"], { to: String(d.To || "").split(/,\s*/).filter(Boolean), from: d.From || "", replyTo: d.ReplyTo || "", subject: d.Subject, html: d.HtmlBody || "", text: d.TextBody || "", stream: d.MessageStream })
      ? send(res, 200, { To: d.To, SubmittedAt: new Date().toISOString(), MessageID: crypto.randomUUID(), ErrorCode: 0, Message: "OK" })
      : send(res, 401, { ErrorCode: 10, Message: "Request does not contain a valid Server token." });
  }
  if (service === "sendgrid" && route === "/v3/mail/send") {
    const d = json();
    const content = Object.fromEntries((d.content || []).map((c) => [c.type, c.value]));
    return record(bearer, { to: (d.personalizations?.[0]?.to || []).map((x) => x.email), from: d.from?.email || "", fromName: d.from?.name || "", replyTo: d.reply_to?.email || "", subject: d.subject, html: content["text/html"] || "", text: content["text/plain"] || "" })
      ? send(res, 202)
      : send(res, 401, { errors: [{ message: "The provided authorization grant is invalid, expired, or revoked", field: null, help: null }] });
  }
  if ((service === "mailgun-eu" || service === "mailgun-us") && /^\/v3\/[^/]+\/messages$/.test(route)) {
    const d = new URLSearchParams(body);
    if (!record(basic, { domain: decodeURIComponent(route.split("/")[2]), to: d.getAll("to"), from: d.get("from") || "", replyTo: d.get("h:Reply-To") || "", subject: d.get("subject"), html: d.get("html") || "", text: d.get("text") || "" })) {
      res.writeHead(401, { "Content-Type": "text/plain" });
      return res.end("Forbidden");
    }
    return send(res, 200, { id: `<zz${hex(6)}@mg.example.test>`, message: "Queued. Thank you." });
  }
  return send(res, 404, { message: `unknown route ${route}` });
}

const mockServer = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url, "http://mock.local");
    const [, provider, ...rest] = url.pathname.split("/");
    const route = `/${rest.join("/")}`;
    mock.calls.push({ provider, method: req.method, route, headers: req.headers, body });
    try {
      if (provider === "stripe") return stripeApi(req, res, route, body, url.searchParams);
      if (provider === "paypal-sandbox" || provider === "paypal-live") return paypalApi(req, res, route, body, provider === "paypal-live" ? "live" : "sandbox");
      if (provider === "mollie") return mollieApi(req, res, route, body);
      if (["brevo", "resend", "postmark", "mailgun-eu", "mailgun-us", "sendgrid"].includes(provider)) return mailApi(provider, req, res, route, body);
      return send(res, 404, { error: `unknown provider ${provider}` });
    } catch (err) {
      return send(res, 500, { error: err.message });
    }
  });
});
const callsTo = (provider, method, pattern) => mock.calls.filter((c) => c.provider.startsWith(provider) && c.method === method && pattern.test(c.route));
const lastCall = (provider, method, pattern) => callsTo(provider, method, pattern).pop();

// ---------------------------------------------------------------------------
// The API server under test
// ---------------------------------------------------------------------------
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// A certificate for "localhost", made with openssl for this run (null without openssl). The
// test server trusts it through NODE_EXTRA_CA_CERTS; this script with setDefaultCACertificates.
const mailServers = []; // fake mail servers, closed at the end
let certDir = null;
function testCertificate() {
  try {
    certDir = fs.mkdtempSync(path.join(os.tmpdir(), "zz-mailtest-"));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
      "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1", "-keyout", path.join(certDir, "key.pem"), "-out", path.join(certDir, "cert.pem")], { stdio: "ignore" });
    return { key: fs.readFileSync(path.join(certDir, "key.pem")), cert: fs.readFileSync(path.join(certDir, "cert.pem")), file: path.join(certDir, "cert.pem") };
  } catch {
    return null;
  }
}
let testCert = null;

async function startServer() {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["--require", path.join(__dirname, "test", "mockProviders.js"), "server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      CACHE_DISABLED: "true",
      REDIS_URL: "",
      STORE_URL: STORE,
      PUBLIC_API_URL: API_PUBLIC,
      CORS_ORIGIN: STORE,
      TRUST_PROXY: "false",
      RENDER: "",
      // Keys only from the test settings, never from .env
      STRIPE_SECRET_KEY: "",
      STRIPE_WEBHOOK_SECRET: "",
      PAYPAL_CLIENT_ID: "",
      PAYPAL_CLIENT_SECRET: "",
      PAYPAL_SANDBOX_CLIENT_ID: "",
      PAYPAL_SANDBOX_CLIENT_SECRET: "",
      PAYPAL_LIVE_CLIENT_ID: "",
      PAYPAL_LIVE_CLIENT_SECRET: "",
      PAYPAL_MODE: "",
      MOLLIE_API_KEY: "",
      FACEBOOK_APP_ID: "",
      FACEBOOK_APP_SECRET: "",
      // Email only from the test settings: nothing from .env can send real emails
      MAIL_PROVIDER: "",
      MAIL_FROM: "",
      MAIL_FROM_NAME: "",
      MAIL_REPLY_TO: "",
      MAIL_NOTIFY: "",
      SMTP_HOST: "",
      SMTP_PORT: "",
      SMTP_USER: "",
      SMTP_PASS: "",
      MAIL_API_KEY: "",
      MAILGUN_DOMAIN: "",
      MAILGUN_REGION: "",
      ...(testCert ? { NODE_EXTRA_CA_CERTS: testCert.file } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const remember = (chunk) => {
    for (const line of String(chunk).split("\n")) if (line.trim()) serverLog.push(line);
    if (serverLog.length > 300) serverLog.splice(0, serverLog.length - 300);
  };
  server.stderr.on("data", remember);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The test server did not start within 30 s")), 30000);
    server.stdout.on("data", (chunk) => {
      remember(chunk);
      if (/Server running on port/.test(String(chunk))) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`The test server stopped (exit code ${code})`));
    });
  });
}

// ---------------------------------------------------------------------------
const emailOf = (name) => `${name}@example.test`;
async function register(name) {
  const r = await req("POST", "/api/auth/register", { body: { username: name, email: emailOf(name), password } });
  if (r.status === 201) created.users.push(name);
  return r;
}
const login = (username) => req("POST", "/api/auth/login", { body: { username, password } });
const address = { fullName: "ZZ Tester", phone: "+49 151 0000000", address: "1 Teststraße", city: "Berlin", postalCode: "10115", country: "Germany" };

let product;
const placeOrder = (token, paymentMethod, { lang = "en", quantity = 1, currency } = {}) => req("POST", "/api/orders", {
  token,
  headers: { "Accept-Language": lang },
  body: { items: [{ product: product.id, quantity }], shippingAddress: address, paymentMethod, ...(currency ? { currency } : {}) },
});
const startPayment = (token, order, method, lang = "en") => req("POST", `/api/payments/orders/${order._id}/checkout`, {
  token,
  headers: { "Accept-Language": lang },
  body: method ? { method } : {},
});
const verify = (token, order) => req("POST", `/api/payments/orders/${order._id}/verify`, { token });
const dbOrder = (order) => Order.findById(order._id).lean();
const lastPart = (url) => new URL(url).pathname.split("/").pop();
const paypalIdOf = (url) => new URL(url).searchParams.get("token");

function stripeWebhook(type, object, { secret = KEYS.stripeWebhookSecret, time = Math.floor(Date.now() / 1000), signature } = {}) {
  const raw = JSON.stringify({ id: `evt_zz${hex(8)}`, object: "event", type, data: { object } });
  const header = signature ?? `t=${time},v1=${crypto.createHmac("sha256", secret).update(`${time}.${raw}`).digest("hex")}`;
  return req("POST", "/api/payments/webhooks/stripe", { raw, type: "application/json", headers: header ? { "Stripe-Signature": header } : {} });
}
const paypalWebhook = (event_type, resource) => req("POST", "/api/payments/webhooks/paypal", { body: { id: `WH-ZZ${hex(6)}`, event_type, resource } });
const mollieWebhook = (id) => req("POST", "/api/payments/webhooks/mollie", { raw: `id=${encodeURIComponent(id)}`, type: "application/x-www-form-urlencoded" });

// Meta's signed_request: base64url(HMAC-SHA256(payload)) "." base64url(JSON)
function signedRequest(data, secret = KEYS.facebookAppSecret) {
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${crypto.createHmac("sha256", secret).update(payload).digest("base64url")}.${payload}`;
}
const facebookDeletion = (data, secret) => req("POST", "/api/auth/facebook/data-deletion", {
  raw: new URLSearchParams({ signed_request: signedRequest(data, secret) }).toString(),
  type: "application/x-www-form-urlencoded",
});

async function main() {
  await mongoose.connect(MONGO_URI);
  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  process.env.MOCK_PROVIDERS_URL = `http://127.0.0.1:${mockServer.address().port}`;
  require("./test/mockProviders"); // this script's own provider calls (the background check) go to the fake too
  testCert = testCertificate();
  await startServer();
  original = await Setting.collection.findOne({ key: "site" });
  // No emails until the email checks (the store's own mail settings never send from a test)
  await Setting.collection.updateOne({ key: "site" }, { $set: { mail: { provider: "off" } } }, { upsert: true });

  // ------------------------------------------------------------------
  section("Accounts and a product");
  const adminName = `zz_padmin_${rand}`;
  const userName = `zz_puser_${rand}`;
  const otherName = `zz_pother_${rand}`;
  let r;
  for (const name of [adminName, userName, otherName]) {
    r = await register(name);
    check(`register ${name} (201)`, r.status === 201, JSON.stringify(r.data));
  }
  execFileSync(process.execPath, ["scripts/createAdmin.js", adminName], { cwd: ROOT, encoding: "utf8" });
  const adminToken = (await login(adminName)).data.token;
  const userToken = (await login(userName)).data.token;
  const otherToken = (await login(otherName)).data.token;
  check("sign-ins", Boolean(adminToken && userToken && otherToken));
  r = await req("POST", "/api/categories", { token: adminToken, body: { name: { en: `ZZ Pay Cat ${rand}` } } });
  if (r.data?._id) created.categories.push(r.data._id);
  const category = r.data;
  r = await req("POST", "/api/products", {
    token: adminToken,
    body: { name: { en: `ZZ Pay Product ${rand}` }, price: 19.99, stock: 100, track_inventory: true, category: category.slug },
  });
  check("create a product (19.99, 100 in stock)", r.status === 201, JSON.stringify(r.data).slice(0, 200));
  product = r.data;
  if (product?.id) created.products.push(product.id);

  // ------------------------------------------------------------------
  section("Admin > Payments: saving the settings");
  const testPayments = {
    cod: true,
    bankTransfer: true,
    bankHolder: "ZZ Test GmbH",
    bankIban: "DE89 3704 0044 0532 0130 00",
    bankBic: "COBADEFFXXX",
    bankName: "ZZ Testbank",
    bankDays: 7,
    stripe: true,
    stripeSecretKey: KEYS.stripeSecretKey,
    stripeWebhookSecret: KEYS.stripeWebhookSecret,
    paypal: true,
    paypalMode: "sandbox",
    paypalSandboxClientId: KEYS.paypalSandboxClientId,
    paypalSandboxClientSecret: KEYS.paypalSandboxClientSecret,
    paypalLiveClientId: "",
    paypalLiveClientSecret: "",
    mollie: true,
    mollieApiKey: KEYS.mollieApiKey,
    holdMinutes: 60,
  };
  const savePayments = (payments, token = adminToken) => req("PUT", "/api/admin/settings", { token, body: { payments } });
  r = await savePayments(testPayments, userToken);
  check("customers can't change them (403)", r.status === 403);
  r = await savePayments({ ...testPayments, stripeSecretKey: "" });
  check("Stripe on without its key (400)", r.status === 400 && /Stripe secret key/.test(r.data.message), JSON.stringify(r.data));
  r = await savePayments({ ...testPayments, stripeSecretKey: "pk_test_abcdefghijklmnop" });
  check("the publishable key instead of the secret key (400)", r.status === 400 && /secret key/i.test(r.data.message), JSON.stringify(r.data));
  r = await savePayments({ ...testPayments, paypalSandboxClientSecret: "" });
  check("PayPal on in Sandbox without the Sandbox secret (400)", r.status === 400 && /PayPal Sandbox app/.test(r.data.message), JSON.stringify(r.data));
  r = await savePayments({ ...testPayments, paypalMode: "live" });
  check("PayPal switched to Live without Live keys (400)", r.status === 400 && /PayPal Live app/.test(r.data.message), JSON.stringify(r.data));
  r = await savePayments({ ...testPayments, mollieApiKey: "" });
  check("Mollie on without its key (400)", r.status === 400 && /Mollie API key/.test(r.data.message), JSON.stringify(r.data));
  r = await savePayments({ ...testPayments, bankIban: "DE89 3704 0044 0532 0130 01" });
  check("IBAN with a wrong check digit (400)", r.status === 400 && /IBAN is not valid/.test(r.data.message), JSON.stringify(r.data));
  r = await savePayments({ ...testPayments, bankHolder: "" });
  check("bank transfer without the account holder (400)", r.status === 400 && /account holder/.test(r.data.message), JSON.stringify(r.data));
  r = await savePayments({ ...testPayments, cod: false, bankTransfer: false, stripe: false, paypal: false, mollie: false });
  check("every method off (400)", r.status === 400 && /at least one/.test(r.data.message), JSON.stringify(r.data));
  r = await savePayments(testPayments);
  check("valid settings saved (200), keys masked in the answer",
    r.status === 200 && r.data.payments?.stripeSecretKey === MASK && r.data.payments.stripeWebhookSecret === MASK
      && r.data.payments.paypalSandboxClientSecret === MASK && r.data.payments.mollieApiKey === MASK && r.data.payments.paypalSandboxClientId === KEYS.paypalSandboxClientId
      && r.data.payments.paypalLiveClientSecret === "",
    JSON.stringify(r.data.payments || r.data));
  r = await savePayments({ ...testPayments, stripeSecretKey: MASK, stripeWebhookSecret: MASK, paypalSandboxClientSecret: MASK, mollieApiKey: MASK });
  const saved = (await Setting.collection.findOne({ key: "site" })).payments || {};
  check("saving again with the masked keys keeps the saved keys",
    r.status === 200 && saved.stripeSecretKey === KEYS.stripeSecretKey && saved.paypalSandboxClientSecret === KEYS.paypalSandboxClientSecret && saved.mollieApiKey === KEYS.mollieApiKey);
  r = await req("GET", "/api/settings");
  const publicText = JSON.stringify(r.data);
  check("the storefront's settings contain none of the keys, and no payment settings", r.status === 200 && !Object.values(KEYS).some((key) => publicText.includes(key)) && !("payments" in r.data));

  // The App Secret for Meta's data deletion callback (Admin > Integrations normally)
  await Setting.collection.updateOne({ key: "site" }, { $set: { "auth.facebookAppSecret": KEYS.facebookAppSecret } });

  // ------------------------------------------------------------------
  section("Google AdSense setting");
  const saveIntegrations = (values) => req("PUT", "/api/admin/settings", { token: adminToken, body: { integrations: { deeplApiKey: MASK, ...values } } });
  r = await saveIntegrations({ adsense: true, adsenseClient: "" });
  check("ads on without the publisher ID (400)", r.status === 400 && /AdSense publisher ID/.test(r.data.message), JSON.stringify(r.data));
  r = await saveIntegrations({ adsense: true, adsenseClient: "pub-1234567890123456" });
  check("a publisher ID without \"ca-\" (400)", r.status === 400, JSON.stringify(r.data));
  r = await saveIntegrations({ adsense: true, adsenseClient: "ca-pub-1234567890123456" });
  check("publisher ID saved (200)", r.status === 200, JSON.stringify(r.data).slice(0, 200));
  r = await req("GET", "/api/settings");
  check("the storefront gets the publisher ID (and no DeepL key)",
    r.data.integrations?.adsense === true && r.data.integrations.adsenseClient === "ca-pub-1234567890123456" && !("deeplApiKey" in r.data.integrations),
    JSON.stringify(r.data.integrations));
  check("Facebook page link is the store's page by default or as saved", typeof r.data.social?.facebook === "string");

  // ------------------------------------------------------------------
  section("What checkout offers, and Admin > Payments status");
  r = await req("GET", "/api/payments/options");
  const offered = (r.data.methods || []).map((m) => m.id);
  check("cash, bank transfer, Stripe, PayPal and Mollie", JSON.stringify(offered) === JSON.stringify(["cash", "bank_transfer", "stripe", "paypal", "mollie"]), JSON.stringify(r.data));
  check("online methods marked as test mode", (r.data.methods || []).filter((m) => "test" in m).length === 3 && r.data.methods.every((m) => !("test" in m) || m.test === true));
  check("the bank details for a transfer", r.data.bankTransfer?.iban?.replace(/\s/g, "") === "DE89370400440532013000" && r.data.bankTransfer.holder === "ZZ Test GmbH" && r.data.bankTransfer.bic === "COBADEFFXXX" && r.data.bankTransfer.days === 7, JSON.stringify(r.data.bankTransfer));
  const byId = Object.fromEntries((r.data.methods || []).map((m) => [m.id, m]));
  check("PayPal and Mollie list their currencies, Stripe takes any", byId.stripe?.currencies === null && byId.paypal?.currencies?.includes("EUR") && byId.mollie?.currencies?.includes("CHF") && !byId.paypal.currencies.includes("EGP"));
  check("the hold time (60 min)", r.data.holdMinutes === 60);
  r = await req("GET", "/api/admin/payments", { token: userToken });
  check("payment status page: admins only (403)", r.status === 403);
  r = await req("GET", "/api/admin/payments", { token: adminToken });
  check("every provider ready, in test mode", r.status === 200 && ["stripe", "paypal", "mollie"].every((p) => r.data.providers?.[p]?.ready === true && r.data.providers[p].mode !== "live"), JSON.stringify(r.data).slice(0, 300));
  check("webhook URLs to paste use PUBLIC_API_URL",
    r.data.providers?.stripe?.webhookUrl === `${API_PUBLIC}/api/payments/webhooks/stripe` && r.data.providers.paypal.webhookUrl === `${API_PUBLIC}/api/payments/webhooks/paypal`
      && r.data.providers.mollie.webhookUrl === `${API_PUBLIC}/api/payments/webhooks/mollie` && r.data.apiPublic === true);
  check("keys come from the settings, the store address from STORE_URL", r.data.sources?.stripeSecretKey === "settings" && r.data.storeUrl === STORE && r.data.providers?.stripe?.webhookSecret === true);

  const testKeys = (body) => req("POST", "/api/admin/payments/test", { token: adminToken, body });
  r = await testKeys({ provider: "stripe" });
  check("\"Test\" Stripe: works, account name, active methods",
    r.status === 200 && r.data.ok === true && r.data.account === "ZZ Mock Store" && ["card", "sepa_debit", "klarna"].every((m) => r.data.methods?.includes(m)) && !r.data.methods.includes("ideal"),
    JSON.stringify(r.data));
  r = await testKeys({ provider: "stripe", stripeSecretKey: "sk_test_wrongwrongwrong" });
  check("a wrong Stripe key shows Stripe's own message", r.status === 200 && r.data.ok === false && /Invalid API Key/.test(r.data.error), JSON.stringify(r.data));
  r = await testKeys({ provider: "paypal" });
  check("\"Test\" PayPal: works (sandbox app)", r.data.ok === true && r.data.account === PAYPAL_APP && r.data.mode === "sandbox", JSON.stringify(r.data));
  r = await testKeys({ provider: "paypal", paypalClientSecret: "zz-wrong-secret-0000000000" });
  check("a wrong PayPal secret: \"Client Authentication failed\"", r.data.ok === false && /Client Authentication failed/.test(r.data.error), JSON.stringify(r.data));
  r = await testKeys({ provider: "paypal", paypalMode: "sandbox", paypalClientId: KEYS.paypalLiveClientId, paypalClientSecret: KEYS.paypalLiveClientSecret });
  check("Live keys tested as Sandbox: \"These are Live keys\"", r.data.ok === false && /These are Live keys/.test(r.data.error), JSON.stringify(r.data));
  r = await testKeys({ provider: "paypal", paypalMode: "live", paypalClientId: KEYS.paypalLiveClientId, paypalClientSecret: KEYS.paypalLiveClientSecret });
  check("\"Test\" PayPal Live keys typed in before saving: works (live)", r.data.ok === true && r.data.mode === "live", JSON.stringify(r.data));
  r = await testKeys({ provider: "paypal", paypalMode: "live" });
  check("\"Test\" PayPal Live without Live keys (400)", r.status === 400, JSON.stringify(r.data));
  r = await testKeys({ provider: "mollie" });
  check("\"Test\" Mollie: works, lists active methods", r.data.ok === true && ["creditcard", "banktransfer", "klarna", "ideal"].every((m) => r.data.methods?.includes(m)), JSON.stringify(r.data));
  r = await testKeys({ provider: "mollie", mollieApiKey: "test_wrongwrongwrongwrongwrong" });
  check("a wrong Mollie key", r.data.ok === false && /authenticate/.test(r.data.error), JSON.stringify(r.data));
  r = await testKeys({ provider: "bitcoin" });
  check("unknown provider (400)", r.status === 400);

  // ------------------------------------------------------------------
  section("Placing orders");
  r = await placeOrder(userToken, "bitcoin");
  check("a method that doesn't exist (400)", r.status === 400 && /not available/.test(r.data.message), JSON.stringify(r.data));
  r = await placeOrder(userToken, 5);
  check("a method that isn't text (400)", r.status === 400, JSON.stringify(r.data));
  await Setting.collection.updateOne({ key: "site" }, { $set: { "payments.stripe": false } });
  r = await req("GET", "/api/payments/options");
  check("Stripe turned off: not offered", r.status === 200 && !(r.data.methods || []).some((m) => m.id === "stripe"));
  r = await placeOrder(userToken, "stripe");
  check("...and refused for new orders (400)", r.status === 400 && /not available/.test(r.data.message), JSON.stringify(r.data));
  await Setting.collection.updateOne({ key: "site" }, { $set: { "payments.stripe": true } });
  r = await placeOrder(userToken, "paypal", { currency: "EGP" });
  if (r.status === 201 && !r.data.currency?.code) skip("PayPal refuses a currency it doesn't take", "no EGP exchange rate in this database");
  else check("PayPal refuses a currency it doesn't take (EGP, 400)", r.status === 400 && /currency/.test(r.data.message), JSON.stringify(r.data).slice(0, 200));
  r = await placeOrder(userToken, "bank_transfer");
  check("bank transfer order (201, unpaid)", r.status === 201 && r.data.paymentMethod === "bank_transfer" && r.data.paymentStatus === "pending", JSON.stringify(r.data).slice(0, 200));
  const bankOrder = r.data;
  r = await startPayment(userToken, bankOrder);
  check("no payment page for a bank transfer (400)", r.status === 400, JSON.stringify(r.data));
  r = await startPayment(userToken, bankOrder, "cash");
  check("\"cash\" is not an online method (400)", r.status === 400 && /online payment method/.test(r.data.message), JSON.stringify(r.data));
  r = await req("POST", "/api/payments/orders/nope/checkout", { token: userToken, body: {} });
  check("invalid order id (400)", r.status === 400);
  r = await req("POST", `/api/payments/orders/${new mongoose.Types.ObjectId()}/checkout`, { token: userToken, body: {} });
  check("unknown order (404)", r.status === 404);
  r = await req("POST", `/api/payments/orders/${bankOrder._id}/checkout`, { body: {} });
  check("not signed in (401)", r.status === 401);

  // ------------------------------------------------------------------
  section("Stripe Checkout (cards, Apple Pay, Google Pay, Klarna, SEPA…)");
  r = await placeOrder(userToken, "stripe", { lang: "de" });
  check("order with Stripe (201, unpaid)", r.status === 201 && r.data.paymentMethod === "stripe" && r.data.paymentStatus === "pending", JSON.stringify(r.data).slice(0, 200));
  const stripeOrder = r.data;
  r = await startPayment(otherToken, stripeOrder);
  check("someone else can't pay it (403)", r.status === 403);
  r = await startPayment(userToken, stripeOrder, undefined, "de");
  check("checkout answers with Stripe's payment page", r.status === 200 && /^https:\/\/checkout\.stripe\.test\/c\/pay\/cs_test_/.test(r.data.url || ""), JSON.stringify(r.data).slice(0, 300));
  const stripeSession = lastPart(r.data.url);
  let call = lastCall("stripe", "POST", /^\/v1\/checkout\/sessions$/);
  const form = new URLSearchParams(call?.body || "");
  const orderPage = `${STORE}/orders/${stripeOrder._id}`;
  check("amount in cents, in the store currency",
    form.get("line_items[0][price_data][unit_amount]") === String(Math.round(stripeOrder.totalPrice * 100)) && form.get("line_items[0][price_data][currency]") === BASE_CURRENCY.toLowerCase(),
    `${form.get("line_items[0][price_data][unit_amount]")} ${form.get("line_items[0][price_data][currency]")} for ${stripeOrder.totalPrice}`);
  check("back to the order page after paying or cancelling", form.get("success_url") === `${orderPage}?payment=return` && form.get("cancel_url") === `${orderPage}?payment=cancelled`);
  check("order and customer named", form.get("client_reference_id") === stripeOrder._id && form.get("metadata[orderId]") === stripeOrder._id && form.get("metadata[orderNumber]") === stripeOrder.orderNumber && form.get("customer_email") === emailOf(userName));
  check("Stripe's page in the customer's language (de)", form.get("locale") === "de");
  check("pinned API version, one session per attempt (Idempotency-Key)", call?.headers["stripe-version"] === "2024-06-20" && call.headers["idempotency-key"] === `checkout-${stripeOrder._id}-1`);
  check("the page closes after the hold time (60 min)", Math.abs(Number(form.get("expires_at")) - (Date.now() / 1000 + 3600)) < 120, form.get("expires_at"));
  check("methods come from the Stripe Dashboard (no payment_method_types sent)", ![...form.keys()].some((k) => k.startsWith("payment_method_types")));
  let o = await dbOrder(stripeOrder);
  check("the order remembers the payment (open, attempt 1)", o.payment?.provider === "stripe" && o.payment.reference === stripeSession && o.payment.state === "open" && o.payment.attempts === 1, JSON.stringify(o.payment));
  r = await verify(userToken, stripeOrder);
  check("back without paying: still unpaid", r.status === 200 && r.data.paymentStatus === "pending" && r.data.payment?.state === "open");
  stripeMock.pay(stripeSession, "card");
  r = await stripeWebhook("checkout.session.completed", { id: stripeSession }, { signature: "" });
  check("webhook without a signature refused (400)", r.status === 400);
  r = await stripeWebhook("checkout.session.completed", { id: stripeSession }, { secret: "whsec_someoneelse0000" });
  check("webhook signed with another secret refused (400)", r.status === 400);
  r = await stripeWebhook("checkout.session.completed", { id: stripeSession }, { time: Math.floor(Date.now() / 1000) - 3600 });
  check("an old (replayed) webhook refused (400)", r.status === 400);
  o = await dbOrder(stripeOrder);
  check("...none of them changed the order", o.paymentStatus === "pending");
  r = await stripeWebhook("checkout.session.completed", { id: stripeSession });
  o = await dbOrder(stripeOrder);
  check("signed webhook: order paid by card, payment id saved",
    r.status === 200 && o.paymentStatus === "paid" && o.payment.state === "paid" && o.payment.method === "card" && /^pi_zz/.test(o.payment.transactionId || "") && Boolean(o.payment.paidAt),
    JSON.stringify({ status: r.status, data: r.data, paymentStatus: o.paymentStatus, payment: o.payment }));
  r = await stripeWebhook("checkout.session.completed", { id: "cs_test_doesnotexist" });
  check("webhook about an unknown session: ignored (200)", r.status === 200, JSON.stringify(r.data));
  r = await startPayment(userToken, stripeOrder);
  check("a paid order can't be paid again (400)", r.status === 400 && /already paid/.test(r.data.message), JSON.stringify(r.data));
  stripeMock.refund(stripeSession);
  r = await stripeWebhook("charge.refunded", { id: `ch_zz${hex(4)}`, object: "charge", payment_intent: o.payment.transactionId });
  o = await dbOrder(stripeOrder);
  check("refunded in Stripe: order marked refunded", r.status === 200 && o.paymentStatus === "refunded" && o.payment.state === "refunded", JSON.stringify({ ps: o.paymentStatus, payment: o.payment }));

  section("Stripe: SEPA Direct Debit (the money arrives days later)");
  r = await placeOrder(userToken, "stripe");
  const sepaOrder = r.data;
  r = await startPayment(userToken, sepaOrder);
  const sepaSession = lastPart(r.data.url);
  stripeMock.processing(sepaSession, "sepa_debit");
  r = await stripeWebhook("checkout.session.completed", { id: sepaSession });
  o = await dbOrder(sepaOrder);
  check("finished, money on its way: still unpaid, marked as processing", r.status === 200 && o.paymentStatus === "pending" && o.payment.state === "processing" && o.payment.method === "sepa_debit", JSON.stringify(o.payment));
  stripeMock.pay(sepaSession);
  r = await stripeWebhook("checkout.session.async_payment_succeeded", { id: sepaSession });
  o = await dbOrder(sepaOrder);
  check("the money arrived: paid", o.paymentStatus === "paid" && o.payment.method === "sepa_debit");

  r = await placeOrder(userToken, "stripe");
  const failedOrder = r.data;
  r = await startPayment(userToken, failedOrder);
  const failedSession = lastPart(r.data.url);
  stripeMock.fail(failedSession);
  r = await stripeWebhook("checkout.session.async_payment_failed", { id: failedSession });
  o = await dbOrder(failedOrder);
  check("the bank refused the debit: order marked failed", o.paymentStatus === "failed" && o.payment.state === "failed", JSON.stringify(o.payment));
  r = await startPayment(userToken, failedOrder);
  call = lastCall("stripe", "POST", /^\/v1\/checkout\/sessions$/);
  check("the customer can try again (attempt 2, a new session)", r.status === 200 && lastPart(r.data.url) !== failedSession && call.headers["idempotency-key"] === `checkout-${failedOrder._id}-2` && r.data.order?.paymentStatus === "pending", JSON.stringify(r.data).slice(0, 200));

  // ------------------------------------------------------------------
  section("PayPal Checkout");
  r = await placeOrder(userToken, "paypal", { lang: "de" });
  check("order with PayPal (201)", r.status === 201 && r.data.paymentMethod === "paypal", JSON.stringify(r.data).slice(0, 200));
  const ppOrder = r.data;
  r = await startPayment(userToken, ppOrder, undefined, "de");
  check("checkout answers with PayPal's approval page", r.status === 200 && /^https:\/\/www\.sandbox\.paypal\.com\/checkoutnow\?token=/.test(r.data.url || ""), JSON.stringify(r.data).slice(0, 300));
  const ppId = paypalIdOf(r.data.url);
  call = lastCall("paypal", "POST", /^\/v2\/checkout\/orders$/);
  const ppBody = JSON.parse(call?.body || "{}");
  const unit = ppBody.purchase_units?.[0] || {};
  const ctx = ppBody.payment_source?.paypal?.experience_context || {};
  check("the sandbox API (sandbox keys)", call?.provider === "paypal-sandbox" && Boolean(lastCall("paypal-sandbox", "POST", /^\/v1\/oauth2\/token$/)));
  check("the order remembers the payment was made in Sandbox", (await dbOrder(ppOrder)).payment?.mode === "sandbox");
  check("capture intent, amount as text with 2 decimals", ppBody.intent === "CAPTURE" && unit.amount?.currency_code === BASE_CURRENCY && unit.amount.value === ppOrder.totalPrice.toFixed(2), JSON.stringify(unit.amount));
  check("order number as invoice id (PayPal refuses paying it twice)", unit.invoice_id === ppOrder.orderNumber && unit.custom_id === ppOrder._id);
  check("delivery address sent for Seller Protection (Germany -> DE)", unit.shipping?.address?.country_code === "DE" && unit.shipping.address.postal_code === "10115" && ctx.shipping_preference === "SET_PROVIDED_ADDRESS", JSON.stringify(unit.shipping));
  check("PayPal's page in German, \"Pay now\", back to the order page",
    ctx.locale === "de-DE" && ctx.user_action === "PAY_NOW" && ctx.return_url === `${STORE}/orders/${ppOrder._id}?payment=return` && ctx.cancel_url === `${STORE}/orders/${ppOrder._id}?payment=cancelled`,
    JSON.stringify(ctx));
  check("one PayPal order per attempt (PayPal-Request-Id)", call?.headers["paypal-request-id"] === `order-${ppOrder._id}-1`);
  r = await verify(userToken, ppOrder);
  check("not approved yet: unpaid, nothing captured", r.data.paymentStatus === "pending" && !mock.paypal.get(ppId).captures);
  paypalMock.approve(ppId);
  r = await verify(userToken, ppOrder);
  o = await dbOrder(ppOrder);
  check("approved: this server captures it, order paid",
    r.status === 200 && o.paymentStatus === "paid" && o.payment.state === "paid" && /^CAP/.test(o.payment.transactionId || "") && mock.paypal.get(ppId).captures === 1,
    JSON.stringify({ ps: o.paymentStatus, payment: o.payment }));
  check("the capture is idempotent (PayPal-Request-Id)", lastCall("paypal", "POST", /\/capture$/)?.headers["paypal-request-id"] === `capture-${ppId}`);
  r = await paypalWebhook("PAYMENT.CAPTURE.COMPLETED", { id: o.payment.transactionId, supplementary_data: { related_ids: { order_id: ppId } } });
  check("its webhook afterwards: no second capture", r.status === 200 && mock.paypal.get(ppId).captures === 1 && (await dbOrder(ppOrder)).paymentStatus === "paid");
  r = await paypalWebhook("CHECKOUT.ORDER.APPROVED", { id: "ZZUNKNOWN0000000" });
  check("webhook about an unknown PayPal order: ignored (200)", r.status === 200, JSON.stringify(r.data));

  r = await placeOrder(userToken, "paypal");
  const ppOrder2 = r.data;
  r = await startPayment(userToken, ppOrder2);
  const ppId2 = paypalIdOf(r.data.url);
  paypalMock.approve(ppId2);
  r = await paypalWebhook("CHECKOUT.ORDER.APPROVED", { id: ppId2 });
  o = await dbOrder(ppOrder2);
  check("approved, then the window closed: the webhook captures it", r.status === 200 && o.paymentStatus === "paid" && mock.paypal.get(ppId2).captures === 1, JSON.stringify(o.payment));

  r = await placeOrder(userToken, "paypal");
  const ppOrder3 = r.data;
  r = await startPayment(userToken, ppOrder3);
  const ppId3 = paypalIdOf(r.data.url);
  paypalMock.approve(ppId3, { decline: true });
  r = await verify(userToken, ppOrder3);
  check("card refused at capture: order marked failed", r.status === 200 && r.data.paymentStatus === "failed" && r.data.payment?.state === "failed", JSON.stringify(r.data.payment));
  r = await startPayment(userToken, ppOrder3);
  call = lastCall("paypal", "POST", /^\/v2\/checkout\/orders$/);
  const ppId3b = r.data.url ? paypalIdOf(r.data.url) : null;
  check("the customer pays again: a new PayPal order (attempt 2)",
    r.status === 200 && ppId3b && ppId3b !== ppId3 && call.headers["paypal-request-id"] === `order-${ppOrder3._id}-2` && r.data.order?.payment?.attempts === 2 && r.data.order.paymentStatus === "pending",
    JSON.stringify(r.data).slice(0, 300));
  paypalMock.approve(ppId3b);
  r = await verify(userToken, ppOrder3);
  check("...and that one is paid", r.data.paymentStatus === "paid");

  paypalMock.refund(ppId);
  r = await paypalWebhook("PAYMENT.CAPTURE.REFUNDED", { id: `REFZZ${hex(4)}`, links: [{ rel: "up", method: "GET", href: `https://api.sandbox.paypal.com/v2/payments/captures/${paypalMock.captureId(ppId)}` }] });
  o = await dbOrder(ppOrder);
  check("refunded in PayPal: order marked refunded", r.status === 200 && o.paymentStatus === "refunded", JSON.stringify({ ps: o.paymentStatus, payment: o.payment }));

  // Going Live while a Sandbox payment is still open: it is checked with the Sandbox keys
  r = await placeOrder(userToken, "paypal");
  const ppOrder4 = r.data;
  r = await startPayment(userToken, ppOrder4);
  const ppId4 = paypalIdOf(r.data.url);
  paypalMock.approve(ppId4);
  r = await savePayments({ ...testPayments, stripeSecretKey: MASK, stripeWebhookSecret: MASK, paypalSandboxClientSecret: MASK, mollieApiKey: MASK,
    paypalMode: "live", paypalLiveClientId: KEYS.paypalLiveClientId, paypalLiveClientSecret: KEYS.paypalLiveClientSecret });
  check("switched to Live with the Live keys (200)", r.status === 200 && r.data.payments?.paypalMode === "live", JSON.stringify(r.data).slice(0, 200));
  r = await req("GET", "/api/payments/options");
  check("checkout: PayPal no longer marked as test", (r.data.methods || []).find((m) => m.id === "paypal")?.test === false, JSON.stringify(r.data.methods));
  r = await verify(userToken, ppOrder4);
  call = lastCall("paypal", "POST", /\/capture$/);
  check("an open Sandbox payment is still captured with the Sandbox keys after going Live",
    r.data.paymentStatus === "paid" && call?.provider === "paypal-sandbox", JSON.stringify({ ps: r.data.paymentStatus, provider: call?.provider }));
  r = await placeOrder(userToken, "paypal");
  r = await startPayment(userToken, r.data);
  call = lastCall("paypal", "POST", /^\/v2\/checkout\/orders$/);
  check("a new PayPal payment goes to the live API", call?.provider === "paypal-live" && r.data.order?.payment?.mode === "live", JSON.stringify({ provider: call?.provider, mode: r.data.order?.payment?.mode }));
  r = await savePayments({ ...testPayments, stripeSecretKey: MASK, stripeWebhookSecret: MASK, paypalSandboxClientSecret: MASK, mollieApiKey: MASK,
    paypalLiveClientId: KEYS.paypalLiveClientId, paypalLiveClientSecret: MASK });
  check("back to Sandbox, both key pairs kept", r.status === 200 && r.data.payments?.paypalMode === "sandbox" && r.data.payments.paypalLiveClientSecret === MASK, JSON.stringify(r.data).slice(0, 200));

  // ------------------------------------------------------------------
  section("Mollie (cards, PayPal, Klarna, SEPA, iDEAL, Bancontact, EPS, bank transfer…)");
  r = await placeOrder(userToken, "mollie", { lang: "fr" });
  check("order with Mollie (201)", r.status === 201 && r.data.paymentMethod === "mollie", JSON.stringify(r.data).slice(0, 200));
  const mOrder = r.data;
  r = await startPayment(userToken, mOrder, undefined, "fr");
  check("checkout answers with Mollie's page", r.status === 200 && /^https:\/\/www\.mollie\.com\/checkout\/select-method\/tr_/.test(r.data.url || ""), JSON.stringify(r.data).slice(0, 300));
  const mId = lastPart(r.data.url);
  call = lastCall("mollie", "POST", /^\/v2\/payments$/);
  const mBody = JSON.parse(call?.body || "{}");
  check("amount as text with 2 decimals, store currency", mBody.amount?.currency === BASE_CURRENCY && mBody.amount.value === mOrder.totalPrice.toFixed(2), JSON.stringify(mBody.amount));
  check("its webhook address is sent (the API address is public)", mBody.webhookUrl === `${API_PUBLIC}/api/payments/webhooks/mollie`);
  check("back to the order page, Mollie's page in French",
    mBody.redirectUrl === `${STORE}/orders/${mOrder._id}?payment=return` && mBody.cancelUrl === `${STORE}/orders/${mOrder._id}?payment=cancelled` && mBody.locale === "fr_FR");
  check("one payment per attempt (Idempotency-Key)", call?.headers["idempotency-key"] === `payment-${mOrder._id}-1` && mBody.metadata?.orderId === mOrder._id);
  r = await mollieWebhook("tr_zzunknown1");
  check("webhook about an unknown payment: 200, empty answer", r.status === 200 && r.data === "", JSON.stringify(r.data));
  r = await mollieWebhook("../../etc/passwd");
  check("webhook with a malformed id: 200, not looked up", r.status === 200 && !callsTo("mollie", "GET", /etc/).length);
  mollieMock.set(mId, { status: "paid", method: "creditcard", isCancelable: false });
  r = await mollieWebhook(mId);
  o = await dbOrder(mOrder);
  check("Mollie's webhook: order paid by card", r.status === 200 && o.paymentStatus === "paid" && o.payment.method === "creditcard" && o.payment.transactionId === mId, JSON.stringify(o.payment));

  r = await placeOrder(userToken, "mollie");
  const mBank = r.data;
  r = await startPayment(userToken, mBank);
  const mBankId = lastPart(r.data.url);
  mollieMock.set(mBankId, { method: "banktransfer" }); // stays "open" until the money arrives
  r = await verify(userToken, mBank);
  check("bank transfer through Mollie: waiting for the money (unpaid, processing)", r.data.paymentStatus === "pending" && r.data.payment?.state === "processing", JSON.stringify(r.data.payment));

  r = await placeOrder(userToken, "mollie");
  const mCancel = r.data;
  r = await startPayment(userToken, mCancel);
  const mCancelId = lastPart(r.data.url);
  mollieMock.set(mCancelId, { status: "canceled", isCancelable: false });
  r = await verify(userToken, mCancel);
  check("cancelled on Mollie's page: order marked failed", r.data.paymentStatus === "failed" && r.data.payment?.state === "cancelled", JSON.stringify(r.data.payment));
  r = await startPayment(userToken, mCancel, "stripe");
  check("then paid with another method: Stripe's page, attempt 2",
    r.status === 200 && /checkout\.stripe\.test/.test(r.data.url || "") && r.data.order?.paymentMethod === "stripe" && r.data.order.payment?.attempts === 2 && r.data.order.paymentStatus === "pending",
    JSON.stringify(r.data).slice(0, 300));

  // ------------------------------------------------------------------
  section("Changing the method, two browser tabs");
  r = await placeOrder(userToken, "stripe");
  const twoTabs = r.data;
  r = await startPayment(userToken, twoTabs);
  const tabA = lastPart(r.data.url);
  r = await startPayment(userToken, twoTabs, "mollie");
  const tabB = r.data.url ? lastPart(r.data.url) : null;
  check("switching to Mollie closes the open Stripe page first",
    r.status === 200 && mock.stripe.get(tabA).status === "expired" && r.data.order?.paymentMethod === "mollie" && r.data.order.payment?.reference === tabB && r.data.order.payment.attempts === 2,
    JSON.stringify(r.data).slice(0, 300));
  stripeMock.pay(tabA); // Stripe finished the first page just before it closed
  r = await stripeWebhook("checkout.session.completed", { id: tabA });
  o = await dbOrder(twoTabs);
  check("a payment made on the earlier page still counts (paid with Stripe)",
    r.status === 200 && o.paymentStatus === "paid" && o.paymentMethod === "stripe" && o.payment.provider === "stripe" && o.payment.reference === tabA,
    JSON.stringify({ ps: o.paymentStatus, pm: o.paymentMethod, payment: o.payment }));

  r = await placeOrder(userToken, "stripe");
  const paidTab = r.data;
  r = await startPayment(userToken, paidTab);
  stripeMock.pay(lastPart(r.data.url));
  const paypalOrdersBefore = callsTo("paypal", "POST", /^\/v2\/checkout\/orders$/).length;
  r = await startPayment(userToken, paidTab, "paypal");
  check("paid in another tab, then \"pay with PayPal\": no PayPal order, order paid",
    r.status === 200 && r.data.url === null && r.data.order?.paymentStatus === "paid" && callsTo("paypal", "POST", /^\/v2\/checkout\/orders$/).length === paypalOrdersBefore,
    JSON.stringify(r.data).slice(0, 300));

  r = await placeOrder(userToken, "stripe");
  const cancelMe = r.data;
  r = await req("PATCH", `/api/orders/${cancelMe._id}/cancel`, { token: userToken });
  check("the customer cancels an unpaid order", r.status === 200, JSON.stringify(r.data).slice(0, 200));
  r = await startPayment(userToken, cancelMe);
  check("a cancelled order can't be paid (400)", r.status === 400 && /cancelled/.test(r.data.message), JSON.stringify(r.data));

  // ------------------------------------------------------------------
  section("Background check: unpaid online orders after the hold time");
  const payments = require("../utils/payments");
  const testUsers = (await User.find({ username: { $in: created.users } }).select("_id").lean()).map((u) => u._id);
  const now = Date.now();
  const others = await Order.countDocuments({
    user: { $nin: testUsers },
    paymentMethod: { $in: payments.ONLINE_METHODS },
    paymentStatus: { $in: ["pending", "failed"] },
    status: "pending",
    createdAt: { $lt: new Date(now - 10 * 60 * 1000) },
  });
  if (others) {
    skip("background check", `${others} other unpaid online orders in this database would be checked too`);
  } else {
    const twoHoursAgo = new Date(now - 2 * 3600 * 1000);
    // Made 2 hours ago (straight in the collection: createdAt can't be changed through the model)
    const age = (order, fields = {}) => Order.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(order._id) },
      { $set: { createdAt: twoHoursAgo, ...fields }, $unset: { "payment.checkedAt": "" } },
    );
    r = await placeOrder(userToken, "stripe", { quantity: 2 });
    const left = r.data; // payment page opened, then left
    r = await startPayment(userToken, left);
    const leftSession = lastPart(r.data.url);
    await age(left, { "payment.startedAt": twoHoursAgo });
    r = await placeOrder(userToken, "stripe");
    const neverOpened = r.data; // payment page never opened
    await age(neverOpened);
    r = await placeOrder(userToken, "mollie");
    const onItsWay = r.data; // bank transfer through Mollie, money not there yet
    r = await startPayment(userToken, onItsWay);
    mollieMock.set(lastPart(r.data.url), { method: "banktransfer" });
    await age(onItsWay, { "payment.startedAt": twoHoursAgo });
    r = await placeOrder(userToken, "stripe");
    const paidNoWebhook = r.data; // paid, but no webhook came
    r = await startPayment(userToken, paidNoWebhook);
    stripeMock.pay(lastPart(r.data.url));
    await age(paidNoWebhook, { "payment.startedAt": twoHoursAgo });
    r = await placeOrder(userToken, "stripe");
    const retried = r.data; // ordered 2 hours ago, payment page opened again 5 minutes ago
    r = await startPayment(userToken, retried);
    await age(retried, { "payment.startedAt": new Date(now - 5 * 60 * 1000) });

    const stockBefore = (await Product.findOne({ id: product.id }).lean()).stock;
    await payments.reconcile();
    const [a, b, c, d, e] = await Promise.all([left, neverOpened, onItsWay, paidNoWebhook, retried].map(dbOrder));
    check("page left open: Stripe page closed, order cancelled, marked failed", a.status === "cancelled" && a.paymentStatus === "failed" && mock.stripe.get(leftSession).status === "expired", JSON.stringify({ s: a.status, ps: a.paymentStatus, p: a.payment }));
    check("page never opened: order cancelled", b.status === "cancelled" && b.paymentStatus === "failed", JSON.stringify({ s: b.status, ps: b.paymentStatus }));
    check("money on its way (bank transfer): not cancelled", c.status === "pending" && c.payment?.state === "processing", JSON.stringify({ s: c.status, p: c.payment }));
    check("paid without a webhook: found and marked paid, not cancelled", d.status === "pending" && d.paymentStatus === "paid", JSON.stringify({ s: d.status, ps: d.paymentStatus }));
    check("payment page opened again recently: not cancelled yet", e.status === "pending" && e.paymentStatus === "pending", JSON.stringify({ s: e.status, ps: e.paymentStatus }));
    const stockAfter = (await Product.findOne({ id: product.id }).lean()).stock;
    check("the cancelled orders' stock is back (2 + 1)", stockAfter === stockBefore + 3, `${stockBefore} -> ${stockAfter}`);
  }

  // ------------------------------------------------------------------
  section("Withdrawal function (§ 356a BGB)");
  const withdraw = (body, token) => req("POST", "/api/orders/withdrawal", { token, body });
  r = await withdraw({ orderNumber: sepaOrder.orderNumber.toLowerCase(), name: "ZZ Tester", email: emailOf(userName).toUpperCase(), message: "zz test withdrawal" });
  check("without signing in: order number + email (201)", r.status === 201 && r.data.orderNumber === sepaOrder.orderNumber && Boolean(r.data.requestedAt), JSON.stringify(r.data));
  const firstAt = r.data.requestedAt;
  check("emails off: the answer says no email went out (emailed: false)", r.data.emailed === false, JSON.stringify(r.data));
  r = await withdraw({ orderNumber: sepaOrder.orderNumber, name: "ZZ Tester", email: emailOf(userName) });
  check("sent twice: the first request stays (same time)", r.status === 201 && r.data.requestedAt === firstAt);
  o = await dbOrder(sepaOrder);
  check("saved on the order (from the form, with the message)", o.withdrawal?.source === "form" && o.withdrawal.message === "zz test withdrawal" && o.withdrawal.email === emailOf(userName));
  r = await withdraw({ orderNumber: sepaOrder.orderNumber, name: "ZZ Tester", email: emailOf(otherName) });
  check("another email address: not found (404)", r.status === 404 && /couldn't find an order/.test(r.data.message), JSON.stringify(r.data));
  r = await withdraw({ orderNumber: "ORD-ZZ-NOPE", name: "ZZ Tester", email: emailOf(userName) });
  check("unknown order number: the same answer (404)", r.status === 404 && /couldn't find an order/.test(r.data.message));
  r = await withdraw({ orderNumber: sepaOrder.orderNumber, email: emailOf(userName) });
  check("without a name (400)", r.status === 400);
  r = await withdraw({ orderNumber: ppOrder2.orderNumber, name: "ZZ Tester" }, userToken);
  o = await dbOrder(ppOrder2);
  check("signed in as the customer: no email needed (201)", r.status === 201 && r.data.email === emailOf(userName) && o.withdrawal?.source === "account", JSON.stringify(r.data));
  r = await withdraw({ orderNumber: mOrder.orderNumber, name: "ZZ Other" }, otherToken);
  check("signed in as someone else, no email: not found (404)", r.status === 404);

  // ------------------------------------------------------------------
  section("Order emails (§ 312i, § 312f, § 356a BGB) and Admin > Email");
  const smtp = await startMockSmtp({ user: "zz-shop@example.test", pass: KEYS.smtpPass });
  mailServers.push(smtp);
  const shopCopies = emailOf(`zz_pshop_${rand}`);
  const mailSettings = {
    provider: "smtp",
    from: "zz-shop@example.test",
    fromName: "ZZ Shop",
    replyTo: "",
    notify: shopCopies,
    smtpHost: "127.0.0.1",
    smtpPort: smtp.port,
    smtpUser: "zz-shop@example.test",
    smtpPass: KEYS.smtpPass,
    apiKey: "",
    mailgunDomain: "",
    mailgunRegion: "eu",
  };
  const saveMail = (mail, token = adminToken) => req("PUT", "/api/admin/settings", { token, body: { mail } });
  const testMail = (body, token = adminToken) => req("POST", "/api/admin/mail/test", { token, body });
  // Messages the fake mail server got for an address (from message number `from` on)
  const inbox = (address, from = 0) => smtp.messages.slice(from).filter((x) => x.to.includes(address))
    .map((x) => ({ rcpt: x.to, secure: x.secure, authUser: x.authUser, ...readMessage(x.data) }));
  const mailTo = (address, subjectPart, from = 0, ms = 5000) => waitFor(() => inbox(address, from).find((x) => x.subject.includes(subjectPart)), ms);
  const flat = (text) => String(text || "").replace(/\s+/g, " ");

  r = await req("GET", "/api/admin/mail", { token: userToken });
  check("customers can't see the email settings (403)", r.status === 403);
  r = await req("GET", "/api/admin/mail", { token: adminToken });
  check("turned off: Admin > Email says so", r.status === 200 && r.data.provider === "off" && r.data.ready === false && /turned off/.test(r.data.problem || ""), JSON.stringify(r.data));
  r = await saveMail({ ...mailSettings, from: "" });
  check("SMTP without a sender address (400)", r.status === 400 && /sender address/.test(r.data.message), JSON.stringify(r.data));
  r = await saveMail({ ...mailSettings, from: "not-an-address" });
  check("a sender that isn't an email address (400)", r.status === 400, JSON.stringify(r.data));
  r = await saveMail({ ...mailSettings, smtpHost: "" });
  check("SMTP without a server (400)", r.status === 400 && /SMTP server/.test(r.data.message), JSON.stringify(r.data));
  r = await saveMail({ ...mailSettings, smtpPass: "" });
  check("SMTP user name without a password (400)", r.status === 400 && /SMTP server, user name and password/.test(r.data.message), JSON.stringify(r.data));
  r = await saveMail({ ...mailSettings, smtpHost: "smtp host!" });
  check("a server name with spaces (400)", r.status === 400 && /server name/.test(r.data.message), JSON.stringify(r.data));
  r = await saveMail({ ...mailSettings, provider: "brevo" });
  check("an email service without its API key (400)", r.status === 400 && /API key of the email service/.test(r.data.message), JSON.stringify(r.data));
  r = await saveMail({ ...mailSettings, provider: "mailgun", apiKey: KEYS.mailApiKey });
  check("Mailgun without its sending domain (400)", r.status === 400 && /Mailgun sending domain/.test(r.data.message), JSON.stringify(r.data));
  r = await saveMail({ ...mailSettings, provider: "pigeon" });
  check("an unknown service (400)", r.status === 400, JSON.stringify(r.data));
  r = await saveMail(mailSettings, userToken);
  check("customers can't change them (403)", r.status === 403);
  r = await saveMail(mailSettings);
  check("valid SMTP settings saved (200), the password masked in the answer", r.status === 200 && r.data.mail?.smtpPass === MASK && r.data.mail.smtpHost === "127.0.0.1" && r.data.mail.smtpPort === smtp.port, JSON.stringify(r.data.mail || r.data));
  r = await saveMail({ ...mailSettings, smtpPass: MASK });
  check("saving again with the masked password keeps the saved one", r.status === 200 && (await Setting.collection.findOne({ key: "site" })).mail?.smtpPass === KEYS.smtpPass);
  r = await req("GET", "/api/settings");
  check("the storefront's settings: no email settings, no password", r.status === 200 && !("mail" in r.data) && !JSON.stringify(r.data).includes(KEYS.smtpPass));
  r = await req("GET", "/api/admin/mail", { token: adminToken });
  check("Admin > Email: ready, values from the dashboard, copies to the shop address",
    r.status === 200 && r.data.ready === true && r.data.provider === "smtp" && r.data.problem === null && r.data.sources?.smtpPass === "settings" && r.data.notify === shopCopies && r.data.fromName === "ZZ Shop",
    JSON.stringify(r.data));

  // "Send a test email"
  r = await testMail({ to: emailOf("zz_ptest") }, userToken);
  check("customers can't send test emails (403)", r.status === 403);
  let mark = smtp.messages.length;
  r = await testMail({ to: emailOf(`zz_ptest_${rand}`), lang: "de" });
  let m = inbox(emailOf(`zz_ptest_${rand}`), mark)[0];
  check("test email with the saved settings: sent, signed in with the SMTP user", r.status === 200 && r.data.ok === true && m?.authUser === mailSettings.smtpUser, JSON.stringify(r.data));
  check("...from the shop's address and name, in German, text and HTML", m && m.from.includes("<zz-shop@example.test>") && m.from.includes("ZZ Shop") && m.subject === "Test-E-Mail aus Ihrem Shop" && m.text.length > 0 && /<html/i.test(m.html), m && JSON.stringify({ from: m.from, subject: m.subject }));
  mark = smtp.messages.length;
  r = await testMail({ to: "", mail: { ...mailSettings, smtpPass: MASK } });
  check("no address given: it goes to the signed-in admin; the masked password is the saved one", r.data.ok === true && inbox(emailOf(adminName), mark).length === 1, JSON.stringify(r.data));
  r = await testMail({ to: emailOf("zz_ptest"), mail: { ...mailSettings, smtpPass: "zz-wrong-password" } });
  check("a wrong password typed (not saved): the mail server's own answer", r.status === 200 && r.data.ok === false && /535/.test(r.data.error || ""), JSON.stringify(r.data));
  r = await testMail({ to: "nobody" });
  check("not an email address (400)", r.status === 400);
  r = await testMail({ to: emailOf("zz_ptest"), mail: { ...mailSettings, smtpPort: await freePort() } });
  check("a mail server that can't be reached: said so", r.data.ok === false && /Could not reach the mail server/.test(r.data.error || ""), JSON.stringify(r.data));
  r = await testMail({ to: emailOf("zz_ptest"), mail: { ...mailSettings, provider: "off" } });
  check("turned off: nothing to test", r.data.ok === false && /turned off/.test(r.data.error || ""), JSON.stringify(r.data));
  if (testCert) {
    const tlsSmtp = await startMockSmtp({ user: "zz-tls", pass: KEYS.smtpPass, tls: testCert });
    mailServers.push(tlsSmtp);
    r = await testMail({ to: emailOf("zz_ptls"), mail: { ...mailSettings, smtpHost: "localhost", smtpPort: tlsSmtp.port, smtpUser: "zz-tls", smtpPass: KEYS.smtpPass } });
    check("port 587 (STARTTLS): encrypted before signing in", r.data.ok === true && tlsSmtp.messages.length === 1 && tlsSmtp.messages[0].secure === true && tlsSmtp.messages[0].authUser === "zz-tls", JSON.stringify(r.data));
    // Port 465 can't be opened without root: the SSL/TLS start is checked here directly
    const sslSmtp = await startMockSmtp({ user: "zz-ssl", pass: KEYS.smtpPass, tls: testCert, implicitTls: true });
    mailServers.push(sslSmtp);
    const { sendSmtp, buildMime } = require("../utils/mail/smtp");
    const systemCAs = tls.getCACertificates("default");
    tls.setDefaultCACertificates([...systemCAs, testCert.cert.toString()]);
    try {
      await sendSmtp({ host: "localhost", port: sslSmtp.port, secure: true, user: "zz-ssl", pass: KEYS.smtpPass, envelopeFrom: "zz-shop@example.test", recipients: [emailOf("zz_pssl")],
        message: buildMime({ from: "zz-shop@example.test", fromName: "ZZ Shop", to: [emailOf("zz_pssl")], subject: "ZZ SSL", text: "ZZ", html: "<p>ZZ</p>" }) });
      check("port 465 (SSL/TLS from the start): sent", sslSmtp.messages.length === 1 && sslSmtp.messages[0].secure === true);
    } catch (err) {
      check("port 465 (SSL/TLS from the start): sent", false, err.message);
    } finally {
      tls.setDefaultCACertificates(systemCAs);
    }
    let refused = "";
    await sendSmtp({ host: "localhost", port: sslSmtp.port, secure: true, user: "zz-ssl", pass: KEYS.smtpPass, envelopeFrom: "zz-shop@example.test", recipients: [emailOf("zz_pssl")], message: "x", timeout: 5000 })
      .catch((err) => { refused = err.message; });
    check("a certificate nobody vouches for is refused (the password is not sent)", /certificate/.test(refused) && sslSmtp.messages.length === 1, refused);
  } else {
    skip("STARTTLS and SSL/TLS mail servers", "openssl is not installed");
  }

  // The email services' web APIs
  const services = [
    ["Brevo", "brevo", {}, "brevo", "Key not found"],
    ["Resend", "resend", {}, "resend", "API key is invalid"],
    ["Postmark", "postmark", {}, "postmark", "valid Server token"],
    ["SendGrid", "sendgrid", {}, "sendgrid", "authorization grant is invalid"],
    ["Mailgun (EU)", "mailgun", { mailgunDomain: "mg.example.test", mailgunRegion: "eu" }, "mailgun-eu", "Forbidden"],
    ["Mailgun (US)", "mailgun", { mailgunDomain: "mg.example.test", mailgunRegion: "us" }, "mailgun-us", "Forbidden"],
  ];
  for (const [label, provider, extra, service, refusal] of services) {
    const count = mock.emails.length;
    r = await testMail({ to: emailOf("zz_papi"), lang: "en", mail: { ...mailSettings, provider, apiKey: KEYS.mailApiKey, ...extra } });
    const sent = mock.emails[count];
    check(`${label}: test email accepted, to the right address, from the shop, text and HTML`,
      r.data.ok === true && sent?.service === service && sent.to.join() === emailOf("zz_papi") && sent.from.includes("zz-shop@example.test")
        && sent.subject === "Test email from your shop" && /<html/i.test(sent.html) && sent.text.length > 0 && (provider !== "mailgun" || sent.domain === "mg.example.test"),
      JSON.stringify({ r: r.data, sent: sent && { ...sent, html: sent.html.length, text: sent.text.length } }));
    r = await testMail({ to: emailOf("zz_papi"), mail: { ...mailSettings, provider, apiKey: MAIL_BAD_KEY, ...extra } });
    check(`${label}: a wrong API key gives the service's own answer`, r.data.ok === false && (r.data.error || "").includes(refusal) && (r.data.error || "").includes("401"), JSON.stringify(r.data));
  }

  // An order: "we have received your order" to the customer right away, a copy to the shop
  mark = smtp.messages.length;
  r = await placeOrder(userToken, "bank_transfer", { lang: "de" });
  check("bank transfer order with emails on (201)", r.status === 201, JSON.stringify(r.data).slice(0, 200));
  const mailOrder = r.data;
  const receivedMail = await mailTo(emailOf(userName), `Eingangsbestätigung Ihrer Bestellung ${mailOrder.orderNumber}`, mark);
  check("the customer gets the order receipt (German, as the order was placed in German)", Boolean(receivedMail), JSON.stringify(inbox(emailOf(userName), mark).map((x) => x.subject)));
  check("...with what to transfer where: IBAN, amount, order number as the reference",
    Boolean(receivedMail) && flat(receivedMail.text).replace(/ /g, "").includes("DE89370400440532013000") && receivedMail.text.includes(mailOrder.orderNumber) && receivedMail.text.includes("ZZ Test GmbH"),
    receivedMail && flat(receivedMail.text).slice(0, 600));
  check("...and it is not yet the contract confirmation (no terms attached)", Boolean(receivedMail) && !receivedMail.text.includes("Hiermit widerrufe(n) ich/wir"));
  const shopCopy = await mailTo(shopCopies, mailOrder.orderNumber, mark);
  check("the shop gets a copy of the new order", Boolean(shopCopy), JSON.stringify(inbox(shopCopies, mark).map((x) => x.subject)));
  o = await dbOrder(mailOrder);
  check("the order remembers the receipt went out, and its language", Boolean(o.emails?.received) && !o.emails?.confirmation && o.lang === "de", JSON.stringify({ emails: o.emails, lang: o.lang }));

  // The contract: confirmed by the shop (offline payment) -> the contract confirmation
  mark = smtp.messages.length;
  r = await req("PATCH", `/api/orders/${mailOrder._id}/status`, { token: adminToken, body: { status: "confirmed" } });
  const contractMail = await mailTo(emailOf(userName), `Vertragsbestätigung zu Ihrer Bestellung ${mailOrder.orderNumber}`, mark);
  check("order confirmed: the customer gets the contract confirmation", r.status === 200 && Boolean(contractMail), JSON.stringify(inbox(emailOf(userName), mark).map((x) => x.subject)));
  const contractText = flat(contractMail?.text);
  check("...with the terms (AGB), the withdrawal policy and the model withdrawal form",
    contractText.toLowerCase().includes("allgemeine geschäftsbedingungen") && contractText.includes("§ 3 Vertragsschluss") && contractText.includes("binnen vierzehn Tagen ohne Angabe von Gründen")
      && contractText.includes("Muster-Widerrufsformular") && contractText.includes("Hiermit widerrufe(n) ich/wir"),
    contractText.slice(0, 300));
  check("...and the ordered product", contractText.includes(`ZZ Pay Product ${rand}`));
  r = await req("PATCH", `/api/orders/${mailOrder._id}/status`, { token: adminToken, body: { status: "shipped" } });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  check("shipped afterwards: no second contract confirmation", r.status === 200 && inbox(emailOf(userName), mark).filter((x) => x.subject.includes("Vertragsbestätigung")).length === 1);
  o = await dbOrder(mailOrder);
  check("the order remembers the contract confirmation went out", Boolean(o.emails?.confirmation));

  // Paid online -> the contract confirmation (in English: placed in English)
  mark = smtp.messages.length;
  r = await placeOrder(userToken, "stripe", { lang: "en" });
  const paidOrder = r.data;
  r = await startPayment(userToken, paidOrder);
  const paidSession = r.data?.url ? lastPart(r.data.url) : "";
  stripeMock.pay(paidSession, "card");
  r = await stripeWebhook("checkout.session.completed", { id: paidSession });
  const paidMail = await mailTo(emailOf(userName), `Contract confirmation for your order ${paidOrder.orderNumber}`, mark);
  const paidText = flat(paidMail?.text);
  check("paid by card: the contract confirmation in English with the terms, the withdrawal policy and the model form",
    Boolean(paidMail) && paidText.toLowerCase().includes("terms and conditions") && paidText.includes("Conclusion of the contract") && paidText.includes("within fourteen days without giving any reason") && paidText.includes("hereby give notice that I/We (*) withdraw"),
    JSON.stringify(inbox(emailOf(userName), mark).map((x) => x.subject)));
  check("...after the order receipt (both sent once)", inbox(emailOf(userName), mark).filter((x) => x.subject.includes(paidOrder.orderNumber)).length === 2);

  // Withdrawal: the acknowledgement of receipt while the customer waits, a copy to the shop
  mark = smtp.messages.length;
  r = await withdraw({ orderNumber: mailOrder.orderNumber, name: "ZZ Tester", email: emailOf(userName), message: "zz mail withdrawal" });
  check("withdrawal with emails on: the answer says the receipt went out (emailed: true)", r.status === 201 && r.data.emailed === true, JSON.stringify(r.data));
  const receiptMail = inbox(emailOf(userName), mark).find((x) => x.subject.includes(`Eingangsbestätigung Ihrer Widerrufserklärung (${mailOrder.orderNumber})`));
  const berlin = new Intl.DateTimeFormat("de-DE", { dateStyle: "long", timeZone: "Europe/Berlin" }).format(new Date(r.data.requestedAt || Date.now()));
  check("...in the customer's inbox already, with the order number and the date it was received", Boolean(receiptMail) && receiptMail.text.includes(mailOrder.orderNumber) && receiptMail.text.includes(berlin),
    receiptMail ? flat(receiptMail.text).slice(0, 400) : JSON.stringify(inbox(emailOf(userName), mark).map((x) => x.subject)));
  const shopWithdrawal = await mailTo(shopCopies, mailOrder.orderNumber, mark);
  check("the shop gets a copy of the withdrawal, with the customer's message", Boolean(shopWithdrawal) && shopWithdrawal.text.includes("zz mail withdrawal"), shopWithdrawal && flat(shopWithdrawal.text).slice(0, 300));
  r = await withdraw({ orderNumber: mailOrder.orderNumber, name: "ZZ Tester", email: emailOf(userName) });
  await new Promise((resolve) => setTimeout(resolve, 500));
  check("sent twice: no second email", r.status === 201 && inbox(emailOf(userName), mark).length === 1);

  // The mail server is down: the order goes through; the receipt can be sent on a later event
  await Setting.collection.updateOne({ key: "site" }, { $set: { "mail.smtpPort": await freePort() } });
  r = await placeOrder(userToken, "cash", { lang: "de" });
  const downOrder = r.data;
  check("mail server down: the order still goes through (201)", r.status === 201, JSON.stringify(r.data).slice(0, 200));
  const logged = await waitFor(() => serverLog.some((line) => line.includes(`Email not sent (order received ${downOrder?.orderNumber})`)));
  // (the mark is taken back right after the log line)
  o = downOrder?._id ? await waitFor(async () => { const d = await dbOrder(downOrder); return d && !d.emails?.received ? d : null; }, 2000) : null;
  check("...the failure is logged (without addresses) and the order isn't marked as emailed", Boolean(logged) && o && !o.emails?.received && !serverLog.some((line) => line.includes(emailOf(userName))),
    JSON.stringify(o?.emails));
  await Setting.collection.updateOne({ key: "site" }, { $set: { "mail.smtpPort": smtp.port } });
  mark = smtp.messages.length;
  r = await req("PATCH", `/api/orders/${downOrder._id}/status`, { token: adminToken, body: { status: "confirmed" } });
  check("server back, order confirmed: the contract confirmation goes out", Boolean(await mailTo(emailOf(userName), `Vertragsbestätigung zu Ihrer Bestellung ${downOrder.orderNumber}`, mark)));

  // Turned off again: nothing is sent, the withdrawal page says so
  r = await saveMail({ ...mailSettings, smtpPass: MASK, provider: "off" });
  check("emails turned off (200)", r.status === 200, JSON.stringify(r.data).slice(0, 200));
  mark = smtp.messages.length;
  r = await withdraw({ orderNumber: downOrder.orderNumber, name: "ZZ Tester", email: emailOf(userName) });
  await new Promise((resolve) => setTimeout(resolve, 800));
  check("turned off: the withdrawal is recorded, no email (emailed: false)", r.status === 201 && r.data.emailed === false && smtp.messages.length === mark, JSON.stringify(r.data));

  // ------------------------------------------------------------------
  section("Meta (Facebook) data deletion callback");
  const fbOnly = await User.create({ username: `zz_pfb_${rand}`, email: emailOf(`zz_pfb_${rand}`), facebookId: `zz${rand}100` });
  created.users.push(fbOnly.username);
  r = await facebookDeletion({ algorithm: "HMAC-SHA256", issued_at: Math.floor(Date.now() / 1000), user_id: `zz${rand}100` });
  check("Meta's signed request accepted: status URL + confirmation code",
    r.status === 200 && r.data.url?.startsWith(`${STORE}/privacy?deletion=`) && r.data.url.endsWith("#data-deletion") && /^[0-9A-Z]+-[0-9A-F]{12}$/.test(r.data.confirmation_code || ""),
    JSON.stringify(r.data));
  const code = r.data.confirmation_code || "";
  check("a Facebook-only account without orders is deleted", !(await User.exists({ _id: fbOnly._id })));
  r = await req("GET", `/api/auth/facebook/data-deletion/${code}`);
  check("its status page: \"completed\"", r.status === 200 && r.data.status === "completed" && Boolean(r.data.requestedAt), JSON.stringify(r.data));
  r = await req("GET", `/api/auth/facebook/data-deletion/${code.slice(0, -1)}${code.endsWith("0") ? "1" : "0"}`);
  check("a made-up code is unknown (404)", r.status === 404);
  r = await facebookDeletion({ algorithm: "HMAC-SHA256", user_id: `zz${rand}100` }, hex(16));
  check("signed with another App Secret (400)", r.status === 400);
  r = await facebookDeletion({ algorithm: "none", user_id: `zz${rand}100` });
  check("another algorithm (400)", r.status === 400);
  await User.updateOne({ username: userName }, { $set: { facebookId: `zz${rand}200`, avatar: "https://platform-lookaside.fbsbx.com/platform/profilepic/?asid=1" } });
  r = await facebookDeletion({ algorithm: "HMAC-SHA256", user_id: `zz${rand}200` });
  const kept = await User.findOne({ username: userName }).lean();
  check("an account with a password and orders stays; its Facebook link and picture go", r.status === 200 && kept && !kept.facebookId && kept.avatar === "", JSON.stringify(kept && { fb: kept.facebookId, avatar: kept.avatar }));

  // ------------------------------------------------------------------
  section("Amounts, signatures and addresses");
  const stripe = require("../utils/payments/stripe");
  const paypal = require("../utils/payments/paypal");
  const { decimalString } = require("../utils/payments/common");
  const { isPublicUrl } = require("../utils/urls");
  const { parseSignedRequest } = require("../utils/facebookAuth");
  check("Stripe amounts: 12.50 EUR -> 1250, 1000 JPY -> 1000, 1.234 KWD -> 1230, 19.99 USD -> 1999",
    stripe.toMinor(12.5, "EUR") === 1250 && stripe.toMinor(1000, "JPY") === 1000 && stripe.toMinor(1.234, "KWD") === 1230 && stripe.toMinor(19.99, "usd") === 1999);
  check("...and back: 1250 eur -> 12.5, 5000 xof -> 5000, 1230 kwd -> 1.23",
    stripe.fromMinor(1250, "eur") === 12.5 && stripe.fromMinor(5000, "xof") === 5000 && stripe.fromMinor(1230, "kwd") === 1.23);
  check("PayPal and Mollie amounts: 12.3 EUR -> \"12.30\", 1500 JPY -> \"1500\"", decimalString(12.3, "EUR") === "12.30" && decimalString(1500, "JPY", 0) === "1500");
  check("country names for PayPal: Germany, Deutschland, Allemagne, ألمانيا -> DE; at -> AT; unknown -> none",
    ["Germany", "Deutschland", "Allemagne", "ألمانيا"].every((name) => paypal.countryCode(name) === "DE") && paypal.countryCode("at") === "AT" && paypal.countryCode("Atlantis") === null);
  const raw = Buffer.from('{"id":"evt_1"}');
  const t = Math.floor(Date.now() / 1000);
  const sign = (time, secret = "whsec_unit") => crypto.createHmac("sha256", secret).update(`${time}.`).update(raw).digest("hex");
  check("Stripe signatures: valid, one of several, wrong secret, too old",
    stripe.verifySignature(raw, `t=${t},v1=${sign(t)}`, "whsec_unit")
      && stripe.verifySignature(raw, `t=${t},v1=${"0".repeat(64)},v1=${sign(t)}`, "whsec_unit")
      && !stripe.verifySignature(raw, `t=${t},v1=${sign(t, "whsec_other")}`, "whsec_unit")
      && !stripe.verifySignature(raw, `t=${t - 600},v1=${sign(t - 600)}`, "whsec_unit"));
  check("public addresses (providers can't call localhost or a home network)",
    isPublicUrl("https://api.trend-gr.de") && !isPublicUrl("http://localhost:3000") && !isPublicUrl("http://127.0.0.1:3000") && !isPublicUrl("http://192.168.1.5")
      && !isPublicUrl("http://10.0.0.1") && !isPublicUrl("http://172.20.0.1") && !isPublicUrl("http://shop.local") && !isPublicUrl("ftp://example.com"));
  const status = (fn) => { try { fn(); return 0; } catch (err) { return err.status || -1; } };
  check("currencies: PayPal and Mollie refuse EGP; Stripe takes it; cash takes any",
    status(() => payments.assertCurrency("paypal", "EGP")) === 400 && status(() => payments.assertCurrency("mollie", "EGP")) === 400
      && status(() => payments.assertCurrency("stripe", "EGP")) === 0 && status(() => payments.assertCurrency("paypal", "EUR")) === 0 && status(() => payments.assertCurrency("cash", "EGP")) === 0);
  const fbSecret = hex(16);
  check("Meta signed requests: valid, wrong secret, not even a request",
    parseSignedRequest(signedRequest({ algorithm: "HMAC-SHA256", user_id: "1" }, fbSecret), fbSecret).user_id === "1"
      && status(() => parseSignedRequest(signedRequest({ algorithm: "HMAC-SHA256", user_id: "1" }, fbSecret), hex(16))) === 400
      && status(() => parseSignedRequest("garbage", fbSecret)) === 400);
}

async function cleanup() {
  section("Cleanup");
  try {
    if (original) await Setting.collection.replaceOne({ _id: original._id }, original);
    else await Setting.collection.deleteOne({ key: "site" });
    const restored = await Setting.collection.findOne({ key: "site" });
    const same = JSON.stringify(restored) === JSON.stringify(original);
    if (!same) failures.push("store settings put back exactly");
    const users = await User.find({ username: { $in: created.users } }).select("_id").lean();
    const orders = await Order.deleteMany({ user: { $in: users.map((u) => u._id) } });
    const products = await Product.deleteMany({ id: { $in: created.products } });
    const categories = await Category.deleteMany({ _id: { $in: created.categories } });
    const removedUsers = await User.deleteMany({ username: { $in: created.users } });
    console.log(`  store settings ${same ? "put back as they were" : "NOT the same as before"}; removed ${removedUsers.deletedCount} users, ${orders.deletedCount} orders, ${products.deletedCount} products, ${categories.deletedCount} categories`);
  } finally {
    if (server && server.exitCode === null) server.kill("SIGTERM");
    mockServer.close();
    await Promise.all(mailServers.map((m) => m.close())).catch(() => {});
    if (certDir) fs.rmSync(certDir, { recursive: true, force: true });
    await mongoose.disconnect();
  }
}

main()
  .catch((err) => {
    failures.push(`aborted: ${err.message}`);
    console.error(err);
  })
  .finally(async () => {
    await cleanup().catch((err) => {
      failures.push(`cleanup: ${err.message}`);
      console.error(err);
    });
    if (failures.length && serverLog.length) {
      console.log("\nServer output (last lines):");
      console.log(serverLog.slice(-40).map((line) => `  | ${line}`).join("\n"));
    }
    console.log(`\n${passed} passed, ${failures.length} failed${skipped ? `, ${skipped} skipped` : ""}`);
    if (failures.length) console.log(`Failed: ${failures.join(" | ")}`);
    process.exit(failures.length ? 1 : 0);
  });
