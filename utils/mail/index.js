// Outgoing email. German law wants these on a "durable medium", which in a shop means email:
//   - "we have received your order", right away (§ 312i BGB),
//   - the contract confirmation with the terms, the withdrawal policy and the model
//     withdrawal form once the contract exists, at the latest on delivery (§ 312f BGB),
//   - the acknowledgement of receipt of a withdrawal, right away (§ 356a BGB).
// The shop gets a copy of new orders and withdrawals (Email > "Copies to").
//
// Settings: Admin > Sign-in & services > Email (settings.mail, server only). Empty fields
// fall back to .env: MAIL_PROVIDER, MAIL_FROM, MAIL_FROM_NAME, MAIL_REPLY_TO, MAIL_NOTIFY,
// SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_API_KEY, MAILGUN_DOMAIN, MAILGUN_REGION.
//
// Services: smtp (any mailbox: Hostinger, IONOS, Strato, Google Workspace…), brevo, resend,
// postmark, mailgun (EU or US region) and sendgrid. The web APIs are called with fetch, SMTP
// with ./smtp.js. A failed email never fails the order or the withdrawal: it is logged.
const Setting = require("../../modules/setting");
const Order = require("../../modules/order");
const User = require("../../modules/user");
const events = require("../events");
const { storeUrl } = require("../urls");
const payments = require("../payments");
const { sendSmtp, buildMime } = require("./smtp");
const templates = require("./templates");
const { PROVIDERS, resolveMail, mailProblem, mailReady, mailSources } = require("./config");

const ONLINE = ["stripe", "paypal", "mollie"];

class MailError extends Error {
  constructor(message) {
    super(message);
    this.name = "MailError";
  }
}

// The settings in use: saved ones (or `draft`, typed in the dashboard and not saved yet, for
// the test email), empty fields from .env; plus the store details the emails show
async function mailSettings(draft = null) {
  const doc = await Setting.findOne({ key: "site" }, { mail: 1, branding: 1, store: 1, legal: 1, localization: 1 }).lean();
  return {
    ...resolveMail(draft || doc?.mail, doc || {}),
    store: doc?.store || {},
    legal: doc?.legal || {},
    shopLang: doc?.localization?.defaultLanguage === "de" ? "de" : "en",
  };
}

// ----- delivery -----

async function callApi(service, url, { headers, json, form }) {
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { Accept: "application/json", ...(json ? { "Content-Type": "application/json" } : {}), ...headers },
      body: json ? JSON.stringify(json) : form,
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new MailError(`Could not reach ${service} (${err.cause?.code || err.message})`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 200);
    try {
      const data = JSON.parse(text);
      detail = data.message || data.Message || data.error?.message || data.errors?.[0]?.message || data.name || detail;
    } catch { /* not JSON */ }
    throw new MailError(`${service} did not accept the email (${res.status}): ${detail}`);
  }
  return true;
}

const quoted = (name, email) => (name ? `"${String(name).replace(/["\\\r\n]/g, "")}" <${email}>` : email);

