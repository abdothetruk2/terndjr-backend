const mongoose = require("mongoose");

// A welcome coupon issued to a visitor ("saved for the visitor"): one per device and one per
// email address for each welcome coupon, so asking again returns the same claim
// (POST /api/welcome-coupon is idempotent). The coupon's code is shared; using it is limited
// per customer when the order is placed (Coupon.perCustomerLimit).
const welcomeClaimSchema = new mongoose.Schema(
  {
    coupon: { type: mongoose.Schema.Types.ObjectId, ref: "Coupon", required: true },
    code: { type: String, required: true },
    // Random id the browser keeps in localStorage (src/utils/welcomeCoupon.js)
    deviceId: { type: String, default: null },
    email: { type: String, default: null, lowercase: true, trim: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

welcomeClaimSchema.index(
  { coupon: 1, deviceId: 1 },
  { unique: true, partialFilterExpression: { deviceId: { $type: "string" } } }
);
welcomeClaimSchema.index(
  { coupon: 1, email: 1 },
  { unique: true, partialFilterExpression: { email: { $type: "string" } } }
);
welcomeClaimSchema.index({ coupon: 1 }); // which coupons the popup gave out
welcomeClaimSchema.index({ user: 1 });

module.exports = mongoose.model("WelcomeClaim", welcomeClaimSchema);
