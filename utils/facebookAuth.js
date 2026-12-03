// "Continue with Facebook": checks the user access token that the Facebook JS SDK gives
// the browser. Two Graph API calls, no extra dependency:
//   1. debug_token (with the app token "APP_ID|APP_SECRET"): the token is valid, was made
//      for OUR app (a token from another app is refused) and is not expired;
//   2. /me (with appsecret_proof): the profile (id, name, email, picture).
// App ID and App Secret: Admin > Appearance > Advanced > Sign-in (settings.auth), or
// FACEBOOK_APP_ID / FACEBOOK_APP_SECRET in .env.
const crypto = require("crypto");
const httpError = require("./httpError");

const GRAPH = "https://graph.facebook.com/v23.0";
const APP_ID_PATTERN = /^\d{5,20}$/;
const SECRET_PATTERN = /^[a-f0-9]{32}$/i;

async function graph(path, params) {
  const url = `${GRAPH}${path}?${new URLSearchParams(params)}`;
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  } catch (err) {
    console.error("Facebook sign-in:", err.message);
    throw httpError(502, "Could not reach Facebook. Please try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const code = data.error?.code;
    // 190 = invalid / expired token
    if (code === 190 || res.status === 400 || res.status === 401) throw httpError(401, "Invalid or expired Facebook login");
    console.error("Facebook sign-in:", data.error?.message || `HTTP ${res.status}`);
    throw httpError(502, "Could not reach Facebook. Please try again.");
  }
  return data;
}

// Returns { facebookId, email, name, picture } (email "" when the account has none)
async function verifyFacebookToken(accessToken, appId, appSecret) {
  if (!appId || !appSecret) throw httpError(503, "Facebook sign-in is not set up");
  if (typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 1024 || /\s/.test(accessToken)) {
    throw httpError(400, "Invalid Facebook login");
  }

  const debug = (await graph("/debug_token", { input_token: accessToken, access_token: `${appId}|${appSecret}` })).data || {};
  if (!debug.is_valid || String(debug.app_id) !== String(appId) || !debug.user_id) {
    throw httpError(401, "Invalid or expired Facebook login");
  }
  if (debug.expires_at && debug.expires_at * 1000 < Date.now()) throw httpError(401, "Invalid or expired Facebook login");

  const proof = crypto.createHmac("sha256", appSecret).update(accessToken).digest("hex");
  const me = await graph("/me", { fields: "id,name,email,picture.type(large)", access_token: accessToken, appsecret_proof: proof });
  if (String(me.id) !== String(debug.user_id)) throw httpError(401, "Invalid Facebook login");

  return {
    facebookId: String(me.id),
    // Facebook only returns a confirmed email; none when the user signed up by phone
    // or did not share it
    email: me.email ? String(me.email).toLowerCase() : "",
    name: me.name ? String(me.name) : "",
    picture: me.picture?.data?.is_silhouette === false ? String(me.picture.data.url || "") : "",
  };
}

// Meta's "signed_request" (data deletion callback): "<signature>.<payload>", both base64url;
// the signature is HMAC-SHA256 of the payload text with the App Secret. Returns the payload
// ({ user_id, algorithm, issued_at, … }) or throws 400.
function parseSignedRequest(signedRequest, appSecret) {
  if (typeof signedRequest !== "string" || signedRequest.length > 4096 || !appSecret) throw httpError(400, "Invalid signed request");
  const [encodedSig, payload] = signedRequest.split(".", 2);
  if (!encodedSig || !payload) throw httpError(400, "Invalid signed request");
  const signature = Buffer.from(encodedSig, "base64url");
  const expected = crypto.createHmac("sha256", appSecret).update(payload).digest();
  if (signature.length !== expected.length || !crypto.timingSafeEqual(signature, expected)) {
    throw httpError(400, "Invalid signed request");
  }
  let data;
  try {
    data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw httpError(400, "Invalid signed request");
  }
  if (String(data?.algorithm).toUpperCase() !== "HMAC-SHA256" || !data.user_id) throw httpError(400, "Invalid signed request");
  return data;
}

module.exports = { verifyFacebookToken, parseSignedRequest, APP_ID_PATTERN, SECRET_PATTERN };
