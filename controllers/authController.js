const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcrypt");
const User = require("../modules/user");
const Order = require("../modules/order");
const httpError = require("../utils/httpError");
const loginLimiter = require("../utils/loginLimiter");
const events = require("../utils/events");
const Setting = require("../modules/setting");
const { DEFAULTS } = require("../config/settingsSchema");
const { verifyGoogleIdToken } = require("../utils/googleAuth");
const { verifyFacebookToken, parseSignedRequest } = require("../utils/facebookAuth");
const { storeUrl } = require("../utils/urls");

const SALT_ROUNDS = 12;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 72; // bcrypt ignores everything after 72 bytes
const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;

// Credentials must be plain strings. An object such as { "$ne": null } would
// otherwise reach the database query as an operator (NoSQL injection).
function assertStrings(fields) {
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null && typeof value !== "string") {
      throw httpError(400, `${name} must be text`);
    }
  }
}

function signToken(user) {
  return jwt.sign(
    { id: user._id.toString(), username: user.username, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || "1h" }
  );
}

// Sign-in options from Admin > Appearance > Advanced (settings.auth)
async function authSettings() {
  const doc = await Setting.findOne({ key: "site" }, { auth: 1 }).lean();
  const auth = { ...DEFAULTS.auth, ...(doc?.auth || {}) };
  const clientId = auth.googleClientId || process.env.GOOGLE_CLIENT_ID || "";
  const fbId = auth.facebookAppId || process.env.FACEBOOK_APP_ID || "";
  const fbSecret = auth.facebookAppSecret || process.env.FACEBOOK_APP_SECRET || "";
  return {
    ...auth,
    googleClientId: clientId,
    googleReady: Boolean(auth.googleLogin && clientId),
    facebookAppId: fbId,
    facebookAppSecret: fbSecret,
    facebookReady: Boolean(auth.facebookLogin && fbId && fbSecret),
  };
}

// Strip sensitive fields before sending a user to the client
function publicUser(user) {
  return {
    id: user._id,
    username: user.username,
    email: user.email,
    phone: user.phone,
    role: user.role,
    addresses: user.addresses,
    avatar: user.avatar || "",
    google: Boolean(user.googleId),
    facebook: Boolean(user.facebookId),
    // false for accounts made with Google that never set a password
    hasPassword: user.hasPassword ?? true,
  };
}

// A free username based on the Google name / email ("sara.ali" -> "sara.ali", "sara.ali2", …)
async function freeUsername(base) {
  const clean = String(base || "user").normalize("NFKD").replace(/[^\w.-]/g, "").slice(0, 24) || "user";
  for (let i = 0; i < 50; i += 1) {
    const candidate = i === 0 ? clean : `${clean}${i + 1}`;
    if (!(await User.exists({ username: candidate }))) return candidate;
  }
  return `${clean}${Date.now().toString(36)}`;
}

// POST /api/auth/register
async function register(req, res) {
  const { username, email, password, phone } = req.body ?? {};
  assertStrings({ username, email, password, phone });

  if (!username || !email || !password) {
    throw httpError(400, "username, email and password are required");
  }
  if (!(await authSettings()).allowRegistration) throw httpError(403, "New accounts are not accepted right now");
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw httpError(400, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw httpError(400, `Password must be at most ${MAX_PASSWORD_LENGTH} characters`);
  }

  // Clear 409 messages (the unique indexes are the final safety net)
  if (await User.exists({ username })) throw httpError(409, "Username is already taken");
  if (await User.exists({ email: String(email).toLowerCase().trim() })) {
    throw httpError(409, "An account with this email already exists");
  }

  // Plugins may check or refuse a sign-up (throw api.error(400, "…"))
  await events.runHooks("user:beforeRegister", { data: { username, email, phone }, source: "password" });

  // Only whitelisted fields are accepted, so a client can't register as admin
  const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
  const user = await User.create({
    username,
    email,
    phone,
    password: hashedPassword,
    isActive: true,
  });

  events.emit("user:registered", { user: publicUser(user), source: "password" });
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
}

