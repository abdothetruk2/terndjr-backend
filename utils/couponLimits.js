// Coupon rules that depend on the customer (Coupon#evaluate checks the coupon itself):
// its per-customer limit, and one welcome coupon per customer whichever it is. Orders that
// were cancelled don't count. Used by the order quote and order creation
// (controllers/orderController.js), the code check (couponController) and the welcome
// popup (welcomeCouponController). Orders need an account, so the account decides.
const Coupon = require("../modules/coupon");
const Order = require("../modules/order");
const WelcomeClaim = require("../modules/welcomeClaim");

// A welcome coupon: the one marked "Welcome coupon" now, or an earlier one the popup gave
// out (visitors keep what they claimed when another coupon becomes the welcome coupon)
async function isWelcomeCoupon(coupon) {
  if (!coupon) return false;
  if (coupon.isWelcome) return true;
  return Boolean(await WelcomeClaim.exists({ coupon: coupon._id }));
}

// Has this customer placed an order (not cancelled) with a welcome coupon? `except`: the
// coupon being checked, whose own uses count against its per-customer limit instead
async function usedWelcomeCoupon(user, { except = null } = {}) {
  if (!user?._id) return false;
  const given = await WelcomeClaim.distinct("coupon");
  const codes = await Coupon.find({ $or: [{ isWelcome: true }, { _id: { $in: given } }] }).distinct("code");
  const filter = {
    user: user._id,
    status: { $ne: "cancelled" },
    $or: [{ "coupon.welcome": true }, ...(codes.length ? [{ "coupon.code": { $in: codes } }] : [])],
  };
  if (except?.code) filter["coupon.code"] = { $ne: except.code };
  return Boolean(await Order.exists(filter));
}

// Why this customer can't use the coupon, or null when they can (no account: null; the
// order itself needs one and is checked again then)
async function customerCouponProblem(coupon, user) {
  if (!coupon || !user?._id) return null;
  if (coupon.perCustomerLimit != null) {
    const used = await Order.countDocuments({ user: user._id, status: { $ne: "cancelled" }, "coupon.code": coupon.code });
    if (used >= coupon.perCustomerLimit) return "You have already used this coupon";
  }
  if ((await isWelcomeCoupon(coupon)) && (await usedWelcomeCoupon(user, { except: coupon }))) {
    return "You have already used a welcome coupon";
  }
  return null;
}

module.exports = { isWelcomeCoupon, usedWelcomeCoupon, customerCouponProblem };
