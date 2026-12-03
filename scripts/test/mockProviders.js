// Test only (scripts/payments-test.js): sends this process's calls to the Stripe, PayPal
// and Mollie APIs, and to the email services (Brevo, Resend, Postmark, Mailgun, SendGrid),
// to a local fake of them instead.
//
//   MOCK_PROVIDERS_URL=http://127.0.0.1:<port> node --require ./scripts/test/mockProviders.js server.js
//
// Without MOCK_PROVIDERS_URL nothing changes. It only accepts a local address, so it can
// never send payment calls or emails anywhere else.
const target = String(process.env.MOCK_PROVIDERS_URL || "").replace(/\/+$/, "");

if (target) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(target)) {
    throw new Error(`MOCK_PROVIDERS_URL must be a local address (http://127.0.0.1:<port>), not ${target}`);
  }
  const HOSTS = {
    "api.stripe.com": "stripe",
    "api-m.sandbox.paypal.com": "paypal-sandbox",
    "api-m.paypal.com": "paypal-live",
    "api.mollie.com": "mollie",
    "api.brevo.com": "brevo",
    "api.resend.com": "resend",
    "api.postmarkapp.com": "postmark",
    "api.eu.mailgun.net": "mailgun-eu",
    "api.mailgun.net": "mailgun-us",
    "api.sendgrid.com": "sendgrid",
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = function mockedFetch(input, init) {
    const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
    const name = HOSTS[url.hostname];
    if (!name) return realFetch(input, init);
    return realFetch(`${target}/${name}${url.pathname}${url.search}`, init);
  };
}
