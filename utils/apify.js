// Apify (apify.com): ready-made web scrapers ("Actors") that run in the store owner's own Apify
// account, for pages this server can't read itself (planned first: supplier Facebook posts,
// docs/superpowers/specs/2026-12-11-facebook-posts-import-design.md in the frontend folder).
//
// Token: Admin > Sign-in & services (settings.integrations.apifyToken), else .env APIFY_TOKEN.
// It stays on this server: it is sent only to api.apify.com (Authorization header), and it is
// never logged or returned. Anyone holding it can spend the owner's Apify credit.
const Setting = require("../modules/setting");
const baseHttpError = require("./httpError");

// These messages are meant for the admin, so they are sent even for 5xx statuses
const httpError = (status, message) => Object.assign(baseHttpError(status, message), { expose: true });

const API = "https://api.apify.com/v2";
const ENV_KEY = "APIFY_TOKEN";
// Personal tokens look like apify_api_ + 36 letters and digits; older ones have no prefix
const TOKEN_PATTERN = /^[\w-]{20,120}$/;
const TIMEOUT_MS = 20000;

const clip = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const usd = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
};

// The token in use: { token, from: "settings" | "env" }, or null without one
async function apifyConfig() {
  const doc = await Setting.findOne({ key: "site" }, { integrations: 1 }).lean();
  const saved = doc?.integrations?.apifyToken;
  if (typeof saved === "string" && saved) return { token: saved, from: "settings" };
  const env = String(process.env[ENV_KEY] || "").trim();
  return env ? { token: env, from: "env" } : null;
}

// One Apify API call -> the answer's `data`, or an error the admin can act on
async function apifyRequest(token, path, { method = "GET", body, timeoutMs = TIMEOUT_MS } = {}) {
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") throw httpError(504, "Apify did not answer in time. Please try again.");
    // err.detail: for the server log only (server.js)
    throw Object.assign(httpError(502, "Apify could not be reached"), { detail: err?.cause?.code || "network error" });
  }
  const json = await res.json().catch(() => null);
  if (res.ok && json && typeof json === "object" && "data" in json) return json.data;
  const said = clip(json?.error?.message, 200);
  if (res.status === 401) throw httpError(400, "Apify did not accept this API token");
  if (res.status === 403) throw httpError(400, "This Apify token can't read the account. Use your personal API token.");
  if (res.status === 429) throw httpError(429, "Apify: too many requests. Please wait a minute.");
  throw httpError(502, `Apify answered with error ${res.status}${said ? `: ${said}` : ""}`);
}

// The account behind a token, for the dashboard's Test button. Only these fields leave the
// server (Apify's answer also holds the account's email address and proxy password):
//   { username, plan, usage: { usedUsd, includedUsd, limitUsd, cycleEnd } | null }
// usage is null when the token may read the account but not its usage.
async function apifyAccount(token) {
  const me = await apifyRequest(token, "/users/me");
  let limits = null;
  try {
    limits = await apifyRequest(token, "/users/me/limits");
  } catch (err) {
    if (err.status !== 400) throw err; // 400 = refused (401/403): the account itself was readable
  }
  const usage = limits && {
    usedUsd: usd(limits.current?.monthlyUsageUsd),
    includedUsd: usd(me?.plan?.monthlyUsageCreditsUsd),
    limitUsd: usd(limits.limits?.maxMonthlyUsageUsd),
    cycleEnd: /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(limits.monthlyUsageCycle?.endAt || "") ? limits.monthlyUsageCycle.endAt : null,
  };
  return {
    username: clip(me?.username, 80) || null,
    plan: clip(me?.plan?.id, 40) || null,
    usage: usage && usage.usedUsd !== null ? usage : null,
  };
}

module.exports = { apifyConfig, apifyRequest, apifyAccount, TOKEN_PATTERN, ENV_KEY };
