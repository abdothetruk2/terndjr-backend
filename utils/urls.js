// Public addresses of the storefront and of this API.
//
//   CORS_ORIGIN    storefront origins allowed to call the API (comma-separated)
//   STORE_URL      the storefront's address, e.g. https://trend-gr.de (when the request
//                  doesn't say which one: webhooks, Facebook's data deletion callback);
//                  SITE_URL (the sitemap's) when it is not set
//   PUBLIC_API_URL this API's public address, e.g. https://api.trend-gr.de (webhook URLs).
//                  Without it, the address of the request is used (needs "trust proxy"
//                  behind a proxy, see server.js).
const trimSlash = (url) => String(url || "").trim().replace(/\/+$/, "");

const CORS_ORIGINS = (process.env.CORS_ORIGIN || "https://trend-gr.de,https://www.trend-gr.de")
  .split(",")
  .map(trimSlash)
  .filter(Boolean);

// The storefront that sent this request (only an allowed origin), else STORE_URL
function storeUrl(req) {
  const origin = trimSlash(req?.get?.("origin"));
  if (origin && CORS_ORIGINS.includes(origin)) return origin;
  return trimSlash(process.env.STORE_URL) || trimSlash(process.env.SITE_URL) || CORS_ORIGINS[0] || "";
}

function apiUrl(req) {
  const configured = trimSlash(process.env.PUBLIC_API_URL);
  if (configured) return configured;
  return req ? `${req.protocol}://${req.get("host")}` : "";
}

// Reachable from the internet (payment providers refuse to call localhost)
function isPublicUrl(url) {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== "https:" && protocol !== "http:") return false;
    return !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\]|::1)/.test(hostname)
      && !hostname.endsWith(".local") && !hostname.endsWith(".localhost");
  } catch {
    return false;
  }
}

module.exports = { CORS_ORIGINS, storeUrl, apiUrl, isPublicUrl, trimSlash };
