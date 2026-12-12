// Store offers (kept in step with the storefront's src/config/offers.js, which shows them).
module.exports = {
  // An order whose products cost at least this much (after a coupon) gets a free gift. It is
  // not a cart line and costs nothing: the order is marked (freeGift) when it is placed, and
  // the packing team adds the gift to the parcel.
  giftFrom: 19.99,
};
