// The store's emails, in German or English (customers who shop in another language get
// English). Each email is a list of blocks drawn twice: as HTML and as plain text.
//
// The terms and the withdrawal policy come from config/legal/<de|en>.json: a copy of the
// storefront's src/legal files, so the email has the same text as the pages. Copy them again
// after changing the texts there.
const fs = require("fs");
const path = require("path");
const { BASE_CURRENCY, currencyDecimals } = require("../../config/currency");

const LEGAL_DATE = "2026-12-03"; // the date of the current legal texts (as in the storefront)
const TIME_ZONE = process.env.STORE_TIMEZONE || "Europe/Berlin";

const legalDocs = {};
function legalDoc(lang) {
  if (!legalDocs[lang]) legalDocs[lang] = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "config", "legal", `${lang}.json`), "utf8"));
  return legalDocs[lang];
}

const W = {
  de: {
    locale: "de-DE",
    hello: (name) => (name ? `Hallo ${name},` : "Hallo,"),
    receivedSubject: (n) => `Eingangsbestätigung Ihrer Bestellung ${n}`,
    receivedTitle: "Vielen Dank für Ihre Bestellung",
    receivedIntro: (n, date) => `wir haben Ihre Bestellung ${n} vom ${date} erhalten und bestätigen hiermit ihren Eingang. Diese Eingangsbestätigung ist noch keine Annahme Ihres Angebots.`,
    receivedOnline: "Der Vertrag kommt zustande, sobald Sie die Zahlung auf der Seite des Zahlungsdienstleisters abschließen. Falls Sie das noch nicht getan haben, können Sie über den Link unten bezahlen.",
    receivedOffline: "Der Vertrag kommt zustande, wenn wir Ihre Bestellung bestätigen oder die Ware versenden. Sie erhalten dann eine Vertragsbestätigung mit unseren AGB und der Widerrufsbelehrung.",
    confirmSubject: (n) => `Vertragsbestätigung zu Ihrer Bestellung ${n}`,
    confirmTitle: "Ihre Vertragsbestätigung",
    confirmIntro: (n, date) => `hiermit bestätigen wir den Vertrag über Ihre Bestellung ${n} vom ${date}. Unten finden Sie den Vertragsinhalt, unsere Allgemeinen Geschäftsbedingungen, die Widerrufsbelehrung und das Muster-Widerrufsformular. Bitte bewahren Sie diese E-Mail auf.`,
    order: "Bestellung", item: "Artikel", subtotal: "Zwischensumme", shipping: "Versand", free: "kostenlos", discount: "Rabatt", total: "Gesamtsumme",
    vatIncluded: "Alle Preise inkl. gesetzlicher MwSt.",
    vatSmallBusiness: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
    gift: "Geschenk", giftIncluded: "liegt dem Paket gratis bei",
    address: "Lieferadresse", payment: "Zahlungsart",
    methods: { cash: "Zahlung bei Lieferung", card: "Karte", bank_transfer: "Überweisung (Vorkasse)", stripe: "Online-Zahlung (Stripe)", paypal: "PayPal", mollie: "Online-Zahlung (Mollie)" },
    paid: "bezahlt",
    bankTitle: (days) => `Bitte überweisen Sie den Gesamtbetrag innerhalb von ${days} Tagen. Wir versenden die Ware nach Zahlungseingang.`,
    bankHolder: "Kontoinhaber", bankName: "Bank", amount: "Betrag", reference: "Verwendungszweck",
    payNow: "Jetzt bezahlen", viewOrder: "Bestellung ansehen",
    withdrawHint: "Widerrufsrecht: Als Verbraucher können Sie den Vertrag nach Maßgabe der Widerrufsbelehrung widerrufen, auch online:",
    withdrawLink: "Vertrag widerrufen",
    seller: "Ihr Vertragspartner", phone: "Telefon", email: "E-Mail", representedBy: "Vertreten durch", register: "Registereintrag", vatId: "USt-IdNr.",
    updated: "Stand",
    withdrawalSubject: (n) => `Eingangsbestätigung Ihrer Widerrufserklärung (${n})`,
    withdrawalTitle: "Eingangsbestätigung",
    withdrawalIntro: (date, time) => `Ihre Widerrufserklärung ist am ${date} um ${time} bei uns eingegangen. Sie hat folgenden Inhalt:`,
    wName: "Name", wOrder: "Bestellnummer", wItems: "Artikel", wWhole: "Die ganze Bestellung", wEmail: "E-Mail-Adresse", wReceived: "Eingegangen am",
    wKeep: "Bitte bewahren Sie diese E-Mail für Ihre Unterlagen auf.",
    ownerOrderSubject: (n, total) => `Neue Bestellung ${n} (${total})`,
    ownerOrderText: (n) => `Im Shop ist die Bestellung ${n} eingegangen.`,
    ownerWithdrawalSubject: (n) => `Widerruf zur Bestellung ${n}`,
    ownerWithdrawalText: (n, date, time) => `Zur Bestellung ${n} ist am ${date} um ${time} eine Widerrufserklärung eingegangen. Der Kunde hat eine Eingangsbestätigung erhalten.`,
    ownerWithdrawalNext: "Nächste Schritte: Rücksendung abstimmen und alle Zahlungen einschließlich der Standard-Lieferkosten binnen 14 Tagen ab Eingang des Widerrufs erstatten (Sie dürfen warten, bis die Ware zurück ist oder die Rücksendung nachgewiesen wurde).",
    customer: "Kunde", openDashboard: "Im Dashboard öffnen",
    testSubject: "Test-E-Mail aus Ihrem Shop",
    testText: "Diese Test-E-Mail zeigt, dass der E-Mail-Versand Ihres Shops funktioniert. Bestellbestätigungen und Eingangsbestätigungen für Widerrufe werden ab jetzt versendet.",
    automatic: "Diese E-Mail wurde automatisch erstellt.",
  },
  en: {
    locale: "en-GB",
    hello: (name) => (name ? `Hello ${name},` : "Hello,"),
    receivedSubject: (n) => `We have received your order ${n}`,
    receivedTitle: "Thank you for your order",
    receivedIntro: (n, date) => `we have received your order ${n} of ${date} and hereby confirm its receipt. This acknowledgement of receipt is not yet an acceptance of your offer.`,
    receivedOnline: "The contract is concluded as soon as you complete the payment on the payment provider's page. If you have not done so yet, you can pay with the link below.",
    receivedOffline: "The contract is concluded when we confirm your order or ship the goods. You will then receive a contract confirmation with our terms and conditions and the withdrawal policy.",
    confirmSubject: (n) => `Contract confirmation for your order ${n}`,
    confirmTitle: "Your contract confirmation",
    confirmIntro: (n, date) => `we hereby confirm the contract for your order ${n} of ${date}. Below you will find the content of the contract, our terms and conditions, the withdrawal policy and the model withdrawal form. Please keep this email.`,
    order: "Order", item: "Item", subtotal: "Subtotal", shipping: "Shipping", free: "free", discount: "Discount", total: "Total",
    vatIncluded: "All prices include statutory VAT.",
    vatSmallBusiness: "No VAT is charged (small business, § 19 UStG).",
    gift: "Gift", giftIncluded: "free, packed with your order",
    address: "Delivery address", payment: "Payment method",
    methods: { cash: "Cash on delivery", card: "Card", bank_transfer: "Bank transfer (prepayment)", stripe: "Online payment (Stripe)", paypal: "PayPal", mollie: "Online payment (Mollie)" },
    paid: "paid",
    bankTitle: (days) => `Please transfer the total within ${days} days. We ship the goods once the payment has arrived.`,
    bankHolder: "Account holder", bankName: "Bank", amount: "Amount", reference: "Payment reference",
    payNow: "Pay now", viewOrder: "View your order",
    withdrawHint: "Right of withdrawal: as a consumer you can withdraw from the contract as described in the withdrawal policy, also online:",
    withdrawLink: "Withdraw from contract",
    seller: "Your contract partner", phone: "Phone", email: "Email", representedBy: "Represented by", register: "Register entry", vatId: "VAT ID",
    updated: "Last updated",
    translationNotice: "This English version is a translation for your convenience. Only the German version is legally binding.",
    withdrawalSubject: (n) => `Acknowledgement of receipt of your withdrawal declaration (${n})`,
    withdrawalTitle: "Acknowledgement of receipt",
    withdrawalIntro: (date, time) => `Your withdrawal declaration was received by us on ${date} at ${time}. Its content:`,
    wName: "Name", wOrder: "Order number", wItems: "Items", wWhole: "The whole order", wEmail: "Email address", wReceived: "Received",
    wKeep: "Please keep this email for your records.",
    ownerOrderSubject: (n, total) => `New order ${n} (${total})`,
    ownerOrderText: (n) => `The order ${n} has been placed in the shop.`,
    ownerWithdrawalSubject: (n) => `Withdrawal for order ${n}`,
    ownerWithdrawalText: (n, date, time) => `A withdrawal declaration for order ${n} was received on ${date} at ${time}. The customer has received an acknowledgement of receipt.`,
    ownerWithdrawalNext: "Next: arrange the return and refund all payments, including standard delivery costs, within 14 days of receiving the withdrawal (you may wait until the goods are back or the customer has shown they were sent).",
    customer: "Customer", openDashboard: "Open in the dashboard",
    testSubject: "Test email from your shop",
    testText: "This test email shows that your shop can send emails. Order confirmations and acknowledgements of withdrawals are sent from now on.",
    automatic: "This email was created automatically.",
  },
};
const words = (lang) => W[lang === "de" ? "de" : "en"];
const docLang = (lang) => (lang === "de" ? "de" : "en");

