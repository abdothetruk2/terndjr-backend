// The welcome coupon popup (src/components/WelcomeCoupon.jsx): one coupon, marked
// "Welcome coupon" in Admin > Coupons (Coupon.isWelcome), offered once to new visitors.
//
//   GET  /api/welcome-coupon         what the popup shows (never the code)
//   POST /api/welcome-coupon         issues it to this visitor: saved for the device (and
//                                    email / account); asking again gives the same answer
//   POST /api/welcome-coupon/quote   the cart's check: the welcome code against the cart,
//                                    with the store's own prices (only this code)
//
// The coupon is checked again when the order is placed (orderController: active, dates,
// minimum order, total uses and uses per customer). Signed-in customers who already used a
// welcome coupon are not offered one.
const Coupon = require("../modules/coupon");
const WelcomeClaim = require("../modules/welcomeClaim");
const httpError = require("../utils/httpError");
const v = require("../utils/validate");
const { isWelcomeCoupon, usedWelcomeCoupon } = require("../utils/couponLimits");
const { buildQuote, displayAmounts } = require("./orderController");

const DEVICE_ID = /^[A-Za-z0-9-]{16,64}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The welcome coupon while it can be used (active, started, not expired, uses left)
async function currentWelcomeCoupon(now = new Date()) {
  const coupon = await Coupon.findOne({ isWelcome: true, isActive: true });
  return coupon && coupon.statusAt(now) === "active" ? coupon : null;
}

// The offer as the popup shows it. Amounts in the store's base currency.
const offerJSON = (coupon) => ({
  type: coupon.type,
  value: coupon.value,
  maxDiscount: coupon.type === "percent" ? coupon.maxDiscount : null,
  minOrder: coupon.minOrderAmount || 0,
  expiresAt: coupon.expiresAt,
  perCustomerLimit: coupon.perCustomerLimit,
  image: coupon.image || "",
});

// GET /api/welcome-coupon -> { offer: {...} | null }
async function getWelcomeOffer(req, res) {
  res.set("Cache-Control", "no-store");
  const coupon = await currentWelcomeCoupon();
  if (!coupon || (req.user && (await usedWelcomeCoupon(req.user)))) return res.json({ offer: null });
  res.json({ offer: offerJSON(coupon) });
}

// POST /api/welcome-coupon  { deviceId, email? } -> { code, type, value, minOrder, expiresAt, … }
// 201 the first time, 200 when this device or email had it already (same coupon)
async function claimWelcomeCoupon(req, res) {
  const body = v.isPlainObject(req.body) ? req.body : {};
  const deviceId = typeof body.deviceId === "string" && DEVICE_ID.test(body.deviceId) ? body.deviceId : null;
  let email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email && (email.length > 254 || !EMAIL.test(email))) throw httpError(400, "Please enter a valid email address");
  if (req.user?.email) email = String(req.user.email).toLowerCase(); // signed in: the account's address
  if (!deviceId && !email) throw httpError(400, "A device id or an email address is needed");

  const coupon = await currentWelcomeCoupon();
  if (!coupon) throw httpError(404, "There is no welcome offer right now");
  if (req.user && (await usedWelcomeCoupon(req.user))) throw httpError(409, "You have already used a welcome coupon");

  const same = [...(deviceId ? [{ deviceId }] : []), ...(email ? [{ email }] : [])];
  let claim = await WelcomeClaim.findOne({ coupon: coupon._id, $or: same });
  let created = false;
  if (!claim) {
    try {
      claim = await WelcomeClaim.create({ coupon: coupon._id, code: coupon.code, deviceId, email: email || null, user: req.user?._id || null });
      created = true;
    } catch (err) {
      if (err?.code !== 11000) throw err;
      claim = await WelcomeClaim.findOne({ coupon: coupon._id, $or: same }); // two requests at once
      if (!claim) throw err;
    }
  } else {
    // What this request adds (the account, the device, the email): best effort
    const set = {};
    if (req.user && !claim.user) set.user = req.user._id;
    if (deviceId && !claim.deviceId) set.deviceId = deviceId;
    if (email && !claim.email) set.email = email;
    if (Object.keys(set).length) await WelcomeClaim.updateOne({ _id: claim._id }, { $set: set }).catch(() => {});
  }
  res.status(created ? 201 : 200).json({ code: coupon.code, ...offerJSON(coupon) });
}

// POST /api/welcome-coupon/quote  { items: [{ product, quantity, … }], code, currency? }
// -> { code, ok, reason, subtotal, discount, minOrder, missing, expiresAt, display }
// The cart (also for visitors who are not signed in): the store's prices, never the browser's
async function quoteWelcome(req, res) {
  const { items, code, currency } = req.body ?? {};
  const clean = v.text(code, "code", { required: true, max: 32 }).toUpperCase();
  // Only a code the popup gives or gave out (no way to try other codes here)
  const coupon = await Coupon.findOne({ code: clean });
  if (!coupon || !(await isWelcomeCoupon(coupon))) throw httpError(404, "This coupon code is not valid");
  const quote = await buildQuote(items, clean, { user: req.user });
  const display = await displayAmounts(quote, currency);
  const minOrder = coupon.minOrderAmount || 0;
  res.json({
    code: coupon.code,
    ok: Boolean(quote.coupon) && !quote.couponError,
    reason: quote.couponError,
    status: coupon.statusAt(),
    subtotal: quote.subtotal,
    discount: quote.discount,
    minOrder,
    missing: Math.max(0, Math.round((minOrder - quote.subtotal) * 100) / 100),
    expiresAt: coupon.expiresAt,
    display: display ? { code: display.code, subtotal: display.subtotal, discount: display.discount } : null,
  });
}

module.exports = { getWelcomeOffer, claimWelcomeCoupon, quoteWelcome, currentWelcomeCoupon };