async function deliver(s, { to, subject, html, text, replyTo }) {
  const list = [].concat(to).map((x) => String(x || "").trim()).filter(Boolean);
  if (!list.length) throw new MailError("No recipient");
  const reply = replyTo || s.replyTo || "";
  const from = quoted(s.fromName, s.from);
  switch (s.provider) {
    case "smtp":
      return sendSmtp({
        host: s.smtpHost,
        port: s.smtpPort,
        user: s.smtpUser,
        pass: s.smtpPass,
        envelopeFrom: s.from,
        recipients: list,
        clientName: (s.from.split("@")[1] || "localhost").replace(/[^\w.-]/g, ""),
        message: buildMime({ from: s.from, fromName: s.fromName, to: list, replyTo: reply, subject, text, html }),
      });
    case "brevo":
      return callApi("Brevo", "https://api.brevo.com/v3/smtp/email", {
        headers: { "api-key": s.apiKey },
        json: { sender: { email: s.from, name: s.fromName }, to: list.map((email) => ({ email })), ...(reply ? { replyTo: { email: reply } } : {}), subject, htmlContent: html, textContent: text },
      });
    case "resend":
      return callApi("Resend", "https://api.resend.com/emails", {
        headers: { Authorization: `Bearer ${s.apiKey}` },
        json: { from, to: list, ...(reply ? { reply_to: reply } : {}), subject, html, text },
      });
    case "postmark":
      return callApi("Postmark", "https://api.postmarkapp.com/email", {
        headers: { "X-Postmark-Server-Token": s.apiKey },
        json: { From: from, To: list.join(", "), ...(reply ? { ReplyTo: reply } : {}), Subject: subject, HtmlBody: html, TextBody: text, MessageStream: "outbound" },
      });
    case "sendgrid":
      return callApi("SendGrid", "https://api.sendgrid.com/v3/mail/send", {
        headers: { Authorization: `Bearer ${s.apiKey}` },
        json: {
          personalizations: [{ to: list.map((email) => ({ email })) }],
          from: { email: s.from, name: s.fromName },
          ...(reply ? { reply_to: { email: reply } } : {}),
          subject,
          content: [{ type: "text/plain", value: text }, { type: "text/html", value: html }],
        },
      });
    case "mailgun": {
      const form = new URLSearchParams();
      form.set("from", from);
      for (const address of list) form.append("to", address);
      form.set("subject", subject);
      form.set("text", text);
      form.set("html", html);
      if (reply) form.set("h:Reply-To", reply);
      const host = s.mailgunRegion === "us" ? "api.mailgun.net" : "api.eu.mailgun.net";
      return callApi("Mailgun", `https://${host}/v3/${encodeURIComponent(s.mailgunDomain)}/messages`, {
        headers: { Authorization: `Basic ${Buffer.from(`api:${s.apiKey}`).toString("base64")}` },
        form,
      });
    }
    default:
      throw new MailError("Email sending is turned off");
  }
}

// Sends one email. Never throws: false when it was not sent (logged without addresses).
async function send(s, message, what) {
  if (!mailReady(s)) return false;
  try {
    await deliver(s, message);
    return true;
  } catch (err) {
    console.warn(`Email not sent (${what}):`, err.message);
    return false;
  }
}

// ----- what the templates need -----

async function context(s, lang) {
  const pay = await payments.paymentSettings();
  const ready = payments.readyMethods(pay);
  const store = s.store || {};
  const legal = s.legal || {};
  return {
    lang,
    storeName: s.storeName,
    siteUrl: storeUrl().replace(/\/+$/, ""),
    seller: {
      company: legal.companyName?.trim() || s.storeName,
      representative: legal.representative?.trim() || "",
      address: store.address || "",
      phone: store.phone || "",
      email: store.email || s.replyTo || s.from,
      registerCourt: legal.registerCourt?.trim() || "",
      registerNumber: legal.registerNumber?.trim() || "",
      vatId: legal.vatId?.trim() || "",
    },
    legal,
    bank: ready.includes("bank_transfer") || pay.bankIban
      ? { holder: pay.bankHolder, iban: pay.bankIban, bic: pay.bankBic, name: pay.bankName, days: pay.bankDays }
      : null,
    // Which parts of the terms apply (the same switches as the storefront's legal pages)
    flags: {
      cod: ready.includes("cash"),
      bank: ready.includes("bank_transfer"),
      stripe: ready.includes("stripe"),
      paypal: ready.includes("paypal"),
      mollie: ready.includes("mollie"),
      online: ONLINE.some((id) => ready.includes(id)),
      offline: ready.includes("cash") || ready.includes("bank_transfer"),
      smallBusiness: Boolean(legal.smallBusiness),
      hostingProvider: Boolean(legal.hostingProvider?.trim()),
      contentResponsible: Boolean(legal.contentResponsible?.trim()),
      supervisoryAuthority: Boolean(legal.supervisoryAuthority?.trim()),
    },
  };
}

const plain = (order) => (order && typeof order.toJSON === "function" ? order.toJSON() : order);

async function customerEmail(order) {
  const user = order.user && typeof order.user === "object" && order.user.email ? order.user : await User.findById(order.user, { email: 1 }).lean();
  return user?.email || "";
}

// Marks an email as sent before sending, so it goes out once even when two events race;
// a failure takes the mark back so a later event can try again
async function once(orderId, kind, work) {
  const field = `emails.${kind}`;
  const claimed = await Order.findOneAndUpdate({ _id: orderId, [field]: null }, { $set: { [field]: new Date() } }, { returnDocument: "after" });
  if (!claimed) return false;
  const ok = await work(claimed.toJSON());
  if (!ok) await Order.updateOne({ _id: orderId }, { $unset: { [field]: 1 } }).catch(() => {});
  return ok;
}