// ----- formatting -----

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function dateTime(value, lang) {
  const at = new Date(value || Date.now());
  const { locale } = words(lang);
  return {
    date: new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: TIME_ZONE }).format(at),
    time: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: TIME_ZONE, timeZoneName: "short" }).format(at),
  };
}

// Amounts as the customer saw them (the order's display currency), else in the base currency
function moneyOf(order, lang) {
  const shown = order.currency?.code && order.currency.code !== BASE_CURRENCY && Number(order.currency.rate) > 0 ? order.currency : null;
  const code = shown ? shown.code : BASE_CURRENCY;
  const rate = shown ? Number(shown.rate) : 1;
  const factor = 10 ** currencyDecimals(code);
  const format = new Intl.NumberFormat(words(lang).locale, { style: "currency", currency: code });
  const convert = (base) => Math.round((Number(base) || 0) * rate * factor) / factor;
  return {
    base: (amount) => format.format(convert(amount)),
    // Totals the order stored in the display currency, when it has them
    total: (key, baseAmount) => format.format(shown && typeof shown[key] === "number" ? shown[key] : convert(baseAmount)),
  };
}

const nameOf = (value, lang) => (typeof value === "string" ? value : value?.[lang] || value?.en || value?.de || Object.values(value || {})[0] || "");

