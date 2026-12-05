// Which email service and settings are in use: the dashboard's (settings.mail), with empty
// fields taken from .env. No database access here, so settingsController can check a save
// with the same rules (utils/mail/index.js reads the saved settings).
const { DEFAULTS } = require("../../config/settingsSchema");

const PROVIDERS = ["smtp", "brevo", "resend", "postmark", "mailgun", "sendgrid"];
const EMAIL = /^\S+@\S+\.\S+$/;

const env = (name) => String(process.env[name] || "").trim();
const filled = (value) => Boolean(String(value ?? "").trim());

// mail: settings.mail as saved (or as typed in the dashboard, for the test email).
// site: { branding, store } of the saved settings, for the sender name and the store email.
function resolveMail(mail, site = {}) {
  const saved = { ...DEFAULTS.mail, ...(mail || {}) };
  const pick = (value, name) => (filled(value) ? String(value).trim() : env(name));
  const envProvider = PROVIDERS.includes(env("MAIL_PROVIDER")) ? env("MAIL_PROVIDER") : "";
  // "off" chosen in the dashboard wins; "" = not chosen there: MAIL_PROVIDER from .env
  const provider = saved.provider === "off" ? "off" : PROVIDERS.includes(saved.provider) ? saved.provider : envProvider || "off";
  const storeName = site.branding?.siteName?.trim() || env("STORE_NAME") || "trend gr";
  const storeEmail = site.store?.email?.trim() || "";
  return {
    provider,
    envProvider,
    from: pick(saved.from, "MAIL_FROM"),
    fromName: pick(saved.fromName, "MAIL_FROM_NAME") || storeName,
    replyTo: pick(saved.replyTo, "MAIL_REPLY_TO") || storeEmail,
    notify: pick(saved.notify, "MAIL_NOTIFY") || storeEmail,
    smtpHost: pick(saved.smtpHost, "SMTP_HOST"),
    // The port belongs to the server: the dashboard's with its server, else SMTP_PORT
    smtpPort: Number(filled(saved.smtpHost) ? saved.smtpPort : env("SMTP_PORT") || saved.smtpPort) || 465,
    smtpUser: pick(saved.smtpUser, "SMTP_USER"),
    smtpPass: pick(saved.smtpPass, "SMTP_PASS"),
    apiKey: pick(saved.apiKey, "MAIL_API_KEY"),
    mailgunDomain: pick(saved.mailgunDomain, "MAILGUN_DOMAIN"),
    mailgunRegion: (filled(saved.mailgunDomain) ? saved.mailgunRegion : env("MAILGUN_REGION") || saved.mailgunRegion) === "us" ? "us" : "eu",
    storeName,
  };
}

// What is missing (null = ready to send)
function mailProblem(s) {
  if (!PROVIDERS.includes(s.provider)) return "Email sending is turned off";
  if (!EMAIL.test(s.from)) return "Enter the sender address to send emails";
  if (s.provider === "smtp") return !s.smtpHost || (s.smtpUser && !s.smtpPass) ? "Enter the SMTP server, user name and password" : null;
  if (!s.apiKey) return "Enter the API key of the email service";
  if (s.provider === "mailgun" && !s.mailgunDomain) return "Enter the Mailgun sending domain";
  return null;
}

const mailReady = (s) => mailProblem(s) === null;

// Where each value comes from, for the dashboard: "settings", "env" or null (not set)
function mailSources(mail) {
  const saved = mail || {};
  const from = (key, name) => (filled(saved[key]) ? "settings" : env(name) ? "env" : null);
  const envProvider = PROVIDERS.includes(env("MAIL_PROVIDER"));
  return {
    provider: PROVIDERS.includes(saved.provider) ? "settings" : saved.provider !== "off" && envProvider ? "env" : null,
    from: from("from", "MAIL_FROM"),
    smtpHost: from("smtpHost", "SMTP_HOST"),
    smtpUser: from("smtpUser", "SMTP_USER"),
    smtpPass: from("smtpPass", "SMTP_PASS"),
    apiKey: from("apiKey", "MAIL_API_KEY"),
    mailgunDomain: from("mailgunDomain", "MAILGUN_DOMAIN"),
  };
}

module.exports = { PROVIDERS, EMAIL, resolveMail, mailProblem, mailReady, mailSources };