// POST /api/auth/login
async function login(req, res) {
  const { username, password } = req.body ?? {};
  assertStrings({ username, password });

  if (!username || !password) {
    throw httpError(400, "username and password are required");
  }

  loginLimiter.assertAllowed(req, username);

  const user = await User.findOne({ username }).select("+password");

  // Same message for every case so attackers can't discover valid usernames
  // (an account made with Google has no password: it signs in with Google)
  if (!user || !user.password || !(await bcrypt.compare(password, user.password))) {
    loginLimiter.recordFailure(req, username);
    throw httpError(401, "Invalid username or password");
  }
  loginLimiter.clear(req, username);

  if (user.isBlocked) throw httpError(403, "This account has been blocked");

  user.isActive = true;
  await user.save();

  events.emit("user:login", { user: publicUser(user), method: "password" });
  res.json({ token: signToken(user), user: publicUser(user) });
}

// GET /api/auth/options   (public)
// What the sign-in and sign-up pages offer. The Google client ID is public by design.
async function authOptions(req, res) {
  const auth = await authSettings();
  res.json({
    google: auth.googleReady ? { clientId: auth.googleClientId } : null,
    facebook: auth.facebookReady ? { appId: auth.facebookAppId } : null,
    allowRegistration: auth.allowRegistration,
  });
}

// POST /api/auth/google   { credential }   (public)
// `credential` is the ID token from Google Identity Services. Signs in the account
// linked to that Google account, else links it to the account with the same (verified)
// email, else creates a new account (when sign-ups are allowed).
async function googleLogin(req, res) {
  const { credential } = req.body ?? {};
  assertStrings({ credential });
  if (!credential) throw httpError(400, "credential is required");

  const auth = await authSettings();
  if (!auth.googleReady) throw httpError(403, "Google sign-in is turned off");

  const profile = await verifyGoogleIdToken(credential, auth.googleClientId);
  if (!profile.emailVerified) throw httpError(403, "Your Google email address is not verified");

  await socialSignIn(res, auth, "google", { id: profile.googleId, email: profile.email, picture: profile.picture, profile });
}

// POST /api/auth/facebook   { accessToken }   (public)
// `accessToken` comes from the Facebook JS SDK (FB.login). Same rules as Google: the
// linked account, else the account with the same email, else a new account.
async function facebookLogin(req, res) {
  const { accessToken } = req.body ?? {};
  assertStrings({ accessToken });
  if (!accessToken) throw httpError(400, "accessToken is required");

  const auth = await authSettings();
  if (!auth.facebookReady) throw httpError(403, "Facebook sign-in is turned off");

  const profile = await verifyFacebookToken(accessToken, auth.facebookAppId, auth.facebookAppSecret);
  await socialSignIn(res, auth, "facebook", { id: profile.facebookId, email: profile.email, picture: profile.picture, profile });
}

// Shared by Google and Facebook. provider: "google" | "facebook"
const ID_FIELD = { google: "googleId", facebook: "facebookId" };
async function socialSignIn(res, auth, provider, { id, email, picture, profile }) {
  const field = ID_FIELD[provider];
  let user = await User.findOne({ [field]: id }).select("+password");
  let created = false;
  if (!user && email) {
    user = await User.findOne({ email }).select("+password");
    if (user) {
      // Same (provider-confirmed) email: link the provider to the existing account
      user[field] = id;
      if (!user.avatar && picture) user.avatar = picture;
    }
  }
  if (!user) {
    if (!email) throw httpError(400, "Your account doesn't share an email address. Please sign up with your email instead.");
    if (!auth.allowRegistration) throw httpError(403, "New accounts are not accepted right now");
    const data = { username: await freeUsername(email.split("@")[0]), email, phone: null };
    await events.runHooks("user:beforeRegister", { data, source: provider, profile });
    user = new User({ ...data, [field]: id, avatar: picture, isActive: true });
    created = true;
  }
  if (user.isBlocked) throw httpError(403, "This account has been blocked");

  user.isActive = true;
  await user.save();

  const out = publicUser(Object.assign(user, { hasPassword: Boolean(user.password) }));
  if (created) events.emit("user:registered", { user: out, source: provider });
  events.emit("user:login", { user: out, method: provider });
  res.status(created ? 201 : 200).json({ token: signToken(user), user: out, created });
}

