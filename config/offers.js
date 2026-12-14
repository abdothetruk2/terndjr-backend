// Store offers (kept in step with the storefront's src/config/offers.js, which shows them).
const FREE_SHIPPING_FROM = 49;
const STANDARD_SHIPPING_FEE = 4.99;
const GIFT_FROM = 19.99;

// Free shipping applies strictly when cart subtotal > 49 EUR.
function isFreeShipping(subtotal) {
  return Number(subtotal) > FREE_SHIPPING_FROM;
}

function shippingFeeFor(subtotal) {
  const amount = Number(subtotal) || 0;
  if (amount <= 0) return 0;
  return isFreeShipping(amount) ? 0 : STANDARD_SHIPPING_FEE;
}

module.exports = {
  freeShippingFrom: FREE_SHIPPING_FROM,
  standardShippingFee: STANDARD_SHIPPING_FEE,
  // Orders strictly above 19.99 EUR (after coupon) qualify for a free gift.
  giftFrom: GIFT_FROM,
  isFreeShipping,
  shippingFeeFor,
};
