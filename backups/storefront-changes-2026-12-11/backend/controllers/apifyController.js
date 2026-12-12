// Apify (utils/apify.js): the owner's Apify account, for pages this server can't read itself.
//   GET  /api/admin/apify/status -> { enabled, from }   from: "settings" | "env" | null
//   POST /api/admin/apify/test  { token? } -> { ok, username, plan, usage }
//        `token` (not saved yet) tests that token; without it (or masked) the token in use is
//        tested. A test reads the account and this month's usage: it costs no Apify credit.
// The token itself is saved with the other settings (PUT /api/admin/settings,
// integrations.apifyToken) and never sent back (masked as "••••••").
const baseHttpError = require("../utils/httpError");
const { apifyConfig, apifyAccount, TOKEN_PATTERN } = require("../utils/apify");

const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });

const MASKED = /^•+$/;

async function status(req, res) {
  const config = await apifyConfig();
  res.json({ enabled: Boolean(config), from: config?.from || null });
}

async function test(req, res) {
  const typed = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  let token;
  if (typed && !MASKED.test(typed)) {
    if (!TOKEN_PATTERN.test(typed)) throw httpError(400, "This doesn't look like an Apify API token");
    token = typed;
  } else {
    token = (await apifyConfig())?.token;
  }
  if (!token) throw httpError(400, "Enter your Apify API token first");
  res.json({ ok: true, ...(await apifyAccount(token)) });
}

module.exports = { status, test };
