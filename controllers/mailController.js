// Admin > Sign-in & services > Email
//
// GET  /api/admin/mail        the email service in use: ready or what is missing, and which
//                             values come from .env
// POST /api/admin/mail/test   { mail?, to?, lang? }  sends a test email. mail: the Email
//                             fields as typed (not saved yet; "••••••" = the saved secret).
//                             to: "" = the signed-in admin's address.
const mail = require("../utils/mail");
const { EMAIL } = require("../utils/mail/config");
const { SmtpError } = require("../utils/mail/smtp");
const { draftSection } = require("./settingsController");
const httpError = require("../utils/httpError");

async function status(req, res) {
  res.json(await mail.mailStatus());
}

async function test(req, res) {
  const body = req.body || {};
  const draft = body.mail !== undefined && body.mail !== null ? await draftSection("mail", body.mail) : null;
  const to = String(body.to ?? "").trim() || req.user?.email || "";
  if (!EMAIL.test(to) || to.length > 200) throw httpError(400, "Enter the address the test email goes to");
  const lang = body.lang === "de" || (body.lang === undefined && req.lang === "de") ? "de" : "en";
  try {
    res.json({ ok: true, ...(await mail.sendTest(draft, to, lang)) });
  } catch (err) {
    // The admin sees the service's own words (e.g. "535 Authentication failed")
    if (err instanceof mail.MailError || err instanceof SmtpError) return res.json({ ok: false, error: err.message });
    throw err;
  }
}

module.exports = { status, test };
