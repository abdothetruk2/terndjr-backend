// Store offers (kept in step with the storefront's src/config/offers.js, which shows them).
module.exports = {
  // Without gift products in Admin > Free gifts (utils/gifts.js): an order whose products cost
  // at least this much (after a coupon) is marked (freeGift) when it is placed, and the packing
  // team adds a gift of their choice to the parcel.
  giftFrom: 19.99,
};