// ---------------------------------------------------------------------------
// Facebook "Data deletion request callback" (Meta for Developers > App settings > Basic >
// "User data deletion" > "Data deletion callback URL"):
//   <PUBLIC_API_URL>/api/auth/facebook/data-deletion
// Meta calls it when someone removes the app from their Facebook account and asks for their
// data to be deleted.
// ---------------------------------------------------------------------------

// Profile pictures served by Facebook
const FACEBOOK_PICTURE = /^https:\/\/([\w-]+\.)*(fbcdn\.net|fbsbx\.com|facebook\.com)\//i;

// Confirmation code: time + random part, signed (so the status page knows codes it issued)
const deletionSignature = (id) => crypto.createHmac("sha256", process.env.JWT_SECRET).update(`fb-deletion:${id}`).digest("hex").slice(0, 12);
function deletionCode() {
  const id = `${Date.now().toString(36)}${crypto.randomBytes(4).toString("hex")}`;
  return `${id}-${deletionSignature(id)}`.toUpperCase();
}
function readDeletionCode(code) {
  const match = /^([0-9A-Z]{9,20})-([0-9A-F]{12})$/.exec(String(code || "").toUpperCase());
  if (!match) return null;
  const id = match[1].toLowerCase();
  const expected = Buffer.from(deletionSignature(id));
  const given = Buffer.from(match[2].toLowerCase());
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  const time = parseInt(id.slice(0, -8), 36);
  return Number.isFinite(time) ? { requestedAt: new Date(time) } : null;
}

// POST /api/auth/facebook/data-deletion   (called by Meta: signed_request, form-encoded)
// Deletes what came from Facebook: the link to the Facebook account and a Facebook profile
// picture. An account that exists only through Facebook and has no orders is deleted
// completely; orders are kept for the periods tax and commercial law require.
async function facebookDataDeletion(req, res) {
  const auth = await authSettings();
  if (!auth.facebookAppSecret) throw httpError(503, "Facebook sign-in is not set up");
  const data = parseSignedRequest(req.body?.signed_request, auth.facebookAppSecret);

  const user = await User.findOne({ facebookId: String(data.user_id) }).select("+password");
  if (user) {
    const facebookOnly = !user.password && !user.googleId && user.role !== "admin";
    if (facebookOnly && !(await Order.exists({ user: user._id }))) {
      await User.deleteOne({ _id: user._id });
    } else {
      // updateOne: an account left without a sign-in method stays valid (it can be reached
      // again with Google, or through support)
      await User.updateOne(
        { _id: user._id },
        { $unset: { facebookId: 1 }, ...(FACEBOOK_PICTURE.test(user.avatar || "") ? { $set: { avatar: "" } } : {}) },
      );
    }
  }
  const code = deletionCode();
  res.json({ url: `${storeUrl(req)}/privacy?deletion=${code}#data-deletion`, confirmation_code: code });
}

// GET /api/auth/facebook/data-deletion/:code   (the privacy page shows the status)
async function facebookDeletionStatus(req, res) {
  const info = readDeletionCode(req.params.code);
  if (!info) throw httpError(404, "Unknown confirmation code");
  res.json({ status: "completed", requestedAt: info.requestedAt });
}

// POST /api/auth/logout   (protected)
async function logout(req, res) {
  await User.updateOne({ _id: req.user._id }, { $set: { isActive: false } });
  res.json({ message: "Logged out" });
}