// ----- blocks -> HTML and text -----

const C = { text: "#1f2937", muted: "#6b7280", line: "#e5e7eb", brand: "#4e0d6c", soft: "#f8fafc" };

function render(blocks, { storeName, lang }) {
  const html = [];
  const text = [];
  for (const b of blocks) {
    if (!b) continue;
    switch (b.type) {
      case "title":
        html.push(`<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:${C.text}">${esc(b.text)}</h1>`);
        text.push(b.text.toUpperCase(), "");
        break;
      case "h":
        html.push(`<h2 style="margin:24px 0 8px;font-size:16px;color:${C.text}">${esc(b.text)}</h2>`);
        text.push("", b.text, "-".repeat(Math.min(60, b.text.length)));
        break;
      case "p":
        html.push(`<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:${b.muted ? C.muted : C.text}">${esc(b.text)}</p>`);
        text.push(b.text, "");
        break;
      case "rows": // [label, value] pairs
        html.push(`<table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 12px;font-size:14px">${b.rows.filter(Boolean).map(([k, v, strong]) => `<tr><td style="padding:4px 12px 4px 0;color:${C.muted};vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:4px 0;color:${C.text};${strong ? "font-weight:bold;" : ""}white-space:pre-line">${esc(v)}</td></tr>`).join("")}</table>`);
        for (const row of b.rows.filter(Boolean)) text.push(`${row[0]}: ${String(row[1]).replace(/\n/g, ", ")}`);
        text.push("");
        break;
      case "items":
        html.push(`<table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 8px;font-size:14px">${b.rows.map(([name, qty, amount]) => `<tr><td style="padding:8px 0;border-bottom:1px solid ${C.line};color:${C.text}">${esc(name)}</td><td style="padding:8px;border-bottom:1px solid ${C.line};color:${C.muted};white-space:nowrap">× ${esc(qty)}</td><td style="padding:8px 0;border-bottom:1px solid ${C.line};text-align:right;white-space:nowrap;color:${C.text}">${esc(amount)}</td></tr>`).join("")}</table>`);
        for (const [name, qty, amount] of b.rows) text.push(`${qty} × ${name}  ${amount}`);
        text.push("");
        break;
      case "button":
        html.push(`<p style="margin:16px 0"><a href="${esc(b.href)}" style="display:inline-block;background:${C.brand};color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:10px 18px;border-radius:8px">${esc(b.label)}</a></p>`);
        text.push(`${b.label}: ${b.href}`, "");
        break;
      case "link":
        html.push(`<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:${C.text}">${esc(b.before)} <a href="${esc(b.href)}" style="color:${C.brand};font-weight:bold">${esc(b.label)}</a></p>`);
        text.push(`${b.before} ${b.href}`, "");
        break;
      case "box":
        html.push(`<div style="margin:16px 0;padding:16px;background:${C.soft};border:1px solid ${C.line};border-radius:10px">${render(b.blocks, { storeName, lang, inner: true }).html}</div>`);
        text.push(render(b.blocks, { storeName, lang, inner: true }).text);
        break;
      case "raw":
        html.push(b.html);
        text.push(b.text);
        break;
      case "hr":
        html.push(`<hr style="border:none;border-top:1px solid ${C.line};margin:24px 0">`);
        text.push("", "------------------------------------------------------------", "");
        break;
      default:
        break;
    }
  }
  return { html: html.join("\n"), text: text.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

function page(blocks, ctx) {
  const body = render(blocks, ctx);
  const html = `<!DOCTYPE html><html lang="${docLang(ctx.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(ctx.storeName)}</title></head>`
    + `<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif">`
    + `<div style="max-width:640px;margin:0 auto;padding:24px 12px">`
    + `<div style="padding:0 4px 12px;font-size:18px;font-weight:bold;color:${C.brand}">${esc(ctx.storeName)}</div>`
    + `<div style="background:#ffffff;border-radius:12px;padding:24px">${body.html}</div>`
    + `<p style="padding:12px 4px;font-size:12px;color:${C.muted}">${esc(words(ctx.lang).automatic)}</p>`
    + `</div></body></html>`;
  return { html, text: `${body.text}\n\n--\n${ctx.storeName}\n${words(ctx.lang).automatic}` };
}

// ----- shared pieces -----

function sellerBlocks(ctx) {
  const w = words(ctx.lang);
  const s = ctx.seller;
  return [
    { type: "h", text: w.seller },
    {
      type: "rows",
      rows: [
        [w.seller, [s.company, s.address].filter(Boolean).join("\n")],
        s.representative && [w.representedBy, s.representative],
        s.phone && [w.phone, s.phone],
        s.email && [w.email, s.email],
        s.registerNumber && [w.register, [s.registerCourt, s.registerNumber].filter(Boolean).join(", ")],
        s.vatId && [w.vatId, s.vatId],
      ],
    },
  ];
}

function orderBlocks(order, ctx) {
  const w = words(ctx.lang);
  const money = moneyOf(order, ctx.lang);
  const a = order.shippingAddress || {};
  const method = w.methods[order.paymentMethod] || order.paymentMethod;
  return [
    { type: "h", text: `${w.order} ${order.orderNumber}` },
    {
      type: "items",
      rows: (order.items || []).map((item) => [
        nameOf(item.name, ctx.lang),
        item.quantity,
        money.base((Number(item.price) || 0) * (Number(item.quantity) || 0)),
      ]),
    },
    {
      type: "rows",
      rows: [
        [w.subtotal, money.total("subtotal", order.subtotal)],
        [w.shipping, Number(order.shippingFee) > 0 ? money.total("shippingFee", order.shippingFee) : w.free],
        Number(order.discount) > 0 && [w.discount, `− ${money.total("discount", order.discount)}`],
        // utils/gifts.js: the gift the customer chose, or one the packing team picks
        order.freeGift === true && [w.gift, order.gift?.name ? `${nameOf(order.gift.name, ctx.lang)} (${w.giftIncluded})` : w.giftIncluded],
        [w.total, money.total("total", order.totalPrice), true],
      ],
    },
    { type: "p", text: ctx.flags.smallBusiness ? w.vatSmallBusiness : w.vatIncluded, muted: true },
    { type: "rows", rows: [
      [w.address, [a.fullName, a.address, [a.postalCode, a.city].filter(Boolean).join(" "), a.country, a.phone].filter(Boolean).join("\n")],
      [w.payment, `${method}${order.paymentStatus === "paid" ? ` (${w.paid})` : ""}`],
    ] },
  ];
}

function bankBlocks(order, ctx) {
  const w = words(ctx.lang);
  const bank = ctx.bank;
  if (order.paymentMethod !== "bank_transfer" || order.paymentStatus === "paid" || !bank?.iban) return [];
  return [{
    type: "box",
    blocks: [
      { type: "p", text: w.bankTitle(bank.days || 7) },
      { type: "rows", rows: [
        [w.bankHolder, bank.holder],
        ["IBAN", bank.iban],
        bank.bic && ["BIC", bank.bic],
        bank.name && [w.bankName, bank.name],
        [w.amount, moneyOf(order, ctx.lang).total("total", order.totalPrice), true],
        [w.reference, order.orderNumber, true],
      ] },
    ],
  }];
}

const orderUrl = (order, ctx) => `${ctx.siteUrl}/orders/${order._id || order.id}`;
const withdrawalUrl = (order, ctx) => `${ctx.siteUrl}/withdrawal?order=${encodeURIComponent(order.orderNumber)}#withdraw`;

// ----- the legal texts (terms, withdrawal policy) -----

function legalBlocks(ctx) {
  const lang = docLang(ctx.lang);
  const w = words(lang);
  const s = ctx.seller;
  const siteUrl = ctx.siteUrl;
  const values = {
    email: { html: s.email ? `<a href="mailto:${esc(s.email)}" style="color:${C.brand}">${esc(s.email)}</a>` : "", text: s.email || "" },
    siteUrl: { html: `<a href="${esc(siteUrl)}" style="color:${C.brand}">${esc(siteUrl.replace(/^https?:\/\//, ""))}</a>`, text: siteUrl },
    withdrawalUrl: { html: `<a href="${esc(`${siteUrl}/withdrawal#withdraw`)}" style="color:${C.brand}">${esc(`${siteUrl}/withdrawal`)}</a>`, text: `${siteUrl}/withdrawal` },
    contactLine: [s.company, s.address, s.phone && `${w.phone} ${s.phone}`, s.email && `${w.email} ${s.email}`].filter(Boolean).join(", "),
    bankDays: String(ctx.bank?.days || 7),
    hostingProvider: ctx.legal.hostingProvider || "",
    contentResponsible: ctx.legal.contentResponsible || "",
    supervisoryAuthority: ctx.legal.supervisoryAuthority || "",
  };
  const value = (name, mode) => {
    const v = values[name];
    if (v && typeof v === "object") return v[mode];
    return mode === "html" ? esc(v ?? "") : String(v ?? "");
  };
  const fill = (piece, mode) => piece.split(/\{\{(\w+)\}\}/).map((part, i) => (i % 2 ? value(part, mode) : mode === "html" ? esc(part) : part)).join("");
  const absolute = (url) => (url.startsWith("/") ? `${siteUrl}${url}` : url);
  // [text](url) and **bold** first, then {{placeholders}} (their values are never parsed)
  const inline = (raw, mode) => {
    let out = "";
    let last = 0;
    const re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*/g;
    let m;
    while ((m = re.exec(raw))) {
      out += fill(raw.slice(last, m.index), mode);
      if (m[1]) {
        const href = absolute(m[2]);
        out += mode === "html" ? `<a href="${esc(href)}" style="color:${C.brand}">${fill(m[1], mode)}</a>` : `${fill(m[1], mode)} (${href})`;
      } else {
        out += mode === "html" ? `<strong>${fill(m[3], mode)}</strong>` : fill(m[3], mode);
      }
      last = re.lastIndex;
    }
    return out + fill(raw.slice(last), mode);
  };
  const shown = (when) => !when || (when.startsWith("!") ? !ctx.flags[when.slice(1)] : Boolean(ctx.flags[when]));
  const pStyle = `margin:0 0 10px;font-size:13px;line-height:1.6;color:${C.text}`;

  function blockOut(b, mode) {
    if (typeof b === "string") return mode === "html" ? `<p style="${pStyle}">${inline(b, mode)}</p>` : inline(b, mode);
    if (!shown(b.when)) return "";
    if (b.h) return mode === "html" ? `<h4 style="margin:14px 0 6px;font-size:13px;color:${C.text}">${inline(b.h, mode)}</h4>` : `\n${inline(b.h, mode)}`;
    if (b.list) {
      const items = b.list.filter((it) => typeof it === "string" || shown(it.when)).map((it) => inline(typeof it === "string" ? it : it.text, mode));
      return mode === "html"
        ? `<ul style="margin:0 0 10px;padding-left:20px;font-size:13px;line-height:1.6;color:${C.text}">${items.map((i) => `<li>${i}</li>`).join("")}</ul>`
        : items.map((i) => `- ${i}`).join("\n");
    }
    if (b.note) return mode === "html" ? `<p style="${pStyle};color:${C.muted}">${inline(b.note, mode)}</p>` : inline(b.note, mode);
    if (b.text) return mode === "html" ? `<p style="${pStyle}">${inline(b.text, mode)}</p>` : inline(b.text, mode);
    return ""; // components (the online form, cookie settings…) are page-only
  }

  const docs = legalDoc(lang);
  const updated = /^\d{4}-\d{2}-\d{2}$/.test(ctx.legal.updated || "") ? ctx.legal.updated : LEGAL_DATE;
  const stand = `${w.updated}: ${new Intl.DateTimeFormat(w.locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${updated}T12:00:00Z`))}`;
  const blocks = [];
  for (const [key, skip] of [["terms", []], ["withdrawal", ["withdraw"]]]) {
    const doc = docs[key];
    const html = [`<h2 style="margin:24px 0 4px;font-size:17px;color:${C.text}">${esc(doc.title)}</h2>`, `<p style="margin:0 0 12px;font-size:12px;color:${C.muted}">${esc(stand)}</p>`];
    const text = ["", doc.title.toUpperCase(), stand, ""];
    if (lang === "en") {
      html.push(`<p style="${pStyle};color:${C.muted}">${esc(w.translationNotice)}</p>`);
      text.push(w.translationNotice, "");
    }
    if (doc.intro) { html.push(`<p style="${pStyle}">${inline(doc.intro, "html")}</p>`); text.push(inline(doc.intro, "text"), ""); }
    for (const section of doc.sections) {
      if (skip.includes(section.id) || !shown(section.when)) continue;
      html.push(`<h3 style="margin:18px 0 6px;font-size:14px;color:${C.text}">${esc(section.title)}</h3>`);
      text.push("", section.title);
      for (const b of section.blocks) {
        const h = blockOut(b, "html");
        if (h) html.push(h);
        const t = blockOut(b, "text");
        if (t) text.push(t);
      }
    }
    blocks.push({ type: "hr" }, { type: "raw", html: html.join("\n"), text: text.join("\n") });
  }
  return blocks;
}

// ----- the emails -----

// "We have received your order" (§ 312i BGB), right after the order is placed
function orderReceived(order, ctx) {
  const w = words(ctx.lang);
  const when = dateTime(order.createdAt, ctx.lang);
  const online = ["stripe", "paypal", "mollie"].includes(order.paymentMethod);
  return {
    subject: w.receivedSubject(order.orderNumber),
    ...page([
      { type: "title", text: w.receivedTitle },
      { type: "p", text: w.hello(order.shippingAddress?.fullName) },
      { type: "p", text: w.receivedIntro(order.orderNumber, when.date) },
      { type: "p", text: online ? w.receivedOnline : w.receivedOffline },
      ...bankBlocks(order, ctx),
      ...orderBlocks(order, ctx),
      { type: "button", href: orderUrl(order, ctx), label: online && order.paymentStatus !== "paid" ? w.payNow : w.viewOrder },
      ...sellerBlocks(ctx),
    ], ctx),
  };
}

// The contract confirmation with the terms and the withdrawal policy (§ 312f BGB): when the
// contract exists (online payment made, or the order confirmed or shipped)
function contractConfirmation(order, ctx) {
  const w = words(ctx.lang);
  const when = dateTime(order.createdAt, ctx.lang);
  return {
    subject: w.confirmSubject(order.orderNumber),
    ...page([
      { type: "title", text: w.confirmTitle },
      { type: "p", text: w.hello(order.shippingAddress?.fullName) },
      { type: "p", text: w.confirmIntro(order.orderNumber, when.date) },
      ...orderBlocks(order, ctx),
      ...bankBlocks(order, ctx),
      { type: "button", href: orderUrl(order, ctx), label: w.viewOrder },
      { type: "link", before: w.withdrawHint, href: withdrawalUrl(order, ctx), label: w.withdrawLink },
      ...sellerBlocks(ctx),
      ...legalBlocks(ctx),
    ], ctx),
  };
}

// The acknowledgement of receipt of a withdrawal (§ 356a BGB): content, date and time. It
// confirms the receipt only, not that the withdrawal is valid.
function withdrawalReceipt(order, withdrawal, ctx) {
  const w = words(ctx.lang);
  const when = dateTime(withdrawal.requestedAt, ctx.lang);
  return {
    subject: w.withdrawalSubject(order.orderNumber),
    ...page([
      { type: "title", text: w.withdrawalTitle },
      { type: "p", text: w.hello(withdrawal.name) },
      { type: "p", text: w.withdrawalIntro(when.date, when.time) },
      { type: "rows", rows: [
        [w.wName, withdrawal.name],
        [w.wOrder, order.orderNumber],
        [w.wItems, withdrawal.message || w.wWhole],
        [w.wEmail, withdrawal.email],
        [w.wReceived, `${when.date}, ${when.time}`],
      ] },
      { type: "p", text: w.wKeep, muted: true },
      ...sellerBlocks(ctx),
    ], ctx),
  };
}

function ownerNewOrder(order, customerEmail, ctx) {
  const w = words(ctx.lang);
  const total = moneyOf(order, ctx.lang).total("total", order.totalPrice);
  return {
    subject: w.ownerOrderSubject(order.orderNumber, total),
    ...page([
      { type: "title", text: w.ownerOrderSubject(order.orderNumber, total) },
      { type: "p", text: w.ownerOrderText(order.orderNumber) },
      customerEmail && { type: "rows", rows: [[w.customer, customerEmail]] },
      ...orderBlocks(order, ctx),
      { type: "button", href: `${ctx.siteUrl}/admin/orders?search=${encodeURIComponent(order.orderNumber)}`, label: w.openDashboard },
    ], ctx),
  };
}

function ownerWithdrawal(order, withdrawal, ctx) {
  const w = words(ctx.lang);
  const when = dateTime(withdrawal.requestedAt, ctx.lang);
  return {
    subject: w.ownerWithdrawalSubject(order.orderNumber),
    ...page([
      { type: "title", text: w.ownerWithdrawalSubject(order.orderNumber) },
      { type: "p", text: w.ownerWithdrawalText(order.orderNumber, when.date, when.time) },
      { type: "rows", rows: [
        [w.wName, withdrawal.name],
        [w.wEmail, withdrawal.email],
        [w.wItems, withdrawal.message || w.wWhole],
      ] },
      { type: "p", text: w.ownerWithdrawalNext },
      { type: "button", href: `${ctx.siteUrl}/admin/orders?search=${encodeURIComponent(order.orderNumber)}`, label: w.openDashboard },
    ], ctx),
  };
}

function testEmail(ctx) {
  const w = words(ctx.lang);
  return { subject: w.testSubject, ...page([{ type: "title", text: w.testSubject }, { type: "p", text: w.testText }], ctx) };
}

module.exports = { orderReceived, contractConfirmation, withdrawalReceipt, ownerNewOrder, ownerWithdrawal, testEmail, dateTime };
