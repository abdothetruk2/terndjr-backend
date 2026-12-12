// Offline tests for the Apify helper (utils/apify.js): the account check behind the dashboard's
// Test button, and how Apify's errors reach the admin. fetch is replaced: no network, no database.
//   npm run test:apify   (node --test scripts/apify-test.js)
const test = require("node:test");
const assert = require("node:assert/strict");
const { apifyRequest, apifyAccount, TOKEN_PATTERN } = require("../utils/apify");

const TOKEN = "apify_api_abcdefghijklmnopqrstuvwxyz0123456789";
const realFetch = global.fetch;

// Answers by path; records every call
function fakeApify(routes) {
  const calls = [];
  global.fetch = async (url, init) => {
    const path = new URL(url).pathname.replace(/^\/v2/, "");
    calls.push({ url, path, init });
    const route = routes[path];
    if (route instanceof Error) throw route;
    const { status = 200, body } = route || { status: 404, body: { error: { type: "record-not-found", message: "Not found" } } };
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return calls;
}
test.afterEach(() => { global.fetch = realFetch; });

const ME = {
  data: {
    id: "u1",
    username: "trendgr",
    email: "owner@example.com",
    proxy: { password: "secret-proxy-password", groups: [] },
    plan: { id: "FREE", monthlyUsageCreditsUsd: 5, maxMonthlyUsageUsd: 5 },
  },
};
const LIMITS = {
  data: {
    monthlyUsageCycle: { startAt: "2026-12-01T00:00:00.000Z", endAt: "2026-12-31T23:59:59.999Z" },
    limits: { maxMonthlyUsageUsd: 5 },
    current: { monthlyUsageUsd: 0.4234 },
  },
};

test("apifyAccount: name, plan and this month's usage, nothing else", async () => {
  const calls = fakeApify({ "/users/me": { body: ME }, "/users/me/limits": { body: LIMITS } });
  const account = await apifyAccount(TOKEN);
  assert.deepEqual(account, {
    username: "trendgr",
    plan: "FREE",
    usage: { usedUsd: 0.42, includedUsd: 5, limitUsd: 5, cycleEnd: "2026-12-31T23:59:59.999Z" },
  });
  // The email address and the proxy password never leave the server
  assert.ok(!JSON.stringify(account).includes("owner@example.com"));
  assert.ok(!JSON.stringify(account).includes("secret-proxy-password"));
  // The token goes in the Authorization header, never in the address
  for (const call of calls) {
    assert.equal(call.init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.ok(!call.url.includes(TOKEN));
    assert.ok(call.url.startsWith("https://api.apify.com/v2/"));
  }
});

test("apifyAccount: a token that may not read the usage still passes, without usage", async () => {
  fakeApify({
    "/users/me": { body: ME },
    "/users/me/limits": { status: 403, body: { error: { type: "insufficient-permissions", message: "No" } } },
  });
  const account = await apifyAccount(TOKEN);
  assert.equal(account.username, "trendgr");
  assert.equal(account.usage, null);
});

test("apifyAccount: odd values are dropped instead of shown", async () => {
  fakeApify({
    "/users/me": { body: { data: { username: "x".repeat(200), plan: null } } },
    "/users/me/limits": { body: { data: { current: { monthlyUsageUsd: "lots" }, monthlyUsageCycle: { endAt: "soon" } } } },
  });
  const account = await apifyAccount(TOKEN);
  assert.equal(account.username.length, 80);
  assert.equal(account.plan, null);
  assert.equal(account.usage, null); // no usable amount
});

test("apifyRequest: Apify's refusals become messages the admin can act on", async () => {
  const cases = [
    [401, { error: { type: "user-or-token-not-found", message: "User was not found or authentication token is not valid" } }, 400, "Apify did not accept this API token"],
    [403, { error: { type: "insufficient-permissions", message: "No" } }, 400, "This Apify token can't read the account. Use your personal API token."],
    [429, { error: { type: "rate-limit-exceeded", message: "Slow down" } }, 429, "Apify: too many requests. Please wait a minute."],
    [500, { error: { type: "internal-error", message: "Something broke" } }, 502, "Apify answered with error 500: Something broke"],
    [502, null, 502, "Apify answered with error 502"],
  ];
  for (const [status, body, expected, message] of cases) {
    fakeApify({ "/users/me": { status, body } });
    await assert.rejects(apifyRequest(TOKEN, "/users/me"), (err) => {
      assert.equal(err.status, expected);
      assert.equal(err.message, message);
      assert.equal(err.expose, true);
      assert.ok(!err.message.includes(TOKEN));
      return true;
    });
  }
});

test("apifyRequest: no answer, or no connection", async () => {
  fakeApify({ "/users/me": Object.assign(new Error("timed out"), { name: "TimeoutError" }) });
  await assert.rejects(apifyRequest(TOKEN, "/users/me"), { status: 504, message: "Apify did not answer in time. Please try again." });

  fakeApify({ "/users/me": Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }) });
  await assert.rejects(apifyRequest(TOKEN, "/users/me"), (err) => {
    assert.equal(err.status, 502);
    assert.equal(err.message, "Apify could not be reached");
    assert.equal(err.detail, "ENOTFOUND"); // for the server log only
    return true;
  });
});

test("apifyRequest: a body is sent as JSON", async () => {
  const calls = fakeApify({ "/acts/apify~x/runs": { status: 201, body: { data: { id: "run1" } } } });
  const run = await apifyRequest(TOKEN, "/acts/apify~x/runs", { method: "POST", body: { startUrls: [] } });
  assert.deepEqual(run, { id: "run1" });
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].init.body, JSON.stringify({ startUrls: [] }));
});

test("TOKEN_PATTERN: personal tokens and older tokens pass, junk doesn't", () => {
  assert.ok(TOKEN_PATTERN.test(TOKEN));
  assert.ok(TOKEN_PATTERN.test("AbCdEfGhIjKlMnOpQrStUvWx"));
  assert.ok(!TOKEN_PATTERN.test("short"));
  assert.ok(!TOKEN_PATTERN.test("apify_api_has spaces in it 1234567"));
  assert.ok(!TOKEN_PATTERN.test("••••••"));
});
