// "Sign in with Google": checks the ID token (a JWT) that Google Identity Services
// gives the browser. No extra dependency: Google's public signing certificates are
// fetched (and cached as long as Google allows), and the token is verified with
// jsonwebtoken (RS256 signature, issuer, audience = our client ID, expiry).
//
// The client ID is set in Admin > Appearance > Advanced > Sign-in (settings.auth),
// or with GOOGLE_CLIENT_ID in .env (the dashboard value wins).
const jwt = require("jsonwebtoken");
const httpError = require("./httpError");

const CERTS_URL = "https://www.googleapis.com/oauth2/v1/certs";
const ISSUERS = ["accounts.google.com", "https://accounts.google.com"];
const CLIENT_ID_PATTERN = /^[\w-]+\.apps\.googleusercontent\.com$/;

let certs = null; // { [kid]: PEM }
let certsExpireAt = 0;
let pending = null;

async function loadCerts(force = false) {
  if (!force && certs && Date.now() < certsExpireAt) return certs;
  if (pending) return pending;
  pending = (async () => {
    const res = await fetch(CERTS_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Google certificates: HTTP ${res.status}`);
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") || "")?.[1]) || 3600;
    certs = await res.json();
    certsExpireAt = Date.now() + maxAge * 1000;
    return certs;
  })().finally(() => { pending = null; });
  return pending;
}

// Returns the verified Google profile: { googleId, email, emailVerified, name, picture }
async function verifyGoogleIdToken(idToken, clientIds) {
  const audience = (Array.isArray(clientIds) ? clientIds : [clientIds]).filter(Boolean);
  if (!audience.length) throw httpError(503, "Google sign-in is not set up");
  if (typeof idToken !== "string" || idToken.length > 4096 || idToken.split(".").length !== 3) {
    throw httpError(400, "Invalid Google credential");
  }

  const decoded = jwt.decode(idToken, { complete: true });
  const kid = decoded?.header?.kid;
  if (!kid || decoded.header.alg !== "RS256") throw httpError(401, "Invalid Google credential");

  let keys;
  try {
    keys = await loadCerts();
    if (!keys[kid]) keys = await loadCerts(true); // Google rotated its keys
  } catch (err) {
    console.error("Google sign-in:", err.message);
    throw httpError(502, "Could not reach Google. Please try again.");
  }
  if (!keys[kid]) throw httpError(401, "Invalid Google credential");

  let payload;
  try {
    payload = jwt.verify(idToken, keys[kid], { algorithms: ["RS256"], audience, issuer: ISSUERS });
  } catch {
    throw httpError(401, "Invalid or expired Google credential");
  }
  if (!payload.sub || !payload.email) throw httpError(401, "Invalid Google credential");

  return {
    googleId: String(payload.sub),
    email: String(payload.email).toLowerCase(),
    emailVerified: payload.email_verified === true || payload.email_verified === "true",
    name: payload.name ? String(payload.name) : "",
    picture: payload.picture ? String(payload.picture) : "",
  };
}

module.exports = { verifyGoogleIdToken, CLIENT_ID_PATTERN };