async function sendOrderReceived(order) {
  const s = await mailSettings();
  if (!mailReady(s)) return false;
  return once(order._id || order.id, "received", async (o) => {
    const to = await customerEmail(o);
    if (!to) return true; // no address (e.g. a Facebook account without email): nothing to send
    const ctx = await context(s, o.lang === "de" ? "de" : "en");
    return send(s, { to, ...templates.orderReceived(o, ctx) }, `order received ${o.orderNumber}`);
  });
}

async function sendContractConfirmation(order) {
  const s = await mailSettings();
  if (!mailReady(s)) return false;
  return once(order._id || order.id, "confirmation", async (o) => {
    const to = await customerEmail(o);
    if (!to) return true;
    const ctx = await context(s, o.lang === "de" ? "de" : "en");
    return send(s, { to, ...templates.contractConfirmation(o, ctx) }, `contract confirmation ${o.orderNumber}`);
  });
}

// Sent while the customer waits (the withdrawal page says whether it went out)
async function sendWithdrawalReceipt(order, withdrawal) {
  const s = await mailSettings();
  if (!mailReady(s) || !withdrawal?.email) return false;
  const o = plain(order);
  const ctx = await context(s, o.lang === "de" ? "de" : "en");
  return send(s, { to: withdrawal.email, ...templates.withdrawalReceipt(o, withdrawal, ctx) }, `withdrawal receipt ${o.orderNumber}`);
}

async function notifyShop(kind, order, extra) {
  const s = await mailSettings();
  if (!mailReady(s) || !s.notify) return false;
  const o = plain(order);
  const ctx = await context(s, s.shopLang);
  const message = kind === "order"
    ? templates.ownerNewOrder(o, await customerEmail(o), ctx)
    : templates.ownerWithdrawal(o, extra, ctx);
  return send(s, { to: s.notify, ...message }, `shop copy ${kind} ${o.orderNumber}`);
}

// Dashboard "Send a test email": the typed (unsaved) settings over the saved ones
async function sendTest(draft, to, lang) {
  const s = await mailSettings(draft);
  const problem = mailProblem(s);
  if (problem) throw new MailError(problem);
  const ctx = await context(s, lang === "de" ? "de" : "en");
  await deliver(s, { to, ...templates.testEmail(ctx) });
  return { provider: s.provider, from: s.from, to };
}

// Status for the dashboard: ready or what is missing, and which fields come from .env
async function mailStatus() {
  const s = await mailSettings();
  const doc = await Setting.findOne({ key: "site" }, { mail: 1 }).lean();
  return {
    provider: s.provider,
    envProvider: s.envProvider || null,
    ready: mailReady(s),
    problem: mailProblem(s),
    from: s.from,
    fromName: s.fromName,
    replyTo: s.replyTo,
    notify: s.notify,
    sources: mailSources(doc?.mail),
  };
}

const CONTRACT_STATUSES = ["confirmed", "processing", "shipped", "delivered"];

function init() {
  const quiet = (promise) => promise.catch((err) => console.warn("Email:", err.message));
  events.on("order:created", ({ order }) => {
    quiet(sendOrderReceived(order));
    quiet(notifyShop("order", order));
  });
  // The contract exists: online payment made, or the order confirmed or sent (AGB § 3)
  events.on("order:paymentChanged", ({ order, to }) => {
    if (to === "paid" && ONLINE.includes(order.paymentMethod)) quiet(sendContractConfirmation(order));
  });
  events.on("order:statusChanged", ({ order, to }) => {
    if (CONTRACT_STATUSES.includes(to)) quiet(sendContractConfirmation(order));
  });
  events.on("order:withdrawn", ({ order, withdrawal }) => quiet(notifyShop("withdrawal", order, withdrawal)));
}

module.exports = {
  PROVIDERS,
  MailError,
  mailSettings,
  mailReady,
  mailProblem,
  mailStatus,
  deliver,
  sendOrderReceived,
  sendContractConfirmation,
  sendWithdrawalReceipt,
  sendTest,
  init,
};