// GET /api/auth/me   (protected)
async function me(req, res) {
  const withPassword = await User.exists({ _id: req.user._id, password: { $type: "string" } });
  req.user.hasPassword = Boolean(withPassword);
  res.json({ user: publicUser(req.user) });
}

// Saved delivery address: every field optional text; null/{} clears it
function cleanAddress(value) {
  if (value === null) return [];
  if (typeof value !== "object" || Array.isArray(value)) throw httpError(400, "address must be an object");
  const limits = { fullName: 100, phone: 30, street: 200, city: 100, postalCode: 20, country: 60 };
  const out = {};
  for (const [field, max] of Object.entries(limits)) {
    const raw = value[field];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw !== "string") throw httpError(400, `address.${field} must be text`);
    const clean = raw.trim();
    if (clean.length > max) throw httpError(400, `address.${field} must be at most ${max} characters`);
    if (clean) out[field] = clean;
  }
  return Object.keys(out).length ? [out] : [];
}

// PATCH /api/auth/me   (protected)
// Updates the logged-in user's own details: { email?, phone?, address? }
// `address` ({ fullName, phone, street, city, postalCode, country }) is the saved
// delivery address that pre-fills checkout.
async function updateMe(req, res) {
  const { email, phone, address } = req.body ?? {};
  assertStrings({ email, phone });
  const addresses = address !== undefined ? cleanAddress(address) : undefined;

  const updates = {};
  if (email !== undefined) {
    const clean = String(email ?? "").toLowerCase().trim();
    if (!EMAIL_PATTERN.test(clean) || clean.length > 254) throw httpError(400, "Please enter a valid email address");
    if (await User.exists({ email: clean, _id: { $ne: req.user._id } })) {
      throw httpError(409, "An account with this email already exists");
    }
    updates.email = clean;
  }
  if (phone !== undefined) {
    const clean = String(phone ?? "").trim();
    if (clean.length > 30) throw httpError(400, "Phone must be at most 30 characters");
    if (clean && !/^[+\d][\d\s()./-]{3,29}$/.test(clean)) throw httpError(400, "Please enter a valid phone number");
    updates.phone = clean || null;
  }
  if (addresses !== undefined) updates.addresses = addresses;
  if (Object.keys(updates).length === 0) throw httpError(400, "No valid fields to update");

  const user = await User.findByIdAndUpdate(req.user._id, { $set: updates }, { returnDocument: "after", runValidators: true }).select("+password");
  user.hasPassword = Boolean(user.password);
  res.json({ user: publicUser(user) });
}

// POST /api/auth/resetPassword   (protected)
// Changes the logged-in user's password; requires the current password.
async function resetPassword(req, res) {
  const { currentPassword, newPassword } = req.body ?? {};
  assertStrings({ currentPassword, newPassword });

  const user = await User.findById(req.user._id).select("+password");
  // An account made with Google sets its first password without a current one
  const firstPassword = !user.password;

  if ((!currentPassword && !firstPassword) || !newPassword) {
    throw httpError(400, "currentPassword and newPassword are required");
  }
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    throw httpError(400, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (newPassword.length > MAX_PASSWORD_LENGTH) {
    throw httpError(400, `Password must be at most ${MAX_PASSWORD_LENGTH} characters`);
  }

  // 400, not 401: the session itself is valid, only the typed password is wrong
  // (a 401 makes the frontend sign the user out).
  if (!firstPassword && !(await bcrypt.compare(currentPassword, user.password))) {
    throw httpError(400, "Current password is incorrect");
  }

  user.password = await bcrypt.hash(newPassword, SALT_ROUNDS);
  await user.save();

  res.json({ message: "Password updated" });
}

module.exports = {
  register, login, logout, me, updateMe, resetPassword, googleLogin, facebookLogin, authOptions, publicUser,
  facebookDataDeletion, facebookDeletionStatus,
};
