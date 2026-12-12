// The gift flag of a cart or order line: only a flag (no wrapping, no message, no fee).
// The same rule as the server (controllers/orderController.js giftFlag), so a cart line
// and the server's order line always match.

// true only when set; lines from before the flag existed are plain lines
export const isGiftLine = (line) => line?.isGift === true;

// The same product as a gift and not as a gift is two cart lines
export function lineKey(id, line) {
  return isGiftLine(line) ? `${id}|gift` : String(id);
}

// What an order request sends for a line (nothing extra for a plain line)
export function giftFields(line) {
  return isGiftLine(line) ? { isGift: true } : {};
}
